import { copyCanvasImageToSystemClipboard, type CanvasImageClipboardOutcome } from "@/lib/canvas/canvas-node-copy";
import { readCanvasOriginal, readCanvasOriginalMetadata } from "./canvas-original-read";

type Source = { storageKey?: string; content?: string; mimeType?: string };

/** Page-owned: no document/store writes, account sharing, or persistent cache. */
export function createCanvasImageCopySession(signal: AbortSignal, scope: string, _projectId: string) {
    let pending = false;
    return {
        // Ignore further clicks until this write settles, including other images:
        // competing asynchronous OS writes can otherwise overwrite each other.
        copy(source: Source): Promise<CanvasImageClipboardOutcome> | undefined {
            if (signal.aborted || pending) return undefined;
            pending = true;
            const copyController = new AbortController();
            const copySignal = AbortSignal.any([signal, copyController.signal]);
            const readOriginal = async () => {
                signal.throwIfAborted();
                const blob = await readCanvasOriginal(source.storageKey, { kind: "image", content: source.content, scope, signal: copySignal });
                signal.throwIfAborted();
                return blob;
            };
            const write = (mimeType?: string) => copyCanvasImageToSystemClipboard({ mimeType, storageKey: source.storageKey, readOriginal });
            const operation = source.mimeType?.startsWith("image/") ? write(source.mimeType)
                : readCanvasOriginalMetadata(source.storageKey, { kind: "image", content: source.content, scope, signal: copySignal })
                    .then(metadata => { signal.throwIfAborted(); return write(metadata.mimeType); }, () => "source-unavailable" as const);
            return operation.catch(() => "source-unavailable" as const).finally(() => { copyController.abort(); pending = false; });
        },
    };
}
