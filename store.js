// iPhone内(IndexedDB)への保存。外部には送信しない。
const DB_NAME = 'reply-assistant-mobile';
const KEYS = { kv: 'key', notifications: 'key', templates: 'id', nicknames: 'key', analytics: 'key', scheduled: 'id', drafts: 'id' };

let dbPromise = null;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      for (const [name, keyPath] of Object.entries(KEYS)) req.result.createObjectStore(name, { keyPath });
    };
    req.onsuccess = () => {
      // iOSが裏で接続を閉じた場合に、次の操作で開き直せるようにする
      req.result.onclose = () => { dbPromise = null; };
      resolve(req.result);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

async function run(names, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    const out = fn(tx);
    tx.oncomplete = () => resolve(out?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('保存に失敗しました(空き容量をご確認ください)'));
  });
}

export const getAll = (name) => run([name], 'readonly', (tx) => tx.objectStore(name).getAll());
export const put = (name, ...rows) => run([name], 'readwrite', (tx) => { for (const r of rows) tx.objectStore(name).put(r); });
export const remove = (name, key) => run([name], 'readwrite', (tx) => { tx.objectStore(name).delete(key); });

// 複数の表を1つの処理として保存する(途中で失敗したら全部取り消し)
export const putBatch = (batch) => run(Object.keys(batch), 'readwrite', (tx) => {
  for (const [name, rows] of Object.entries(batch)) for (const r of rows) tx.objectStore(name).put(r);
});

export async function getValue(key) {
  return (await run(['kv'], 'readonly', (tx) => tx.objectStore('kv').get(key)))?.value;
}
export const setValue = (key, value) => put('kv', { key, value });
export const removeValue = (key) => remove('kv', key);
