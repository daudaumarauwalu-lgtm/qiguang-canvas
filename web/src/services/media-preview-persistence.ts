import localforage from "localforage";

type PreviewStore = {
    getItem<T>(key: string): Promise<T | null>;
    setItem<T>(key: string, value: T): Promise<T>;
    removeItem(key: string): Promise<void>;
    keys(): Promise<string[]>;
};

type StoredPreview = { scope: string; key: string; blob: Blob; bytes: number; usedAt: number; writeId: string };
type Options = { store?: PreviewStore; now?: () => number; maxEntries?: number; maxBytes?: number; idleMs?: number };

// Derived WebPs are intentionally capped at the same 128 entries / 12 MiB as
// the in-memory cache. Seven idle days keeps reloads useful without turning a
// private browser cache into a second media library.
const DEFAULT_MAX_ENTRIES = 128;
const DEFAULT_MAX_BYTES = 12 * 1024 * 1024;
const DEFAULT_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const PREFIX = "preview:";

function storageKey(scope: string, key: string) {
    return `${PREFIX}${scope}:${key}`;
}

function isFamilyMember(key: string, baseKey: string) {
    return key === baseKey || key.startsWith(`${baseKey}\n`);
}

export function createMediaPreviewPersistence(options: Options = {}) {
    // A first thumbnail can initialize this store during a task's durable save.
    // Keep disposable cache upgrades away from the document database connection.
    const store = options.store || localforage.createInstance({ name: "infinite-canvas-previews", storeName: "media_preview_cache" }) as unknown as PreviewStore;
    const now = options.now || Date.now;
    const maxEntries = options.maxEntries || DEFAULT_MAX_ENTRIES;
    const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;
    const idleMs = options.idleMs || DEFAULT_IDLE_MS;
    const exactEpochs = new Map<string, number>();
    const familyEpochs = new Map<string, number>();
    const scopeEpochs = new Map<string, number>();
    const tails = new Map<string, Promise<void>>();
    let nextWriteId = 0;

    const scopeEpoch = (scope: string) => scopeEpochs.get(scope) || 0;
    const exactId = (scope: string, key: string) => `${scope}\n${key}`;
    const familyId = (scope: string, key: string) => `${scope}\n${key}`;
    const version = (scope: string, key: string) => {
        const families = [...familyEpochs]
            .filter(([id]) => {
                const separator = id.indexOf("\n");
                return id.slice(0, separator) === scope && isFamilyMember(key, id.slice(separator + 1));
            })
            .map(([, epoch]) => epoch)
            .sort((a, b) => a - b)
            .join(",");
        return `${scopeEpoch(scope)}:${exactEpochs.get(exactId(scope, key)) || 0}:${families}`;
    };
    const queue = (id: string, work: () => Promise<void>) => {
        const next = (tails.get(id) || Promise.resolve()).catch(() => undefined).then(work);
        tails.set(id, next);
        // `finally` mirrors a rejection into a new promise. Observe both paths
        // directly so an optional IndexedDB failure never becomes unhandled.
        void next.then(
            () => { if (tails.get(id) === next) tails.delete(id); },
            () => { if (tails.get(id) === next) tails.delete(id); },
        );
        return next;
    };
    const readStored = (key: string) => store.getItem<StoredPreview>(key);
    const removeIfOwned = async (key: string, writeId: string) => {
        const stored = await readStored(key);
        if (stored?.writeId === writeId) await store.removeItem(key);
    };
    const recordsForScope = async (scope: string) => {
        const keys = await store.keys();
        const records = await Promise.all(keys.filter((key) => key.startsWith(PREFIX)).map(async (key) => ({ storageKey: key, record: await readStored(key) })));
        return records.filter((item): item is { storageKey: string; record: StoredPreview } => item.record?.scope === scope && item.record.blob instanceof Blob);
    };
    const trimScope = async (scope: string) => {
        const cutoff = now() - idleMs;
        const records = await recordsForScope(scope);
        const fresh = records.filter((item) => item.record.usedAt >= cutoff);
        await Promise.all(records.filter((item) => item.record.usedAt < cutoff).map((item) => store.removeItem(item.storageKey)));
        let bytes = fresh.reduce((total, item) => total + item.record.bytes, 0);
        let remaining = fresh.length;
        for (const item of [...fresh].sort((a, b) => a.record.usedAt - b.record.usedAt || a.record.key.localeCompare(b.record.key))) {
            if (remaining <= maxEntries && bytes <= maxBytes) break;
            bytes -= item.record.bytes;
            remaining -= 1;
            await store.removeItem(item.storageKey);
        }
    };

    async function read(scope: string, key: string): Promise<Blob | null> {
        if (key.includes("?")) return null;
        const id = storageKey(scope, key);
        const startVersion = version(scope, key);
        const record = await readStored(id);
        if (!record || record.scope !== scope || record.key !== key || !(record.blob instanceof Blob) || !record.blob.type.startsWith("image/") || record.usedAt < now() - idleMs) {
            if (record) await store.removeItem(id);
            return null;
        }
        if (startVersion !== version(scope, key)) return null;
        record.usedAt = now();
        await queue(id, async () => {
            if (startVersion !== version(scope, key)) return;
            const current = await readStored(id);
            if (current?.writeId === record.writeId) await store.setItem(id, record);
        });
        if (startVersion !== version(scope, key)) return null;
        return record.blob;
    }

    function save(scope: string, key: string, blob: Blob) {
        if (!blob.type.startsWith("image/") || key.includes("?")) return Promise.resolve();
        const id = storageKey(scope, key);
        const startVersion = version(scope, key);
        const writeId = `${now()}:${++nextWriteId}`;
        return queue(id, async () => {
            if (startVersion !== version(scope, key)) return;
            const record: StoredPreview = { scope, key, blob, bytes: blob.size, usedAt: now(), writeId };
            await store.setItem(id, record);
            if (startVersion !== version(scope, key)) {
                await removeIfOwned(id, writeId);
                return;
            }
            await trimScope(scope);
        });
    }

    function invalidate(scope: string, key: string) {
        const id = exactId(scope, key);
        exactEpochs.set(id, (exactEpochs.get(id) || 0) + 1);
        const storedKey = storageKey(scope, key);
        return queue(storedKey, async () => { await store.removeItem(storedKey); });
    }

    function invalidateFamily(scope: string, baseKey: string) {
        const id = familyId(scope, baseKey);
        familyEpochs.set(id, (familyEpochs.get(id) || 0) + 1);
        return recordsForScope(scope).then((records) => Promise.all(records.filter((item) => isFamilyMember(item.record.key, baseKey)).map((item) => queue(item.storageKey, async () => { await store.removeItem(item.storageKey); })))).then(() => undefined);
    }

    function clearScope(scope: string) {
        scopeEpochs.set(scope, scopeEpoch(scope) + 1);
        return recordsForScope(scope).then((records) => Promise.all(records.map((item) => queue(item.storageKey, async () => { await store.removeItem(item.storageKey); })))).then(() => undefined);
    }

    return { read, save, invalidate, invalidateFamily, clearScope };
}

export const mediaPreviewPersistence = createMediaPreviewPersistence();
