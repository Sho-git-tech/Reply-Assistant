import * as store from './store.js';
import * as bsky from './bsky.js';
import {
  EXPORT_KIND, EXPORT_VERSION, MAX_POST_GRAPHEMES, applyMyActivity, countGraphemes, escapeHtml as h, fillName,
  localDateString, mergeRow, newer, niceStep, notificationToRow, searchTemplates, validateExport,
} from './lib.js';

const $ = (id) => document.getElementById(id);
const PAGE = 30;
const MAX_IMAGE_BYTES = 976_560; // PC版と同じ、Blueskyの画像上限
const state = {
  rows: new Map(), templates: new Map(), nicknames: new Map(), analytics: new Map(), scheduled: [], drafts: new Map(),
  filter: 'unread', order: 'desc', shown: PAGE, tplFilter: 'reply', anPlatform: 'bluesky', anDays: 7,
  images: [], replyRow: null, editingTpl: null, showImages: false, draftId: null,
};

// ---------- 共通 ----------
let toastTimer;
function toast(msg, ms = 3500) {
  $('toast').textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms);
}
const when = (iso) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const nowIso = () => new Date().toISOString();

// 処理中はボタンを押せなくして、連打による二重送信を防ぐ
async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    toast(err.message, 6000);
    if (err instanceof bsky.LoginRequired) { renderLogin(); showView('settings'); }
  } finally {
    btn.disabled = false;
  }
}

function segment(id, onChange) {
  $(id).addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    for (const b of $(id).children) b.classList.toggle('on', b === btn);
    onChange(btn.dataset.v);
  });
}

function showView(name) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.view === name);
  if (name === 'analytics') renderAnalytics();
  window.scrollTo(0, 0);
}
$('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showView(b.dataset.view); });
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());

async function saveRows(rows) {
  if (!rows.length) return;
  await store.put('notifications', ...rows);
  for (const r of rows) state.rows.set(r.key, r);
}

// ---------- 通知 ----------
const DEPTH = { mention: 'メンション', direct: 'リプライ', nested: 'リプライへの返信' };
const nickKey = (r) => `${r.platform}:${r.authorHandle}`;
const nameFor = (r) => state.nicknames.get(nickKey(r))?.nickname || r.authorDisplayName;

function visibleRows() {
  const q = $('home-search').value.trim().toLowerCase();
  const history = state.filter === 'history';
  const time = (r) => Date.parse((history && (r.repliedAt || r.likedAt)) || r.postedAt || r.fetchedAt) || 0;
  return [...state.rows.values()]
    .filter((r) => {
      if (history ? !(r.status === 'replied' || r.likedAt) : r.platform !== 'bluesky') return false;
      if (state.filter === 'unread' && r.status !== 'unread') return false;
      return !q || [r.authorDisplayName, r.authorHandle, r.content, r.repliedText, state.nicknames.get(nickKey(r))?.nickname].some((s) => s?.toLowerCase().includes(q));
    })
    .sort((a, b) => (state.order === 'desc' ? time(b) - time(a) : time(a) - time(b)));
}

function picsHtml(r) {
  if (!r.images?.length) return '';
  if (!state.showImages) return `<button class="link" data-act="pics">画像${r.images.length}枚を表示</button>`;
  return `<div class="pics">${r.images.map((u) => `<img src="${h(u)}" alt="" loading="lazy" />`).join('')}</div>`;
}

