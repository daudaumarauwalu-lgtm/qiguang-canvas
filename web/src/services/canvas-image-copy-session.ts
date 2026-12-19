import { copyCanvasImageToSystemClipboard, type CanvasImageClipboardOutcome } from "@/lib/canvas/canvas-node-copy";
import { readCanvasOriginal, readCanvasOriginalMetadata } from "./canvas-original-read";
import { beginCanvasSaveTiming, timeCanvasSave } from "./canvas-save-timing";

type Source = { storageKey?: string; content?: string; mimeType?: string };

/** Page-owned: no document/store writes, account sharing, or persistent cache. */
export function createCanvasImageCopySession(signal: AbortSignal, scope: string, projectId: string) {
    let pending = false;
    return {
        // Ignore further clicks until this write settles, including other images:
        // competing asynchronous OS writes can otherwise overwrite each other.
        copy(source: Source): Promise<CanvasImageClipboardOutcome> | undefined {
            if (signal.aborted || pending) return undefined;
            pending = true;
            const copyController = new AbortController();
            const copySignal = AbortSignal.any([signal, copyController.signal]);
            const endTotal = beginCanvasSaveTiming(projectId, "copy-total");
            let endWrite: ReturnType<typeof beginCanvasSaveTiming> | undefined;
            const readOriginal = () => timeCanvasSave(projectId, "copy-read", async () => {
                signal.throwIfAborted();
                const blob = await readCanvasOriginal(source.storageKey, { kind: "image", content: source.content, scope, signal: copySignal,
                    onCacheHit: () => beginCanvasSaveTiming(projectId, "copy-cache")("completed"),
                });
                signal.throwIfAborted();
                return blob;
            });
            // Known formats start writing inside the gesture. Legacy missing metadata is resolved first;
            // browsers requiring a fresh gesture report permission denial, never a false format error.
            const write = (mimeType?: string) => copyCanvasImageToSystemClipboard({ mimeType, storageKey: source.storageKey, readOriginal,
                onOriginalReady: () => { endWrite = beginCanvasSaveTiming(projectId, "clipboard-write"); },
            });
            const operation = source.mimeType?.startsWith("image/") ? write(source.mimeType)
                : readCanvasOriginalMetadata(source.storageKey, { kind: "image", content: source.content, scope, signal: copySignal })
                    .then(metadata => { signal.throwIfAborted(); return write(metadata.mimeType); }, () => "source-unavailable" as const);
            return operation.catch(() => "source-unavailable" as const).then(outcome => {
                const state = signal.aborted ? "cancelled" : outcome === "copied" ? "completed" : "failed";
                endTotal(state); endWrite?.(state);
                return outcome;
            }).finally(() => { copyController.abort(); pending = false; });
        },
    };
}
