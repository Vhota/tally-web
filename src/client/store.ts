/** A small wrapper around the browser's own database, which keeps working without a connection. */
type StoreName = "pages" | "outbox";

let opening: Promise<IDBDatabase> | undefined;
const open = () =>
  (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("vhota", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("pages");
      request.result.createObjectStore("outbox", { keyPath: "id" });
    };
    request.onsuccess = () => {
      request.result.onclose = () => (opening = undefined);
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    opening = undefined;
    throw error;
  }));

/** Runs one request, and waits until its result is safely written. */
async function run<T>(name: StoreName, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, mode, { durability: "strict" });
    const request = work(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error);
  });
}

export const store = {
  get: (name: StoreName, key: string) => run<any>(name, "readonly", (s) => s.get(key)),
  all: (name: StoreName) => run<any[]>(name, "readonly", (s) => s.getAll()),
  put: (name: StoreName, value: unknown, key?: string) => run(name, "readwrite", (s) => s.put(value, key)),
  delete: (name: StoreName, key: string) => run(name, "readwrite", (s) => s.delete(key)),
  clear: (name: StoreName) => run(name, "readwrite", (s) => s.clear()),
};