function cardHtml(r) {
  const actions = state.filter !== 'history' && r.platform === 'bluesky';
  return `<li class="card" data-key="${h(r.key)}">
    <div class="head"><strong>${h(r.authorDisplayName)}</strong><span>@${h(r.authorHandle)}</span></div>
    <div class="head"><span>${when(r.postedAt || r.fetchedAt)}</span>
      ${r.platform === 'x' ? '<span class="tag">X</span>' : ''}
      ${DEPTH[r.replyDepth] ? `<span class="tag ${r.replyDepth}">${DEPTH[r.replyDepth]}</span>` : ''}
      ${r.likedAt ? '<span class="tag done">いいね済み</span>' : ''}
      ${r.status === 'replied' ? '<span class="tag done">返信済み</span>' : r.status === 'dismissed' ? '<span class="tag">既読</span>' : ''}
    </div>
    <p class="text">${h(r.content)}</p>
    ${picsHtml(r)}
    ${r.replyDepth === 'nested' && r.platform === 'bluesky' ? '<button class="link" data-act="thread">元のやり取りを見る</button><div class="thread"></div>' : ''}
    ${r.repliedText ? `<blockquote>${h(r.repliedText)}</blockquote>` : ''}
    ${r.repliedAt ? `<div class="muted">返信 ${when(r.repliedAt)}${r.templateTitle ? `・${h(r.templateTitle)}` : ''}</div>` : ''}
    ${actions ? `<div class="acts">
      <button class="primary" data-act="reply">返信</button>
      <button data-act="like" ${r.likedAt ? 'disabled' : ''}>${r.likedAt ? 'いいね済み' : 'いいね'}</button>
      ${r.status === 'unread' ? '<button data-act="dismiss">既読</button>' : ''}</div>` : ''}
  </li>`;
}

function renderHome() {
  const rows = visibleRows();
  const empty = state.rows.size ? '表示する通知はありません。' : 'まだデータがありません。設定からログインとデータの読み込みをしてください。';
  $('home-list').innerHTML = rows.slice(0, state.shown).map(cardHtml).join('') || `<li class="card muted">${empty}</li>`;
  $('home-more').hidden = rows.length <= state.shown;
  const unread = [...state.rows.values()].filter((r) => r.platform === 'bluesky' && r.status === 'unread').length;
  $('badge').textContent = unread > 99 ? '99+' : unread;
  $('badge').hidden = !unread;
}
const resetHome = () => { state.shown = PAGE; renderHome(); };
segment('home-filter', (v) => { state.filter = v; resetHome(); });
$('home-search').addEventListener('input', resetHome);
$('home-more').addEventListener('click', () => { state.shown += PAGE; renderHome(); });
$('home-sort').addEventListener('click', () => {
  state.order = state.order === 'desc' ? 'asc' : 'desc';
  $('home-sort').textContent = state.order === 'desc' ? '新しい順' : '古い順';
  resetHome();
});

$('home-list').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = btn.closest('[data-key]');
  const row = state.rows.get(card.dataset.key);
  const act = btn.dataset.act;
  if (act === 'reply') openReply(row);
  if (act === 'pics') btn.outerHTML = `<div class="pics">${row.images.map((u) => `<img src="${h(u)}" alt="" />`).join('')}</div>`;
  if (act === 'dismiss') busy(btn, async () => { await saveRows([{ ...row, status: 'dismissed' }]); renderHome(); });
  if (act === 'like') busy(btn, async () => {
    const res = await bsky.like(row);
    await saveRows([{ ...state.rows.get(row.key), likedAt: nowIso() }]);
    renderHome();
    toast(res.already ? 'すでにいいね済みでした' : 'いいねしました');
  });
  if (act === 'thread') busy(btn, async () => {
    const items = await bsky.fetchThread(row.uri);
    card.querySelector('.thread').innerHTML = items.map((t) => `<blockquote><span class="muted">${h(t.name)} @${h(t.handle)}</span>\n${h(t.text)}</blockquote>`).join('') || '<p class="muted">元のやり取りを取得できませんでした。</p>';
    btn.remove();
  });
});

