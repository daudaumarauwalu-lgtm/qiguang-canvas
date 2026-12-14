import { readCanvasOriginal } from "./canvas-original-read";
import { useUserStore } from "@/stores/use-user-store";
import { decodeLocalImage, renderLocalImage } from "@/lib/canvas/canvas-local-image-render";
import type { LocalImageRecipe, LocalImageTransform } from "@/lib/canvas/canvas-local-image-result";

// Full exports used to be serialized by an open dialog. Keep that CPU/memory
// bound after the dialog closes, including a 12x12 split. This is only an
// encoding lane, not a second upload queue. Resolve dependencies before it.
let exporting: Promise<unknown> = Promise.resolve();
async function exportOriginal(blob: Blob, transform: LocalImageTransform, signal: AbortSignal) {
    const run = exporting.catch(() => {}).then(async () => {
        signal.throwIfAborted();
        if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") {
            const decoded = await decodeLocalImage(blob, signal);
            try { return await renderLocalImage(decoded.image, decoded.width, decoded.height, transform, Infinity, blob); }
            finally { decoded.release(); }
        }
        const worker = new Worker(new URL("../lib/canvas/canvas-local-image-render.worker.ts", import.meta.url), { type: "module" });
        let abort = () => {};
        try {
            return await new Promise<{ blob: Blob; width: number; height: number }>((resolve, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener("abort", abort, { once: true });
                worker.onmessage = event => event.data.blob instanceof Blob ? resolve(event.data) : reject(new Error("图片导出失败，请重试保存"));
                worker.onerror = () => reject(new Error("图片处理暂不可用，请重试保存"));
                worker.postMessage({ blob, transform });
                if (signal.aborted) abort();
            });
        } finally { signal.removeEventListener("abort", abort); worker.terminate(); }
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
        return (await exportOriginal(blob, recipe.transform, controller.signal)).blob;
    } finally { unsubscribe(); }
}
