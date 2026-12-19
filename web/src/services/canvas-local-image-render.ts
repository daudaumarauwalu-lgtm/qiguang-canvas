import { readCanvasOriginal } from "./canvas-original-read";
import { useUserStore } from "@/stores/use-user-store";
import { decodeLocalImage, renderLocalImage } from "@/lib/canvas/canvas-local-image-render";
import type { LocalImageRecipe, LocalImageTransform } from "@/lib/canvas/canvas-local-image-result";

// Full exports used to be serialized by an open dialog. Keep that CPU/memory
// bound after the dialog closes, including a 12x12 split. Reuse a single worker
// and cache the decoded source bitmap across tiles of the same source image.
let exporting: Promise<unknown> = Promise.resolve();
let sharedWorker: Worker | null = null;
let sharedWorkerIdleTimer: ReturnType<typeof setTimeout> | null = null;
let workerJobSeq = 0;

function releaseSharedWorkerSoon() {
    if (sharedWorkerIdleTimer !== null) clearTimeout(sharedWorkerIdleTimer);
    sharedWorkerIdleTimer = setTimeout(() => {
        sharedWorkerIdleTimer = null;
        if (sharedWorker) {
            try { sharedWorker.postMessage({ releaseCache: true }); } catch {}
            sharedWorker.terminate();
            sharedWorker = null;
        }
    }, 8_000);
}

function destroySharedWorker() {
    if (sharedWorkerIdleTimer !== null) {
        clearTimeout(sharedWorkerIdleTimer);
        sharedWorkerIdleTimer = null;
    }
    if (sharedWorker) {
        sharedWorker.terminate();
        sharedWorker = null;
    }
}

async function exportOriginal(blob: Blob, transform: LocalImageTransform, signal: AbortSignal, sourceKey?: string) {
    const run = exporting.catch(() => {}).then(async () => {
        signal.throwIfAborted();
        if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") {
            const decoded = await decodeLocalImage(blob, signal);
            try { return await renderLocalImage(decoded.image, decoded.width, decoded.height, transform, Infinity, blob); }
            finally { decoded.release(); }
        }
        if (sharedWorkerIdleTimer !== null) {
            clearTimeout(sharedWorkerIdleTimer);
            sharedWorkerIdleTimer = null;
        }
        const worker = sharedWorker || (sharedWorker = new Worker(new URL("../lib/canvas/canvas-local-image-render.worker.ts", import.meta.url), { type: "module" }));
        const id = ++workerJobSeq;
        let abort = () => {};
        let crashedOrAborted = false;
        try {
            return await new Promise<{ blob: Blob; width: number; height: number }>((resolve, reject) => {
                abort = () => {
                    crashedOrAborted = true;
                    reject(signal.reason);
                };
                signal.addEventListener("abort", abort, { once: true });
                worker.onmessage = (event) => {
                    if (event.data?.id !== id) return;
                    if (event.data.blob instanceof Blob) resolve(event.data);
                    else reject(new Error("图片导出失败，请重试保存"));
                };
                worker.onerror = () => {
                    crashedOrAborted = true;
                    reject(new Error("图片处理暂不可用，请重试保存"));
                };
                worker.postMessage({ id, sourceKey, blob, transform });
                if (signal.aborted) abort();
            });
        } finally {
            signal.removeEventListener("abort", abort);
            worker.onmessage = null;
            worker.onerror = null;
            if (crashedOrAborted) destroySharedWorker();
            else releaseSharedWorkerSoon();
        }
    });
    exporting = run.catch(() => {});
    return run;
}

/** Materialize only the accepted immutable recipe. No node/page mutations. */
export async function materializeCanvasLocalImage(recipe: LocalImageRecipe, scope: string) {
    const controller = new AbortController();
    const owner = scope.slice(0, scope.indexOf(":"));
    const checkOwner = () => {
        if (owner !== "local" && useUserStore.getState().user?.id !== owner) controller.abort(new DOMException("账号已变化", "AbortError"));
    };
    const unsubscribe = useUserStore.subscribe(checkOwner);
    try {
        checkOwner(); controller.signal.throwIfAborted();
        if (recipe.kind === "ready") return recipe.blob;
        if (recipe.kind === "scene-plan") {
            const { openScenePlan } = await import("@/features/scene-plan/host-document");
            const { exportPng } = await import("@/features/scene-plan/core/exports");
            const scene = await openScenePlan({ scenePlan: recipe.scenePlan, references: recipe.references }, controller.signal);
            controller.signal.throwIfAborted();
            return await exportPng(scene);
        }
        const source = recipe.source;
        const blob = source.blob || await readCanvasOriginal(source.storageKey, { kind: "image", content: source.content, scope: source.scope, signal: controller.signal });
        if (!blob) throw new Error("原图读取失败，编辑内容已保留，请重试保存");
        controller.signal.throwIfAborted();
        const cacheKey = source.storageKey || source.content || "";
        return (await exportOriginal(blob, recipe.transform, controller.signal, cacheKey || undefined)).blob;
    } finally { unsubscribe(); }
}