// ---------- 同期 ----------
async function sync() {
  $('sync-status').textContent = '同期中...';
  try {
    const known = new Set([...state.rows.values()].filter((r) => r.platform === 'bluesky').map((r) => r.uri));
    const fetched = await bsky.fetchNotifications(known);
    const added = fetched.filter((n) => !known.has(n.uri)).length;
    await saveRows(fetched.map((n) => mergeRow(state.rows.get(n.uri), notificationToRow(n))));

    // 直近14日の未対応分だけ、PCや公式アプリで対応済みになっていないか照合する
    const limit = new Date(Date.now() - 14 * 86400e3).toISOString();
    const targets = [...state.rows.values()].filter((r) => r.platform === 'bluesky' && r.postedAt > limit && (r.status !== 'replied' || !r.likedAt));
    if (targets.length) {
      const since = targets.reduce((min, r) => (r.postedAt < min ? r.postedAt : min), targets[0].postedAt);
      const mine = await bsky.fetchMyActivity(since);
      // 照合中に画面で操作された分を古い内容で上書きしないよう、最新の行に適用する
      await saveRows(applyMyActivity(targets.map((r) => state.rows.get(r.key)), mine.likes, mine.posts));
    }
    if (!state.analytics.has(`bluesky:${localDateString()}`)) await takeAnalytics().catch(() => {});
    await store.setValue('lastSync', nowIso());
    $('sync-status').textContent = `新着${added}件`;
  } catch (err) {
    $('sync-status').textContent = '';
    throw err;
  } finally {
    renderHome();
  }
}
$('sync-btn').addEventListener('click', () => busy($('sync-btn'), sync));

// ---------- 返信 ----------
function counter(input, out) {
  const n = countGraphemes(input.value);
  out.textContent = `${n} / ${MAX_POST_GRAPHEMES}`;
  out.classList.toggle('error', n > MAX_POST_GRAPHEMES);
  return n;
}
let replyTemplate = null;
function openReply(row) {
  state.replyRow = row;
  replyTemplate = null;
  $('reply-to').textContent = `${row.authorDisplayName} (@${row.authorHandle}) 宛`;
  $('reply-src').textContent = row.content;
  $('reply-nick').value = nameFor(row);
  $('reply-search').value = '';
  $('reply-text').value = '';
  $('reply-error').textContent = row.status === 'replied' ? 'この相手には返信済みです。' : '';
  counter($('reply-text'), $('reply-count'));
  renderReplyTemplates();
  $('reply-dialog').showModal();
}
function renderReplyTemplates() {
  $('reply-tpls').innerHTML = searchTemplates([...state.templates.values()], $('reply-search').value, 'reply')
    .map((t) => `<button type="button" data-id="${h(t.id)}">${h(t.title)}</button>`).join('') || '<span class="muted">該当するテンプレートはありません</span>';
}
$('reply-search').addEventListener('input', renderReplyTemplates);
$('reply-text').addEventListener('input', () => counter($('reply-text'), $('reply-count')));
$('reply-tpls').addEventListener('click', (e) => {
  const t = state.templates.get(e.target.closest('button')?.dataset.id);
  if (!t) return;
  replyTemplate = t;
  $('reply-text').value = fillName(t.body, nameFor(state.replyRow));
  counter($('reply-text'), $('reply-count'));
});
$('reply-nick-save').addEventListener('click', () => busy($('reply-nick-save'), async () => {
  const nickname = $('reply-nick').value.trim();
  if (!nickname) throw new Error('呼び名を入力してください');
  const row = state.replyRow;
  const old = nameFor(row);
  const rec = { key: nickKey(row), platform: row.platform, handle: row.authorHandle, nickname, updatedAt: nowIso() };
  await store.put('nicknames', rec);
  state.nicknames.set(rec.key, rec);
  if (old && old !== nickname) $('reply-text').value = $('reply-text').value.split(old).join(nickname);
  counter($('reply-text'), $('reply-count'));
  toast('呼び名を登録しました');
}));
$('reply-send').addEventListener('click', () => busy($('reply-send'), async () => {
  const text = $('reply-text').value.trim();
  const row = state.replyRow;
  const tpl = replyTemplate;
  $('reply-error').textContent = '';
  try {
    if (!text) throw new Error('送信内容を入力してください');
    if (countGraphemes(text) > MAX_POST_GRAPHEMES) throw new Error('300文字以内にしてください');
    const existing = await bsky.findMyReply(row.uri);
    if (existing && !confirm(`すでに返信済みです。\n\n「${existing.text}」\n\nもう一度返信しますか？`)) {
      await saveRows([{ ...state.rows.get(row.key), status: 'replied', repliedAt: row.repliedAt || existing.createdAt, repliedText: row.repliedText || existing.text }]);
      $('reply-dialog').close();
      renderHome();
      return;
    }
    await bsky.reply(row, text);
  } catch (err) {
    $('reply-error').textContent = err.message;
    if (err instanceof bsky.LoginRequired) { $('reply-dialog').close(); throw err; }
    return;
  }
  await saveRows([{ ...state.rows.get(row.key), status: 'replied', repliedAt: nowIso(), repliedText: text, templateTitle: tpl?.title || null }]);
  $('reply-dialog').close();
  renderHome();
  toast('返信しました');
}));

