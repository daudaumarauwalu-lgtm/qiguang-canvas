import type { CanvasNodeData } from "@/types/canvas";

type Runtime = {
    onDiagnostic?: (entry: CanvasMediaDiagnostic) => void;
    signal: AbortSignal;
    canEdit: () => boolean;
    subscribeInvalidation: (listener: () => void) => () => void;
    readNodes: () => CanvasNodeData[];
    subscribeDocument: (listener: () => void) => () => void;
};

// A local media operation belongs to the original source and editing lifetime.
// Once invalidated, a later undo or recovered connection cannot revive it.
export type CanvasMediaCancelReason = "superseded" | "preview-closed" | "preview-unmounted" | "source-changed" | "document-changed" | "access-changed" | "page-exit" | "cancelled";
export type CanvasMediaDiagnostic = { operationId: string; durationMs: number; nodeId?: string; resultId?: string; kind?: string; at: number; stage: string; reason?: string };

export function createCanvasMediaOperations(runtime: Runtime) {
    let nextOperationId = 0;
    const diagnosticScope = Date.now().toString(36);
    const diagnostics: CanvasMediaDiagnostic[] = [];
    const record = (entry: CanvasMediaDiagnostic) => {
        diagnostics.push(entry);
        runtime.onDiagnostic?.(entry);
        // Last 100 lifecycle events only; no media URLs, prompts or document writes.
        if (diagnostics.length > 100) diagnostics.shift();
    };
    const replacements = new Map<string, (reason?: CanvasMediaCancelReason) => void>();
    const selections = new Map<string, string>();
    const listeners = new Map<string, Set<() => void>>();
    const publish = (id: string, value?: string) => {
        if (selections.get(id) === value) return;
        if (value) selections.set(id, value); else selections.delete(id);
        listeners.get(id)?.forEach(listener => listener());
    };
    return {
        diagnostics: () => diagnostics.slice(),
        selection: (nodeId: string) => selections.get(nodeId),
        subscribeSelection(nodeId: string, listener: () => void) {
            const set = listeners.get(nodeId) || new Set();
            set.add(listener); listeners.set(nodeId, set);
            return () => { set.delete(listener); if (!set.size) listeners.delete(nodeId); };
        },
        cancelSelection(nodeId: string, reason: CanvasMediaCancelReason = "cancelled") { if (selections.has(nodeId)) replacements.get(nodeId)?.(reason); },
        begin(source?: CanvasNodeData, parentSignal?: AbortSignal, selectionId?: string) {
            const controller = new AbortController();
            let disposed = false;
            const startedAt = Date.now();
            const operationId = `${diagnosticScope}-${++nextOperationId}`;
            const trace = (stage: string, reason?: string) => record({ operationId, nodeId: source?.id, resultId: selectionId, kind: source?.type, at: Date.now(), durationMs: Date.now() - startedAt, stage, reason });
            const cancel = (reason: CanvasMediaCancelReason = "cancelled") => {
                if (controller.signal.aborted || disposed) return;
                trace("cancelled", reason);
                controller.abort(new DOMException(reason, "AbortError"));
            };
            if (source) replacements.get(source.id)?.("superseded");
            if (source) replacements.set(source.id, cancel);
            if (source && selectionId) publish(source.id, selectionId);
            const sourceKey = source?.metadata?.storageKey;
            const sourceContent = source?.metadata?.content;
            const check = () => {
                const current = source && runtime.readNodes().find(node => node.id === source.id);
                const sameSource = !source || (current?.type === source.type && (sourceKey
                    ? current.metadata?.storageKey === sourceKey
                    : !current.metadata?.storageKey && current.metadata?.content === sourceContent));
                if (runtime.signal.aborted) cancel("page-exit");
                else if (!runtime.canEdit()) cancel("access-changed");
                else if (!sameSource) cancel("source-changed");
                else if (parentSignal?.aborted) cancel("document-changed");
            };
            const unsubscribeDocument = source ? runtime.subscribeDocument(check) : () => undefined;
            const accessCancelled = () => cancel("access-changed");
            const pageCancelled = () => cancel("page-exit");
            const parentCancelled = () => cancel("document-changed");
            const unsubscribeAccess = runtime.subscribeInvalidation(accessCancelled);
            runtime.signal.addEventListener("abort", pageCancelled, { once: true });
            parentSignal?.addEventListener("abort", parentCancelled, { once: true });
            const dispose = () => {
                if (disposed) return;
                disposed = true;
                unsubscribeDocument(); unsubscribeAccess();
                runtime.signal.removeEventListener("abort", pageCancelled);
                parentSignal?.removeEventListener("abort", parentCancelled);
                if (source && replacements.get(source.id) === cancel) { replacements.delete(source.id); publish(source.id); }
            };
            controller.signal.addEventListener("abort", dispose, { once: true });
            trace("started");
            check();
            const assertActive = () => {
                check(); controller.signal.throwIfAborted();
                if (disposed) throw new DOMException("操作已结束", "AbortError");
            };
            return {
                signal: controller.signal,
                trace,
                cancel,
                assertActive,
                dispose,
                commit(run: () => void) {
                    assertActive();
                    // Our own source replacement is the operation's end, not a stale-source event.
                    dispose();
                    run();
                    trace("committed");
                },
            };
        },
    };
}

export type CanvasMediaOperations = ReturnType<typeof createCanvasMediaOperations>;
