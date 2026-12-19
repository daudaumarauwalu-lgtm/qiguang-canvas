export type ClipboardImageOrigin = {
    storageKey: string;
    mimeType: string;
    bytes: number;
};

const ORIGIN_MAP_SYMBOL = Symbol.for("qiguang.clipboardImageOrigins");

function getOriginMap(): WeakMap<File, ClipboardImageOrigin> {
    const store = globalThis as Record<symbol, WeakMap<File, ClipboardImageOrigin> | undefined>;
    if (!store[ORIGIN_MAP_SYMBOL]) {
        store[ORIGIN_MAP_SYMBOL] = new WeakMap<File, ClipboardImageOrigin>();
    }
    return store[ORIGIN_MAP_SYMBOL]!;
}

/** Associate a transient clipboard paste File with the original canvas storageKey so pasting avoids re-encoding duplicates. */
export function markClipboardImageOrigin(file: File, origin: ClipboardImageOrigin): void {
    if (!origin.storageKey) return;
    getOriginMap().set(file, origin);
}

/** Retrieve the original canvas storageKey associated with a pasted clipboard image File, if any. */
export function readClipboardImageOrigin(file: File): ClipboardImageOrigin | undefined {
    return getOriginMap().get(file);
}