// ---------- 投稿 ----------
const saveWip = () => store.setValue('wip', $('post-text').value);
function renderPostTemplates() {
  $('post-tpl').innerHTML = '<option value="">選択...</option>' + searchTemplates([...state.templates.values()], '', 'post').map((t) => `<option value="${h(t.id)}">${h(t.title)}</option>`).join('');
}
$('post-tpl').addEventListener('change', () => {
  const t = state.templates.get($('post-tpl').value);
  $('post-tpl').value = '';
  if (!t || ($('post-text').value.trim() && !confirm('入力中の本文を置き換えますか？'))) return;
  $('post-text').value = t.body;
  counter($('post-text'), $('post-count'));
  saveWip();
});
$('post-text').addEventListener('input', () => { counter($('post-text'), $('post-count')); saveWip(); });
$('post-to-tpl').addEventListener('click', () => {
  if (!$('post-text').value.trim()) return toast('登録する本文を入力してください');
  openTemplate({ type: 'post', trigger: '', title: '', body: $('post-text').value, keywords: [] });
});

// 縦横のサイズは変えず、画質だけを調整して上限に収める。再変換により位置情報などの付加情報も消える。
async function prepareImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error(`${file.name}: 画像を読み込めませんでした`); });
    let { naturalWidth: width, naturalHeight: height } = img;
    // iPhoneのブラウザが扱える上限(約1,677万画素)を超える写真だけは縮小が必要
    const scale = Math.min(1, Math.sqrt(16_000_000 / (width * height)));
    width = Math.floor(width * scale);
    height = Math.floor(height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const encode = (type, q) => new Promise((resolve) => { canvas.toBlob(resolve, type, q); });
    const done = async (blob) => ({ data: await blob.arrayBuffer(), type: blob.type, width, height });
    if (file.type === 'image/png') {
      ctx.drawImage(img, 0, 0, width, height);
      const png = await encode('image/png');
      if (png && png.size <= MAX_IMAGE_BYTES) return await done(png);
      ctx.clearRect(0, 0, width, height);
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    for (const q of [0.92, 0.85, 0.75, 0.6, 0.45, 0.3]) {
      const jpg = await encode('image/jpeg', q);
      if (jpg && jpg.size <= MAX_IMAGE_BYTES) return await done(jpg);
    }
    throw new Error(`${file.name}: 圧縮しても約1MBに収まりませんでした`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
let thumbUrls = [];
function renderImages() {
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls = state.images.map((i) => URL.createObjectURL(new Blob([i.data], { type: i.type })));
  $('post-images').innerHTML = thumbUrls.map((u, i) => `<div><img src="${u}" alt="" /><button data-i="${i}" aria-label="${i + 1}枚目を外す">✕</button></div>`).join('');
}
$('post-images').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && !$('post-send').disabled) { state.images.splice(Number(b.dataset.i), 1); renderImages(); }
});
$('post-files').addEventListener('change', () => busy($('post-send'), async () => {
  const files = [...$('post-files').files];
  $('post-files').value = '';
  const room = 4 - state.images.length;
  try {
    for (const f of files.slice(0, room)) state.images.push(await prepareImage(f));
  } finally {
    renderImages();
  }
  if (files.length > room) toast('画像は4枚までです');
}));

