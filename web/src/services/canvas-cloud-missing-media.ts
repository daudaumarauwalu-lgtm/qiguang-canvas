export type CanvasMissingImageRestoreRequest = { scope: string; storageKey: string; signal?: AbortSignal };

/** Pure-local desktop edition stores all images on local disk/IndexedDB; no remote cloud ledger exists. */
export async function restoreCanvasMissingImage(_request: CanvasMissingImageRestoreRequest): Promise<boolean> {
    return false;
}
