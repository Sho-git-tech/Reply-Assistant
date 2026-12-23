// 画面にも通信にも依存しない純粋な処理だけを置く(tests/lib.test.mjs で検証)。

export const EXPORT_KIND = 'reply-assistant-export';
export const EXPORT_VERSION = 1;
export const MAX_POST_GRAPHEMES = 300;

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function localDateString(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function countGraphemes(text) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    return [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text)].length;
  }
  return [...text].length;
}

export function fillName(body, name) {
  return body.replaceAll('{name}', () => name);
}

// ---------- 通知 ----------
export function imageUrlsFromRecord(record, did) {
  const embed = record?.embed;
  const images = embed?.$type === 'app.bsky.embed.images' ? embed.images
    : embed?.$type === 'app.bsky.embed.recordWithMedia' ? embed.media?.images : null;
  if (!Array.isArray(images)) return [];
  return images
    .map((img) => img?.image?.ref?.$link)
    .filter(Boolean)
    .map((cid) => `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${cid}@jpeg`);
}

export function notificationToRow(n, now = new Date().toISOString()) {
  const record = n.record || {};
  const reply = record.reply;
  let replyDepth = 'direct';
  if (n.reason === 'mention') replyDepth = 'mention';
  else if (reply && reply.parent.uri !== reply.root.uri) replyDepth = 'nested';
  return {
    key: n.uri,
    platform: 'bluesky',
    uri: n.uri,
    cid: n.cid,
    rootUri: reply?.root?.uri || n.uri,
    rootCid: reply?.root?.cid || n.cid,
    authorHandle: n.author.handle,
    authorDisplayName: n.author.displayName || n.author.handle,
    content: typeof record.text === 'string' ? record.text : '',
    postedAt: record.createdAt || n.indexedAt || null,
    fetchedAt: now,
    images: imageUrlsFromRecord(record, n.author.did),
    replyDepth,
    status: 'unread',
    likedAt: null,
    repliedAt: null,
    repliedText: null,
    templateTitle: null,
  };
}

const STATUS_RANK = { unread: 0, dismissed: 1, replied: 2 };

// 同じ通知の2つの記録を合わせる。対応済みの情報が、未対応の記録で消されることはない。
export function mergeRow(current, incoming) {
  if (!current) return incoming;
  const merged = { ...current };
  for (const f of ['cid', 'rootUri', 'rootCid', 'authorHandle', 'authorDisplayName', 'content', 'replyDepth']) {
    if (incoming[f]) merged[f] = incoming[f];
  }
  if (incoming.images?.length) merged.images = incoming.images;
  for (const f of ['postedAt', 'fetchedAt', 'likedAt', 'repliedAt', 'repliedText', 'templateTitle']) {
    merged[f] = current[f] || incoming[f] || null;
  }
  if ((STATUS_RANK[incoming.status] ?? 0) > (STATUS_RANK[current.status] ?? 0)) merged.status = incoming.status;
  return merged;
}

// Bluesky上の「自分のいいね」「自分の返信」の記録から、対応済みかどうかを反映する。変化した行だけ返す。
export function applyMyActivity(rows, likeRecords, postRecords) {
  const likes = new Map();
  for (const r of likeRecords) {
    const uri = r.value?.subject?.uri;
    if (uri) likes.set(uri, r.value.createdAt);
  }
  const replies = new Map();
  for (const r of postRecords) {
    const uri = r.value?.reply?.parent?.uri;
    // 新しい順に並んでいるため、後から入る古い方(=最初の返信)が残る
    if (uri) replies.set(uri, r.value);
  }
  const changed = [];
  for (const row of rows) {
    const like = likes.get(row.uri);
    const reply = replies.get(row.uri);
    const next = { ...row };
    if (like && !row.likedAt) next.likedAt = like;
    if (reply && row.status !== 'replied') {
      next.status = 'replied';
      next.repliedAt = reply.createdAt;
      next.repliedText = reply.text;
    }
    if (next.likedAt !== row.likedAt || next.status !== row.status) changed.push(next);
  }
  return changed;
}

// ---------- 本文のリンク・ハッシュタグ・メンション ----------
const encoder = new TextEncoder();
const byteLength = (s) => encoder.encode(s).length;
const INVISIBLE = '\\u00AD\\u2060\\u200A\\u200B\\u200C\\u200D\\u20e2';
const TAG_REGEX = new RegExp(`(^|\\s)[#＃]((?!\\ufe0f)[^\\s${INVISIBLE}]*[^\\d\\s\\p{P}${INVISIBLE}]+[^\\s${INVISIBLE}]*)`, 'gu');
const URL_REGEX = /(^|\s|\()(https?:\/\/\S+)/gi;
const MENTION_REGEX = /(^|\s|\()@([a-zA-Z0-9.-]+\.[a-zA-Z0-9-]*[a-zA-Z0-9])/g;

// Blueskyは文字数ではなくUTF-8のバイト位置でリンク範囲を指定する。
export function findFacets(text) {
  const out = [];
  const add = (start, str, feature) => {
    const byteStart = byteLength(text.slice(0, start));
    out.push({ index: { byteStart, byteEnd: byteStart + byteLength(str) }, features: [feature] });
  };
  for (const m of text.matchAll(MENTION_REGEX)) {
    add(m.index + m[1].length, `@${m[2]}`, { $type: 'app.bsky.richtext.facet#mention', handle: m[2] });
  }
  for (const m of text.matchAll(URL_REGEX)) {
    let uri = m[2];
    if (/[.,;:!?]$/.test(uri)) uri = uri.slice(0, -1);
    if (/[)]$/.test(uri) && !uri.includes('(')) uri = uri.slice(0, -1);
    add(m.index + m[1].length, uri, { $type: 'app.bsky.richtext.facet#link', uri });
  }
  for (const m of text.matchAll(TAG_REGEX)) {
    const tag = m[2].trim().replace(/\p{P}+$/gu, '');
    if (!tag || tag.length > 64) continue;
    const start = m.index + m[1].length;
    add(start, text.slice(start, start + 1 + tag.length), { $type: 'app.bsky.richtext.facet#tag', tag });
  }
  return out.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

// ---------- 書き出し・読み込み ----------
export function validateExport(data) {
  if (!data || data.kind !== EXPORT_KIND) throw new Error('Reply Assistantの書き出しファイルではありません');
  if (data.version !== EXPORT_VERSION) throw new Error(`未対応の形式です(version ${data.version})`);
  for (const k of ['templates', 'nicknames', 'notifications', 'analytics', 'scheduled']) {
    if (!Array.isArray(data[k])) throw new Error(`ファイルが壊れています(${k})`);
  }
  return data;
}

// 更新日時が新しい方を残す(テンプレート・呼び名用)
export function newer(current, incoming) {
  if (!current) return incoming;
  return (incoming.updatedAt || '') > (current.updatedAt || '') ? incoming : current;
}

export function searchTemplates(templates, q, type) {
  const s = q.trim().toLowerCase();
  return templates.filter((t) => t.type === type && (!s
    || t.trigger.toLowerCase().startsWith(s)
    || t.title.toLowerCase().includes(s)
    || t.keywords.some((k) => k.toLowerCase().includes(s))));
}

export function niceStep(max, steps = 4) {
  const rough = max / steps;
  const mag = 10 ** Math.floor(Math.log10(rough || 1));
  const r = rough / mag;
  return Math.max(1, (r > 5 ? 10 : r > 2 ? 5 : r > 1 ? 2 : 1) * mag);
}