async function clearPost() {
  if (state.draftId) { await store.remove('drafts', state.draftId); state.drafts.delete(state.draftId); }
  state.draftId = null;
  state.images = [];
  $('post-text').value = '';
  await saveWip();
  counter($('post-text'), $('post-count'));
  renderImages();
  renderDrafts();
}
$('post-send').addEventListener('click', () => busy($('post-send'), async () => {
  const text = $('post-text').value.trim();
  if (!text && !state.images.length) throw new Error('投稿内容を入力してください');
  if (countGraphemes(text) > MAX_POST_GRAPHEMES) throw new Error('300文字以内にしてください');
  if (!confirm('Blueskyに投稿しますか？')) return;
  $('post-result').textContent = '投稿中...';
  try {
    const url = await bsky.post(text, state.images);
    $('post-result').innerHTML = `投稿しました <a href="${h(url)}" target="_blank" rel="noopener">投稿を見る</a>`;
  } catch (err) {
    $('post-result').textContent = `投稿できませんでした: ${err.message}（通信エラーの場合は、再送の前に投稿されていないかご確認ください）`;
    throw err;
  }
  await clearPost();
}));
$('post-draft').addEventListener('click', () => busy($('post-draft'), async () => {
  const text = $('post-text').value;
  if (!text.trim() && !state.images.length) throw new Error('保存する内容がありません');
  const d = { id: state.draftId || crypto.randomUUID(), text, images: [...state.images], updatedAt: nowIso() };
  await store.put('drafts', d);
  state.drafts.set(d.id, d);
  state.draftId = null;
  state.images = [];
  $('post-text').value = '';
  await saveWip();
  counter($('post-text'), $('post-count'));
  renderImages();
  renderDrafts();
  toast('下書きに保存しました');
}));
function renderDrafts() {
  $('draft-list').innerHTML = [...state.drafts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((d) => `<li class="card" data-id="${h(d.id)}">
    <div class="muted">${when(d.updatedAt)}${d.images.length ? `・画像${d.images.length}枚` : ''}</div><p class="text">${h(d.text)}</p>
    <div class="acts"><button data-act="use">編集する</button><button data-act="del">削除</button></div></li>`).join('') || '<li class="card muted">下書きはありません。</li>';
}
$('draft-list').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  const d = act && state.drafts.get(e.target.closest('[data-id]').dataset.id);
  if (!d) return;
  if (act === 'use') {
    if (($('post-text').value.trim() || state.images.length) && !confirm('入力中の内容を置き換えますか？')) return;
    state.draftId = d.id;
    state.images = [...d.images];
    $('post-text').value = d.text;
    saveWip();
    counter($('post-text'), $('post-count'));
    renderImages();
    window.scrollTo(0, 0);
  } else if (confirm('この下書きを削除しますか？')) {
    busy(e.target, async () => {
      await store.remove('drafts', d.id);
      state.drafts.delete(d.id);
      if (state.draftId === d.id) state.draftId = null;
      renderDrafts();
    });
  }
});

// ---------- テンプレート ----------
function renderTemplates() {
  $('tpl-list').innerHTML = searchTemplates([...state.templates.values()], '', state.tplFilter).map((t) => `<li class="card" data-id="${h(t.id)}">
    <strong>${h(t.title)}</strong> <span class="tag">${h(t.trigger)}</span><p class="text">${h(t.body)}</p>
    <div class="acts"><button data-act="edit">編集</button><button data-act="del">削除</button></div></li>`).join('') || '<li class="card muted">テンプレートはありません。</li>';
  renderPostTemplates();
}
segment('tpl-filter', (v) => { state.tplFilter = v; renderTemplates(); });
function openTemplate(t) {
  state.editingTpl = t.id || null;
  $('tpl-type').value = t.type;
  $('tpl-trigger').value = t.trigger;
  $('tpl-title').value = t.title;
  $('tpl-body').value = t.body;
  $('tpl-keywords').value = t.keywords.join(',');
  $('tpl-dialog').showModal();
}
$('tpl-new').addEventListener('click', () => openTemplate({ type: state.tplFilter, trigger: '', title: '', body: '', keywords: [] }));
$('tpl-form').addEventListener('submit', (e) => {
  e.preventDefault();
  busy(e.submitter || $('tpl-form').querySelector('.primary'), async () => {
    const t = {
      id: state.editingTpl || `m-${crypto.randomUUID()}`, type: $('tpl-type').value, trigger: $('tpl-trigger').value.trim(), title: $('tpl-title').value.trim(),
      body: $('tpl-body').value, keywords: $('tpl-keywords').value.split(/[,、]/).map((k) => k.trim()).filter(Boolean), updatedAt: nowIso(),
    };
    await store.put('templates', t);
    state.templates.set(t.id, t);
    $('tpl-dialog').close();
    renderTemplates();
    toast('保存しました');
  });
});
$('tpl-list').addEventListener('click', (e) => {
  const t = e.target.dataset.act && state.templates.get(e.target.closest('[data-id]').dataset.id);
  if (!t) return;
  if (e.target.dataset.act === 'edit') openTemplate(t);
  else if (confirm(`「${t.title}」を削除しますか？`)) busy(e.target, async () => { await store.remove('templates', t.id); state.templates.delete(t.id); renderTemplates(); });
});

