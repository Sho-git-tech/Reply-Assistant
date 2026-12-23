// Bluesky APIとの通信。アプリパスワード自体は保存せず、ログイン後の通行証(トークン)だけをiPhone内に保存する。
import { getValue, setValue, removeValue } from './store.js';
import { findFacets } from './lib.js';

const ENTRY = 'https://bsky.social';
let session = null;
let refreshing = null;

export class LoginRequired extends Error {
  constructor() { super('ログインの有効期限が切れました。設定から再度ログインしてください'); }
}

export async function restoreSession() {
  session = (await getValue('session')) || null;
  return session;
}
export const currentSession = () => session;

function pdsFrom(didDoc) {
  const url = didDoc?.service?.find((s) => s.id?.endsWith('#atproto_pds'))?.serviceEndpoint;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && u.hostname.endsWith('.bsky.network')) return u.origin;
  } catch { /* 取得できなければ共通の入口を使う */ }
  return ENTRY;
}

async function request(url, init) {
  let res;
  try {
    res = await fetch(url, { ...init, cache: 'no-store', credentials: 'omit' });
  } catch {
    throw new Error('通信できませんでした。電波の状態をご確認ください');
  }
  const body = await res.json().catch(() => ({}));
  if (res.ok) return body;
  const err = new Error(body.message || `Blueskyがエラーを返しました(${res.status})`);
  err.status = res.status;
  err.code = body.error;
  throw err;
}

async function saveSession(s, fallbackPds) {
  session = { did: s.did, handle: s.handle, accessJwt: s.accessJwt, refreshJwt: s.refreshJwt, pds: s.didDoc ? pdsFrom(s.didDoc) : fallbackPds || ENTRY };
  await setValue('session', session);
}

export async function login(identifier, password) {
  const s = await request(`${ENTRY}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
  await saveSession(s);
}

export async function logout() {
  const s = session;
  session = null;
  await removeValue('session');
  if (s) {
    await request(`${s.pds}/xrpc/com.atproto.server.deleteSession`, { method: 'POST', headers: { Authorization: `Bearer ${s.refreshJwt}` } }).catch(() => {});
  }
}

function refresh() {
  refreshing ??= (async () => {
    try {
      const s = await request(`${session.pds}/xrpc/com.atproto.server.refreshSession`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.refreshJwt}` },
      });
      await saveSession(s, session.pds);
    } catch (err) {
      if (err.status === 400 || err.status === 401) {
        session = null;
        await removeValue('session');
        throw new LoginRequired();
      }
      throw err;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function call(nsid, { params, json, raw, type } = {}, retried = false) {
  if (!session) throw new LoginRequired();
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined && x !== null) qs.append(k, x);
  }
  const headers = { Authorization: `Bearer ${session.accessJwt}` };
  const init = { headers };
  if (json || raw) {
    init.method = 'POST';
    init.body = json ? JSON.stringify(json) : raw;
    headers['Content-Type'] = json ? 'application/json' : type;
  }
  try {
    return await request(`${session.pds}/xrpc/${nsid}${qs.size ? `?${qs}` : ''}`, init);
  } catch (err) {
    // 期限切れは処理が実行される前に拒否されるので、送信系でも再試行して二重にならない
    if (!retried && (err.status === 401 || err.code === 'ExpiredToken')) {
      await refresh();
      return call(nsid, { params, json, raw, type }, true);
    }
    throw err;
  }
}

// ---------- 読み取り ----------
export async function fetchNotifications(knownUris, maxPages = 3) {
  const all = [];
  let cursor;
  for (let i = 0; i < maxPages; i += 1) {
    const page = await call('app.bsky.notification.listNotifications', { params: { limit: 50, reasons: ['reply', 'mention'], cursor } });
    const items = page.notifications.filter((n) => n.reason === 'reply' || n.reason === 'mention');
    all.push(...items);
    cursor = page.cursor;
    // すでに取得済みの通知まで届いたら、それより古いページは読まない(通信量の節約)
    if (!cursor || !page.notifications.length || items.some((n) => knownUris.has(n.uri))) break;
  }
  return all;
}

