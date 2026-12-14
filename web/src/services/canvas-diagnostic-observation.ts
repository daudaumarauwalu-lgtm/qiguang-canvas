import { canvasDiagnosticErrorCode, reportCanvasDiagnostic, type CanvasDiagnosticInput } from "@/services/canvas-change-diagnostics";

let observationSequence = 0;

/** The canvas page owns all listeners. Only discrete failures/network transitions leave it. */
export function startCanvasDiagnosticObservation(options: {
    localProjectId: string;
    ownerId: string;
    root: HTMLElement | null;
    report?: (input: CanvasDiagnosticInput) => unknown;
}) {
    const report = options.report || reportCanvasDiagnostic;
    // Opaque page-local aliases distinguish causes without uploading URL, message or stack.
    const aliases = new Map<string, string>();
    const observationId = ++observationSequence;
    let sequence = 0;
    const alias = (kind: string, value: string) => {
        const key = `${kind}:${value}`;
        const existing = aliases.get(key);
        if (existing) return existing;
        const id = `${kind}-${observationId}-${++sequence}`;
        if (aliases.size >= 100) aliases.delete(aliases.keys().next().value!);
        aliases.set(key, id);
        return id;
    };
    const errors = new WeakMap<object, string>();
    const errorId = (error: unknown) => {
        if (!error || typeof error !== "object") return `error-${observationId}-${++sequence}`;
        let id = errors.get(error);
        if (!id) { id = `error-${observationId}-${++sequence}`; errors.set(error, id); }
        return id;
    };
    const emit = (input: Omit<CanvasDiagnosticInput, "localProjectId" | "ownerId">) => report({ ...input, localProjectId: options.localProjectId, ownerId: options.ownerId });
    const mediaError = (event: Event) => {
        const element = event.target;
        if (!(element instanceof Element)) return;
        const stage = element.tagName.toLowerCase();
        if (!["img", "video", "audio"].includes(stage)) return;
        const mediaCode = stage !== "img" ? (element as HTMLMediaElement).error?.code : undefined;
        const code = mediaCode === 1 ? "MEDIA_ABORTED" : mediaCode === 2 ? "MEDIA_NETWORK_ERROR" : mediaCode === 3 ? "MEDIA_DECODE_ERROR" : mediaCode === 4 ? "MEDIA_UNSUPPORTED" : "MEDIA_DISPLAY_FAILED";
        const source = (element as HTMLMediaElement).currentSrc || element.getAttribute?.("src") || "";
        emit({ category: "display", event: "media_error", stage, code,
            mediaSourceId: source ? alias("media", source) : undefined,
            mediaId: element.getAttribute?.("data-media-id") || undefined,
            taskId: element.getAttribute?.("data-task-id") || undefined,
            nodeId: element.closest("[data-node-id]")?.getAttribute("data-node-id") || undefined, outcome: "failed" });
    };
    const runtimeError = (event: ErrorEvent) => {
        // Resource errors are handled by the canvas root; filename/message/stack can contain secrets.
        if (event.target !== window) return;
        emit({ category: "runtime", event: "unhandled_error", stage: "window", code: canvasDiagnosticErrorCode(event.error),
            errorId: errorId(event.error), locationId: event.filename ? alias("location", event.filename) : undefined,
            line: event.lineno, column: event.colno, outcome: "failed" });
    };
    const rejection = (event: PromiseRejectionEvent) => emit({ category: "runtime", event: "unhandled_rejection", stage: "promise", code: canvasDiagnosticErrorCode(event.reason), errorId: errorId(event.reason), outcome: "failed" });
    const online = () => emit({ category: "runtime", event: "network_online" });
    const offline = () => emit({ category: "runtime", event: "network_offline" });
    options.root?.addEventListener("error", mediaError, true);
    window.addEventListener("error", runtimeError);
    window.addEventListener("unhandledrejection", rejection);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
        aliases.clear();
        options.root?.removeEventListener("error", mediaError, true);
        window.removeEventListener("error", runtimeError);
        window.removeEventListener("unhandledrejection", rejection);
        window.removeEventListener("online", online);
        window.removeEventListener("offline", offline);
    };
}
