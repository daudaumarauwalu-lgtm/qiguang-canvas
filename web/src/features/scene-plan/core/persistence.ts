import { cloneDocument, validateDocument } from "./commands";
import type { SceneDocument } from "./types";
import { mirrorDesktopStateJson, readDesktopStateJson } from "@/services/desktop-state-mirror";

/** Hosts can substitute their own local storage; put must be atomic and reject older revisions. */
export type DocumentStorage = {
  get: () => Promise<unknown | null>;
  put: (document: SceneDocument) => Promise<void>;
};
export function createDocumentPersistence(storage: DocumentStorage) {
  let queue: Promise<void> = Promise.resolve();
  const accepted = new Map<string, number>();
  return {
    async loadDocument(): Promise<SceneDocument | null> {
      await queue;
      const saved = await storage.get();
      return saved === null ? null : cloneDocument(validateDocument(saved));
    },
    saveDocument(value: SceneDocument): Promise<void> {
      let document: SceneDocument;
      try {
        document = validateDocument(value);
      } catch (error) {
        return Promise.reject(error);
      }
      if (document.revision < (accepted.get(document.id) ?? -1))
        return Promise.reject(new Error("旧修订不能覆盖新修订"));
      accepted.set(document.id, document.revision);
      const operation = queue.then(() => storage.put(cloneDocument(document)));
      // A failed write is reported to its caller, but must not poison future saves.
      queue = operation.catch(() => undefined);
      return operation;
    },
  };
}
let databasePromise: Promise<IDBDatabase> | null = null;
function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("此浏览器不支持本地保存"));
      return;
    }
    const request = indexedDB.open("scene-plan-studio", 1);
    let rejected = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("documents"))
        request.result.createObjectStore("documents");
    };
    request.onsuccess = () => {
      if (rejected) {
        request.result.close();
        return;
      }
      request.result.onversionchange = () => {
        request.result.close();
        databasePromise = null;
      };
      resolve(request.result);
    };
    request.onerror = () => {
      rejected = true;
      reject(request.error ?? new Error("无法打开本地保存"));
    };
    request.onblocked = () => {
      rejected = true;
      reject(new Error("本地保存被其他页面占用，请关闭旧页面后重试"));
    };
  });
  databasePromise.catch(() => {
    databasePromise = null;
  });
  return databasePromise;
}
const storage: DocumentStorage = {
  async get() {
    const database = await openDatabase();
    const fromIdb = await new Promise<unknown | null>((resolve, reject) => {
      const transaction = database.transaction("documents", "readonly");
      const request = transaction.objectStore("documents").get("current");
      transaction.oncomplete = () => resolve(request.result ?? null);
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("读取本地保存失败"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("读取本地保存被中止"));
    });
    if (fromIdb !== null) return fromIdb;
    const fromDisk = await readDesktopStateJson<SceneDocument>("scene-plan");
    if (fromDisk) {
      await storage.put(fromDisk).catch(() => undefined);
    }
    return fromDisk;
  },
  async put(document) {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("documents", "readwrite");
      const store = transaction.objectStore("documents");
      let failure: Error | null = null;
      const request = store.get("current");
      request.onsuccess = () => {
        const current = request.result as SceneDocument | undefined;
        if (
          current?.id === document.id &&
          current.revision > document.revision
        ) {
          failure = new Error("旧修订不能覆盖新修订");
          transaction.abort();
          return;
        }
        store.put(document, "current");
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("本地保存失败"));
      transaction.onabort = () =>
        reject(failure ?? transaction.error ?? new Error("本地保存被中止"));
    });
    void mirrorDesktopStateJson("scene-plan", document, 200);
  },
};
const persistence = createDocumentPersistence(storage);
export const loadDocument = persistence.loadDocument;
export const saveDocument = persistence.saveDocument;