async function listMine(collection, since, maxPages) {
  const all = [];
  let cursor;
  for (let i = 0; i < maxPages; i += 1) {
    const page = await call('com.atproto.repo.listRecords', { params: { repo: session.did, collection, limit: 100, cursor } });
    all.push(...page.records);
    cursor = page.cursor;
    const last = page.records.at(-1);
    if (!cursor || !last || (last.value.createdAt || '') < since) break;
  }
  return all;
}

export async function fetchMyActivity(since) {
  const [likes, posts] = await Promise.all([
    listMine('app.bsky.feed.like', since, 5),
    listMine('app.bsky.feed.post', since, 5),
  ]);
  return { likes, posts };
}

export async function fetchThread(uri) {
  const res = await call('app.bsky.feed.getPostThread', { params: { uri, depth: 0, parentHeight: 80 } });
  const out = [];
  for (let cur = res.thread?.parent; cur?.post; cur = cur.parent) {
    out.unshift({ handle: cur.post.author.handle, name: cur.post.author.displayName || cur.post.author.handle, text: cur.post.record?.text || '' });
  }
  return out;
}

export async function fetchAnalytics() {
  const [feed, profile] = await Promise.all([
    call('app.bsky.feed.getAuthorFeed', { params: { actor: session.did, limit: 10, filter: 'posts_no_replies' } }),
    call('app.bsky.actor.getProfile', { params: { actor: session.did } }),
  ]);
  const latest = feed.feed.find((i) => !i.reason && i.post.author.did === session.did && !i.post.record?.reply)?.post;
  return { likes: latest?.likeCount || 0, reposts: latest?.repostCount || 0, replies: latest?.replyCount || 0, followers: profile.followersCount || 0 };
}

// ---------- 書き込み(必ず1件ずつのタップで呼ぶ) ----------
async function createRecord(collection, record) {
  return call('com.atproto.repo.createRecord', { json: { repo: session.did, collection, record: { $type: collection, createdAt: new Date().toISOString(), ...record } } });
}

async function resolveFacets(text) {
  const out = [];
  for (const f of findFacets(text)) {
    const feat = f.features[0];
    if (feat.handle) {
      const did = await call('com.atproto.identity.resolveHandle', { params: { handle: feat.handle } }).then((r) => r.did).catch(() => null);
      if (!did) continue; // 存在しない相手はただの文字として扱う
      out.push({ ...f, features: [{ $type: feat.$type, did }] });
    } else out.push(f);
  }
  return out;
}

// 既にいいね済みなら二重に付けず、その旨を返す
export async function like(row) {
  const { posts } = await call('app.bsky.feed.getPosts', { params: { uris: [row.uri] } });
  if (!posts.length) throw new Error('この投稿は削除されたか、表示できなくなっています');
  if (posts[0].viewer?.like) return { already: true };
  await createRecord('app.bsky.feed.like', { subject: { uri: row.uri, cid: row.cid } });
  return { already: false };
}

export async function findMyReply(uri) {
  const posts = await listMine('app.bsky.feed.post', '9999', 1);
  return posts.find((p) => p.value.reply?.parent?.uri === uri)?.value || null;
}

export async function reply(row, text) {
  const facets = await resolveFacets(text);
  return createRecord('app.bsky.feed.post', {
    text,
    ...(facets.length && { facets }),
    reply: { root: { uri: row.rootUri || row.uri, cid: row.rootCid || row.cid }, parent: { uri: row.uri, cid: row.cid } },
  });
}

export async function post(text, images) {
  const facets = await resolveFacets(text);
  const uploaded = [];
  // 1枚でも失敗したら投稿自体を止める(画像なしで公開されるのを防ぐ)
  for (const img of images) {
    const { blob } = await call('com.atproto.repo.uploadBlob', { raw: img.data, type: img.type });
    uploaded.push({ image: blob, alt: '', aspectRatio: { width: img.width, height: img.height } });
  }
  const res = await createRecord('app.bsky.feed.post', {
    text,
    ...(facets.length && { facets }),
    ...(uploaded.length && { embed: { $type: 'app.bsky.embed.images', images: uploaded } }),
  });
  return `https://bsky.app/profile/${session.handle}/post/${res.uri.split('/').pop()}`;
}
