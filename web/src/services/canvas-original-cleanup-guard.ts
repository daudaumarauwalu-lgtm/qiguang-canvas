// Undo lives in an editor's memory. A shared browser lock keeps local originals
// alive while any editor is open; physical garbage collection takes the same
// lock exclusively. Browser closure releases it without timers or stale leases.
const ORIGINALS_LOCK = "infinite-canvas:editing-originals:v1";

export function createCanvasOriginalCleanupGuard(locks?: Pick<LockManager, "request">) {
    let release: (() => void) | undefined;
    return {
        setEditing(editing: boolean) {
            if (!editing) { release?.(); release = undefined; return; }
            if (release || !locks) return;
            const closed = new Promise<void>((resolve) => { release = resolve; });
            void locks.request(ORIGINALS_LOCK, { mode: "shared" }, () => closed).catch(() => {
                // Deletion will also require a successful exclusive lock.
            });
        },
        async deleteUnused(remove: () => Promise<string[]>): Promise<string[]> {
            if (!locks) return [];
            return locks.request(ORIGINALS_LOCK, { mode: "exclusive", ifAvailable: true }, (lock) => lock ? remove() : []);
        },
    };
}
