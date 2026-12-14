import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";

type Store = Pick<LocalForage, "getItem" | "setItem" | "removeItem" | "keys">;
type Entry = { scope: string; bytes: number; usedAt: number; epoch: number };
type Index = { entries: Record<string, Entry>; epochs: Record<string, number> };
type Ticket = { scope: string; epoch: number };
const LOCK = "canvas-original-cache-v1";
// Disposable files get a separate, bounded budget. Never evict image_files or
// media_files: those can contain the only copy of an unsynchronised input.
export const ORIGINAL_DISK_BYTES = 512 * 1024 * 1024;
export const ORIGINAL_FILE_BYTES = ORIGINAL_DISK_BYTES / 2;
const IDLE_MS = 7 * 24 * 60 * 60 * 1000;

export function createCanvasOriginalPersistence(options: {
    store?: Store;
    lock?: <T>(work: () => Promise<T>) => Promise<T>;
    now?: () => number;
    maxBytes?: number;
} = {}) {
    const store = options.store || localforage.createInstance({ name: canvasDatabaseName(), storeName: "canvas_original_cache" });
    const now = options.now || Date.now;
    const maxBytes = options.maxBytes || ORIGINAL_DISK_BYTES;
    const locked = async <T>(fallback: T, work: () => Promise<T>, nonBlocking = false): Promise<T> => {
        try {
            if (options.lock) return await options.lock(work);
            // Without cross-tab exclusion this optional cache stays disabled.
            if (typeof navigator === "undefined" || !navigator.locks) return fallback;
            return await navigator.locks.request(LOCK, { ifAvailable: nonBlocking }, lock => lock ? work() : fallback);
        } catch { return fallback; } // Quota/private browsing failure is a cache miss.
    };
    const index = async (): Promise<Index> => await store.getItem<Index>("index") || { entries: {}, epochs: {} };
    const account = (scope: string) => scope.split(":", 1)[0];
    const blobKey = (scope: string, key: string) => JSON.stringify([scope, key]);
    return {
        begin(scope: string) {
            return locked<Ticket | null>(null, async () => ({ scope, epoch: (await index()).epochs[account(scope)] || 0 }));
        },
        read(scope: string, key: string, signal?: AbortSignal) {
            return locked<Blob | null>(null, async () => {
                if (signal?.aborted) return null;
                const state = await index(), id = blobKey(scope, key), entry = state.entries[id];
                if (!entry || entry.epoch !== (state.epochs[account(scope)] || 0) || now() - entry.usedAt > IDLE_MS) return null;
                const blob = await store.getItem<Blob>(id);
                if (signal?.aborted || !blob?.size || blob.size !== entry.bytes) return null;
                // Touch only the tiny index, never rewrite the Blob on a hit.
                if (now() - entry.usedAt > 60_000) {
                    entry.usedAt = now();
                    await store.setItem("index", state);
                }
                return blob;
            }, true);
        },
        write(ticket: Ticket | null, key: string, blob: Blob, signal?: AbortSignal) {
            return locked(false, async () => {
                if (!ticket || signal?.aborted || !blob.size || blob.size > Math.min(ORIGINAL_FILE_BYTES, maxBytes)) return false;
                const state = await index(), id = blobKey(ticket.scope, key);
                if ((state.epochs[account(ticket.scope)] || 0) !== ticket.epoch) return false;
                // An interrupted prior write may leave an unindexed blob. Enumerate
                // keys, not original bytes, and clean them during writes only.
                for (const candidate of await store.keys()) {
                    if (candidate !== "index" && !state.entries[candidate]) await store.removeItem(candidate);
                }
                let bytes = Object.values(state.entries).reduce((sum, entry) => sum + entry.bytes, 0);
                for (const [candidate, entry] of Object.entries(state.entries).sort((a, b) => a[1].usedAt - b[1].usedAt)) {
                    if (candidate !== id && now() - entry.usedAt <= IDLE_MS && bytes + blob.size <= maxBytes && Object.keys(state.entries).length < 512) continue;
                    await store.removeItem(candidate); delete state.entries[candidate]; bytes -= entry.bytes;
                }
                await store.setItem("index", state);
                if (signal?.aborted) return false;
                await store.setItem(id, blob);
                if (signal?.aborted) { await store.removeItem(id); return false; }
                state.entries[id] = { scope: ticket.scope, bytes: blob.size, usedAt: now(), epoch: ticket.epoch };
                await store.setItem("index", state);
                return true;
            });
        },
        clearAccount(accountId: string) {
            return locked(false, async () => {
                const state = await index();
                state.epochs[accountId] = (state.epochs[accountId] || 0) + 1;
                // Commit the fence before deleting: late downloads from another
                // tab cannot repopulate an account after logout.
                await store.setItem("index", state);
                for (const [id, entry] of Object.entries(state.entries)) if (account(entry.scope) === accountId) {
                    await store.removeItem(id); delete state.entries[id];
                }
                await store.setItem("index", state);
                return true;
            });
        },
    };
}

export const canvasOriginalPersistence = createCanvasOriginalPersistence();