// ---------- アナリティクス ----------
const METRICS = { likes: ['いいね', '#ec4899'], reposts: ['リポスト', '#22c55e'], replies: ['リプライ', '#3b82f6'], impressions: ['インプレッション', '#a855f7'], followers: ['フォロワー', '#f59e0b'] };
async function takeAnalytics() {
  const date = localDateString();
  const rec = { key: `bluesky:${date}`, platform: 'bluesky', date, impressions: null, ...(await bsky.fetchAnalytics()) };
  await store.put('analytics', rec);
  state.analytics.set(rec.key, rec);
}
function chartHtml(title, rows, keys, fromZero) {
  const used = keys.filter((k) => rows.some((r) => typeof r[k] === 'number'));
  if (!used.length) return '';
  const vals = rows.flatMap((r) => used.map((k) => r[k])).filter((v) => typeof v === 'number');
  const max = Math.max(1, ...vals);
  const low = fromZero ? 0 : Math.min(...vals);
  const step = niceStep(Math.max(1, max - low));
  const min = Math.floor(low / step) * step;
  const top = Math.max(min + step, Math.ceil(max / step) * step);
  const [W, H, L, R, T, B] = [360, 210, 44, 12, 10, 24];
  const t0 = Date.parse(rows[0].date);
  const span = Date.parse(rows.at(-1).date) - t0;
  // 記録がない日は間隔を空けて描く
  const x = (r) => (span ? L + ((Date.parse(r.date) - t0) / span) * (W - L - R) : (L + W - R) / 2);
  const y = (v) => T + (1 - (v - min) / (top - min)) * (H - T - B);
  let grid = '';
  for (let v = min; v <= top + step / 1000; v += step) grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--border)"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v).toLocaleString('ja-JP')}</text>`;
  const lines = used.map((k) => {
    const pts = rows.filter((r) => typeof r[k] === 'number');
    return `<polyline fill="none" stroke="${METRICS[k][1]}" stroke-width="2" points="${pts.map((r) => `${x(r)},${y(r[k])}`).join(' ')}"/>${pts.length <= 31 ? pts.map((r) => `<circle r="3" cx="${x(r)}" cy="${y(r[k])}" fill="${METRICS[k][1]}"/>`).join('') : ''}`;
  }).join('');
  const ends = span ? `<text x="${L}" y="${H - 6}">${rows[0].date.slice(5)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${rows.at(-1).date.slice(5)}</text>` : `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">${rows[0].date.slice(5)}</text>`;
  return `<div class="card chart" data-keys="${used.join()}" data-xs="${rows.map((r) => x(r).toFixed(1)).join()}"><h2>${title}</h2>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}">${grid}<line class="cursor" y1="${T}" y2="${H - B}" style="stroke:var(--muted)" hidden/>${lines}${ends}</svg>
    <div class="legend">${legendHtml(rows.at(-1), used)}</div></div>`;
}
const legendHtml = (r, keys) => `<b>${r.date.slice(5)}</b>${keys.map((k) => `<span><i style="background:${METRICS[k][1]}"></i>${METRICS[k][0]} ${r[k]?.toLocaleString('ja-JP') ?? '-'}</span>`).join('')}`;
let chartRows = [];
function renderAnalytics() {
  const all = [...state.analytics.values()].filter((r) => r.platform === state.anPlatform).sort((a, b) => a.date.localeCompare(b.date));
  // Xの記録は途中で終わっているため、最後の記録日から数える
  const base = state.anPlatform === 'x' && all.length ? new Date(all.at(-1).date) : new Date();
  base.setDate(base.getDate() - (state.anDays - 1));
  const from = state.anDays > 1000 ? '' : localDateString(base);
  const rows = chartRows = all.filter((r) => r.date >= from);
  if (!all.length) { $('an-body').innerHTML = '<p class="card muted">まだ記録がありません。</p>'; return; }
  const [last, prev] = [all.at(-1), all.at(-2)];
  const keys = Object.keys(METRICS).filter((k) => typeof last[k] === 'number');
  $('an-body').innerHTML = `<p class="muted">${last.date} の記録${prev ? `（比較: ${prev.date}）` : ''}</p>
    <div class="metrics">${keys.map((k) => {
    const d = prev && typeof prev[k] === 'number' ? last[k] - prev[k] : null;
    return `<div class="card"><span class="muted">${METRICS[k][0]}</span><b>${last[k].toLocaleString('ja-JP')}</b>${d === null ? '' : `<span class="muted ${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '+' : ''}${d.toLocaleString('ja-JP')}</span>`}</div>`;
  }).join('')}</div>
    ${rows.length ? `<div class="charts">${chartHtml('エンゲージメント', rows, ['likes', 'reposts', 'replies'], true)}${chartHtml('インプレッション', rows, ['impressions'], true)}${chartHtml('フォロワー', rows, ['followers'], false)}</div><p class="muted">グラフをタップすると、その日の数値を確認できます。</p>` : '<p class="card muted">この期間の記録はありません。</p>'}`;
}
$('an-body').addEventListener('pointerdown', pickPoint);
$('an-body').addEventListener('pointermove', pickPoint);
function pickPoint(e) {
  const svg = e.target.closest('svg');
  if (!svg) return;
  const card = svg.closest('.chart');
  const rect = svg.getBoundingClientRect();
  const px = ((e.clientX - rect.left) / rect.width) * 360;
  const xs = card.dataset.xs.split(',').map(Number);
  const i = xs.reduce((best, v, n) => (Math.abs(v - px) < Math.abs(xs[best] - px) ? n : best), 0);
  const cursor = svg.querySelector('.cursor');
  cursor.setAttribute('x1', xs[i]);
  cursor.setAttribute('x2', xs[i]);
  cursor.removeAttribute('hidden');
  card.querySelector('.legend').innerHTML = legendHtml(chartRows[i], card.dataset.keys.split(','));
}
segment('an-platform', (v) => { state.anPlatform = v; $('an-refresh').hidden = v === 'x'; renderAnalytics(); });
segment('an-days', (v) => { state.anDays = Number(v); renderAnalytics(); });
$('an-refresh').addEventListener('click', () => busy($('an-refresh'), async () => { await takeAnalytics(); renderAnalytics(); toast('更新しました'); }));

