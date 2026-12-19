import { canvasDatabaseName } from "#canvas-database-scope";
// Stores sharing the business database must exist before localforage instances open them independently.
// Preserve every existing store and record, including stores owned by older releases.
const stores = [
    "app_state", "canvas_assistant", "canvas_change_diagnostics_v1", "canvas_cloud_sync_v1",
    "canvas_original_cache", "generation_history", "generation_history_migrations", "image_files",
    "image_generation_logs", "local_prompt_library", "media_files", "video_generation_logs", "local-forage-detect-blob-support",
];

export let canvasDatabaseOpenError: unknown;

export async function prepareCanvasDatabase(onBlocked: () => void) {
    if (typeof indexedDB === "undefined") return;
    const open = (version?: number) => new Promise<IDBDatabase>((resolve, reject) => {
        let request: IDBOpenDBRequest;
        try {
            request = version === undefined ? indexedDB.open(canvasDatabaseName()) : indexedDB.open(canvasDatabaseName(), version);
        } catch (error) {
            canvasDatabaseOpenError = error;
            reject(error);
            return;
        }
        request.onblocked = onBlocked;
        request.onupgradeneeded = () => {
            const db = request.result;
            for (const name of stores) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
        };
        request.onerror = () => { canvasDatabaseOpenError = request.error; reject(request.error); };
        request.onsuccess = () => resolve(request.result);
    });
    let db = await open();
    while (true) {
        const complete = stores.every(name => db.objectStoreNames.contains(name));
        const next = db.version + 1;
        db.close();
        if (complete) { canvasDatabaseOpenError = undefined; return; }
        try {
            db = await open(next);
        } catch (error) {
            // An older tab may have added a store between the inspection and the upgrade.
            if (!(error instanceof DOMException) || error.name !== "VersionError") throw error;
            db = await open();
        }
    }
}
