// 自動保存は IndexedDB にだけ書く（コミットはしない）。キーは「ファイルのパス@開いたときのコミット」
const STORE = 'autosave';
let db;
const open = () => (db ??= new Promise((resolve, reject) => {
  const req = indexedDB.open('morixx-editor', 1);
  req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
}));
const run = async (mode, fn) => {
  const tx = (await open()).transaction(STORE, mode);
  const req = fn(tx.objectStore(STORE));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
};

const autosaveKey = (path, baseCommit) => `${path}@${baseCommit}`;

// record: { text, images: [{ path, bytes, width, height }] }
export const putAutosave = (path, baseCommit, record) => run('readwrite', (s) => s.put({ ...record, key: autosaveKey(path, baseCommit), path, baseCommit, savedAt: Date.now() }));
export const deleteAutosave = (path, baseCommit) => run('readwrite', (s) => s.delete(autosaveKey(path, baseCommit)));
// 同じファイルの自動保存を新しい順に返す（開いたときと違うコミットを元にしたものも含む）
export const autosavesFor = async (path) => (await run('readonly', (s) => s.getAll(IDBKeyRange.bound(`${path}@`, `${path}@￿`)))).sort((a, b) => b.savedAt - a.savedAt);
// 記事を消したときに、そのファイルの自動保存をすべて消す
export const deleteAutosavesFor = async (path) => Promise.all((await autosavesFor(path)).map((a) => deleteAutosave(path, a.baseCommit)));