// ---------- 設定 ----------
function renderLogin() {
  const s = bsky.currentSession();
  $('login-form').hidden = Boolean(s);
  $('login-state').hidden = !s;
  $('login-state').innerHTML = s ? `<div class="row"><span class="grow">@${h(s.handle)} でログイン中</span><button id="logout-btn">ログアウト</button></div>` : '';
  $('logout-btn')?.addEventListener('click', () => { if (confirm('ログアウトしますか？（保存済みのデータは残ります）')) busy($('logout-btn'), async () => { await bsky.logout(); renderLogin(); }); });
}
$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  busy($('login-form').querySelector('button'), async () => {
    const pw = $('login-pw').value.trim();
    if (!/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i.test(pw)) throw new Error('アプリパスワード（xxxx-xxxx-xxxx-xxxx の形）を入力してください。普段のパスワードは使えません');
    await bsky.login($('login-id').value.trim().replace(/^@/, ''), pw).catch((err) => {
      throw err.status === 401 ? new Error('ハンドルかアプリパスワードが違います') : err;
    });
    $('login-pw').value = '';
    navigator.storage?.persist?.();
    renderLogin();
    toast('ログインしました');
  });
});

function renderDataState() {
  $('data-state').textContent = `通知 ${state.rows.size}件・テンプレート ${state.templates.size}件・呼び名 ${state.nicknames.size}件・分析 ${state.analytics.size}日分`;
  $('sched-count').textContent = `${state.scheduled.length}件`;
  const label = { pending: '予約中（書き出し時点）', posted: '投稿済み', failed: '失敗', canceled: 'キャンセル' };
  $('sched-list').innerHTML = [...state.scheduled].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)).map((s) => `<li><span class="muted">${when(s.scheduledAt)}・${h(label[s.status] || s.status)}</span><div class="text">${h(s.text)}</div></li>`).join('');
}
$('import-file').addEventListener('change', () => {
  const file = $('import-file').files[0];
  if (!file) return;
  busy($('export-btn'), async () => {
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('ファイルを読み取れませんでした'); } finally { $('import-file').value = ''; }
    validateExport(data);
    const batch = {
      templates: data.templates.map((t) => newer(state.templates.get(t.id), t)),
      nicknames: data.nicknames.map((n) => newer(state.nicknames.get(n.key), n)),
      notifications: data.notifications.map((n) => mergeRow(state.rows.get(n.key), n)),
      analytics: data.analytics,
      scheduled: data.scheduled,
    };
    await store.putBatch(batch);
    await loadAll();
    renderAll();
    toast(`読み込みました（通知${data.notifications.length}件・テンプレート${data.templates.length}件）`, 5000);
  });
});
$('export-btn').addEventListener('click', () => busy($('export-btn'), async () => {
  const data = {
    kind: EXPORT_KIND, version: EXPORT_VERSION, source: 'mobile', exportedAt: nowIso(),
    templates: [...state.templates.values()], nicknames: [...state.nicknames.values()], notifications: [...state.rows.values()],
    analytics: [...state.analytics.values()], scheduled: state.scheduled,
  };
  const file = new File([JSON.stringify(data)], `reply-assistant-mobile-${localDateString()}.json`, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch((err) => { if (err.name !== 'AbortError') throw err; });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}));

function applyTheme(light) {
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]').content = light ? '#f6f8fa' : '#0d1117';
}
$('set-light').addEventListener('change', () => { applyTheme($('set-light').checked); store.setValue('light', $('set-light').checked); });
$('set-images').addEventListener('change', () => { state.showImages = $('set-images').checked; store.setValue('showImages', state.showImages); renderHome(); });

