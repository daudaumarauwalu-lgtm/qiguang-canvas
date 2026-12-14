type AtomicLocalStoreOptions = {
    name: string | (() => string);
    storeName: string | (() => string);
    initialize: () => Promise<unknown>;
};

export type AtomicLocalUpdateOptions = { shouldWrite: () => boolean };

// Preserve the original business error (including instanceof checks), adding
// only a bounded stage for diagnostics. Frozen errors remain unchanged.
function atStage(error: unknown, stage: string) {
    if (error && typeof error === "object") {
        try { if (!("localStoreStage" in error)) Object.defineProperty(error, "localStoreStage", { value: stage }); } catch { /* frozen error */ }
    }
    return error;
}

/** Owns only transaction boundaries; callers own serialization and business rules.
 * localforage still initializes the existing database through its public API.
 * No media/network work may run inside an update callback.
 */
export function createAtomicLocalStore(options: AtomicLocalStoreOptions) {
    async function open() {
        await options.initialize().catch(error => { throw atStage(error, "initialize"); });
        if (typeof indexedDB === "undefined") throw new Error("浏览器本地存储不可用，请保留当前内容后重试");
        const name = typeof options.name === "function" ? options.name() : options.name;
        return new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open(name);
            let failed = false;
            request.onblocked = () => {
                failed = true;
                reject(new Error("本地存储正在升级，请保留当前内容后重试"));
            };
            // Creating/migrating stores belongs to the existing initializer.
            request.onupgradeneeded = () => {
                failed = true;
                request.transaction?.abort();
                reject(new Error("本地存储尚未准备完成"));
            };
            request.onerror = () => reject(request.error || new Error("无法打开本地存储"));
            request.onsuccess = () => {
                const database = request.result;
                if (failed) { database.close(); return; }
                database.onversionchange = () => database.close();
                resolve(database);
            };
        });
    }

    async function transact<T>(key: string, update?: (current: T | null) => T, policy?: AtomicLocalUpdateOptions): Promise<T | null> {
        const database = await open().catch(error => { throw atStage(error, "open"); });
        return new Promise<T | null>((resolve, reject) => {
            let transaction: IDBTransaction;
            try {
                const storeName = typeof options.storeName === "function" ? options.storeName() : options.storeName;
                transaction = database.transaction(storeName, update ? "readwrite" : "readonly");
            } catch (error) {
                database.close();
                reject(atStage(error, "transaction"));
                return;
            }
            let result: T | null = null;
            let failure: unknown;
            let stage = "read";
            transaction.oncomplete = () => { database.close(); resolve(result); };
            transaction.onabort = () => {
                database.close();
                reject(atStage(failure || transaction.error || new Error("本地保存未完成，请重试"), stage));
            };
            const store = transaction.objectStore(transaction.objectStoreNames[0]);
            const read = store.get(key);
            read.onsuccess = () => {
                try {
                    result = read.result === undefined ? null : read.result;
                    if (!update) return;
                    stage = "validate";
                    const next = update(result);
                    if (next && typeof (next as { then?: unknown }).then === "function") {
                        throw new Error("本地存储修改必须同步完成");
                    }
                    // Match the committed snapshot even if a caller later changes its input.
                    result = structuredClone(next);
                    if (policy && !policy.shouldWrite()) { stage = "commit"; return; }
                    stage = "write";
                    const write = store.put(result, key);
                    write.onsuccess = () => { stage = "commit"; };
                } catch (error) {
                    failure = error;
                    transaction.abort();
                }
            };
        });
    }

    return {
        getItem: <T>(key: string) => transact<T>(key),
        updateItem: <T>(key: string, update: (current: T | null) => T, policy?: AtomicLocalUpdateOptions) => transact<T>(key, update, policy) as Promise<T>,
    };
}
