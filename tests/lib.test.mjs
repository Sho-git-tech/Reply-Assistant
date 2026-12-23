// 実行: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMyActivity, countGraphemes, fillName, findFacets, mergeRow, newer, notificationToRow, searchTemplates, validateExport } from '../lib.js';

const slice = (text, f) => Buffer.from(text).subarray(f.index.byteStart, f.index.byteEnd).toString();

test('絵文字や日本語があってもハッシュタグ・リンク・メンションの位置がずれない', () => {
  const text = 'おはよう☀️✨\n#AIイラスト #AIart https://example.com/a?b=1。 @example.bsky.social さん';
  const f = findFacets(text);
  assert.deepEqual(f.map((x) => slice(text, x)).slice(0, 2), ['#AIイラスト', '#AIart']);
  assert.equal(slice(text, f.at(-1)), '@example.bsky.social');
});
test('数字だけの#は対象外、末尾の句読点は含めない', () => {
  assert.equal(findFacets('#123').length, 0);
  assert.equal(findFacets('#猫！')[0].features[0].tag, '猫');
});
test('対応済みの記録は未対応の記録で上書きされない', () => {
  const done = { key: 'a', status: 'replied', likedAt: 'L', repliedAt: 'R', repliedText: 'T', content: 'x', images: [] };
  const fresh = { key: 'a', status: 'unread', likedAt: null, repliedAt: null, repliedText: null, content: 'y', images: [] };
  for (const m of [mergeRow(done, fresh), mergeRow(fresh, done)]) {
    assert.equal(m.status, 'replied'); assert.equal(m.likedAt, 'L'); assert.equal(m.repliedText, 'T');
  }
});
test('PC側のいいね・返信が反映され、変化した行だけ返る', () => {
  const rows = ['a', 'b', 'c'].map((uri) => ({ uri, status: 'unread', likedAt: null }));
  const changed = applyMyActivity(rows,
    [{ value: { subject: { uri: 'a' }, createdAt: '1' } }],
    [{ value: { reply: { parent: { uri: 'b' } }, createdAt: '3', text: '2通目' } }, { value: { reply: { parent: { uri: 'b' } }, createdAt: '2', text: '1通目' } }, { value: { text: '通常投稿' } }]);
  assert.deepEqual(changed.map((r) => [r.uri, r.status, r.likedAt, r.repliedText]), [['a', 'unread', '1', undefined], ['b', 'replied', null, '1通目']]);
});
test('通知の種類の判定', () => {
  const n = (reason, p, r) => notificationToRow({ uri: 'u', cid: 'c', reason, author: { handle: 'h', did: 'd' }, record: { text: '', ...(p && { reply: { parent: { uri: p }, root: { uri: r } } }) } }).replyDepth;
  assert.deepEqual([n('mention'), n('reply', 'x', 'x'), n('reply', 'y', 'x')], ['mention', 'direct', 'nested']);
});
test('呼び名に$が含まれてもそのまま入る', () => assert.equal(fillName('{name}さん、{name}', '$&'), '$&さん、$&'));
test('絵文字は1文字として数える', () => assert.equal(countGraphemes('👨‍👩‍👧あ'), 2));
test('新しい更新だけを採用する', () => {
  assert.equal(newer({ updatedAt: '2', v: 1 }, { updatedAt: '1', v: 2 }).v, 1);
  assert.equal(newer({ updatedAt: '1', v: 1 }, { updatedAt: '2', v: 2 }).v, 2);
});
test('テンプレートは種類で分かれる', () => {
  const t = [{ type: 'reply', trigger: 'おはよう', title: '朝', keywords: ['挨拶'] }, { type: 'post', trigger: 'おはよう', title: '投稿', keywords: [] }];
  assert.equal(searchTemplates(t, 'おは', 'reply').length, 1);
  assert.equal(searchTemplates(t, '挨', 'post').length, 0);
});
test('別のファイルは読み込まない', () => assert.throws(() => validateExport({ foo: 1 })));