// ---------- 起動 ----------
async function loadAll() {
  const [rows, templates, nicknames, analytics, scheduled, drafts] = await Promise.all(['notifications', 'templates', 'nicknames', 'analytics', 'scheduled', 'drafts'].map(store.getAll));
  state.rows = new Map(rows.map((r) => [r.key, r]));
  state.templates = new Map(templates.map((t) => [t.id, t]));
  state.nicknames = new Map(nicknames.map((n) => [n.key, n]));
  state.analytics = new Map(analytics.map((a) => [a.key, a]));
  state.scheduled = scheduled;
  state.drafts = new Map(drafts.map((d) => [d.id, d]));
}
function renderAll() { renderHome(); renderTemplates(); renderDrafts(); renderDataState(); renderAnalytics(); }

async function start() {
  await Promise.all([loadAll(), bsky.restoreSession()]);
  const [light, showImages, wip, lastSync] = await Promise.all(['light', 'showImages', 'wip', 'lastSync'].map(store.getValue));
  applyTheme(light);
  $('set-light').checked = Boolean(light);
  $('set-images').checked = state.showImages = Boolean(showImages);
  $('post-text').value = wip || '';
  counter($('post-text'), $('post-count'));
  if (lastSync) $('sync-status').textContent = `前回 ${when(lastSync)}`;
  renderLogin();
  renderAll();
  if (!bsky.currentSession()) showView('settings');
}
start().catch((err) => toast(`起動に失敗しました: ${err.message}`, 15000));

// 本体をiPhone内に保存する仕組み。新しい版は、ボタンを押したときだけ切り替える。
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const offer = () => { if (reg.waiting && navigator.serviceWorker.controller) $('update-btn').hidden = false; };
    offer();
    reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', offer));
    $('update-btn').addEventListener('click', () => {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      reg.waiting?.postMessage('activate');
    });
  }).catch(() => {});
}
