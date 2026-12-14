import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";
import { boundedRequestSignal } from "./bounded-request-signal";
import { calibrateCanvasEditClock, canvasEditRequestStarted } from "../canvas-edit-clock";
import { sanitizeCanvasEditorTiming, type CanvasEditorTiming } from "@/types/canvas-change-records";

export type CanvasEditorAction = "open" | "renew" | "takeover" | "release";
export type CanvasEditorDecision = { state: "owned" | "held" | "waiting" | "yielding" | "released" | "lost"; ownerId?: string; validForMs: number; editorTiming?: CanvasEditorTiming };

/** Resource Timing's pre-send interval includes connection setup and browser
 * scheduling. It alone cannot prove socket starvation. Zero/absent timestamps
 * on cancelled requests are unknown, never evidence of zero network time. */
export function readEditorResourceTiming(entry?: PerformanceResourceTiming): CanvasEditorTiming {
    const result: CanvasEditorTiming = { resourceFound: Boolean(entry) };
    if (!entry) return result;
    if (["http/1.1", "h2", "h3"].includes(entry.nextHopProtocol)) result.protocol = entry.nextHopProtocol as CanvasEditorTiming["protocol"];
    const span = (key: keyof CanvasEditorTiming, from: number, to: number) => {
        if (from > 0 && to >= from) Object.assign(result, { [key]: to - from });
    };
    span("preSendMs", entry.fetchStart, entry.requestStart);
    span("dnsMs", entry.domainLookupStart, entry.domainLookupEnd);
    span("connectMs", entry.connectStart, entry.connectEnd);
    span("tlsMs", entry.secureConnectionStart, entry.connectEnd);
    span("ttfbMs", entry.requestStart, entry.responseStart);
    span("downloadMs", entry.responseStart, entry.responseEnd);
    return result;
}

export async function requestCanvasEditorSession(projectId: string, input: { action: CanvasEditorAction; id: string; expectedOwnerId?: string }): Promise<CanvasEditorDecision> {
    const started = canvasEditRequestStarted();
    const signal = boundedRequestSignal(undefined, 10_000);
    const requestId = crypto.randomUUID();
    // A distinct name also correlates cancelled requests with ordinary ingress
    // access logs. No project content or authentication is added to the query.
    const url = `/api/v1/canvas-projects/${encodeURIComponent(projectId)}/editor?requestId=${requestId}`;
    const timing: CanvasEditorTiming = { requestId, ...(typeof document !== "undefined" ? { visibility: document.visibilityState === "hidden" ? "hidden" : "visible" } : {}) };
    let entry: PerformanceResourceTiming | undefined;
    const matches = (item: PerformanceEntry) => item.name.endsWith(url) && item.entryType === "resource";
    let observer: PerformanceObserver | undefined;
    // Observe only while this request lives, independent of the global resource
    // buffer filling on media-heavy pages; never subscribe to pointer events.
    try {
        if (typeof PerformanceObserver !== "undefined") {
            observer = new PerformanceObserver(list => { entry = list.getEntries().find(matches) as PerformanceResourceTiming | undefined || entry; });
            observer.observe({ type: "resource" });
        }
    } catch { observer = undefined; }
    const finishTiming = () => {
        try {
            entry = observer?.takeRecords().find(matches) as PerformanceResourceTiming | undefined || entry;
            if (!entry && typeof performance !== "undefined" && typeof location !== "undefined") entry = performance.getEntriesByName(new URL(url, location.href).href, "resource")[0] as PerformanceResourceTiming | undefined;
        } catch { /* Missing timing support must not change the request result. */ }
        const fetchMs = canvasEditRequestStarted() - started;
        return sanitizeCanvasEditorTiming({ ...timing, ...readEditorResourceTiming(entry), fetchMs, ...(timing.headersMs === undefined ? {} : { bodyMs: fetchMs - timing.headersMs }) });
    };
    try {
        const response = await fetch(url, {
            method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...input, protocol: 2 }), signal,
        }).catch(error => {
            // No status means response headers never reached this page. Keep this
            // distinct from an interrupted HTTP 200 body in the existing diagnostics.
            throw Object.assign(new Error("暂时无法取得编辑权限回应"), { name: signal.aborted ? signal.reason?.name : error?.name, readStage: "headers" });
        });
        timing.headersMs = canvasEditRequestStarted() - started;
        // Only our allow-listed numeric metrics cross into diagnostics.
        const fields = { total: "serverMs", auth: "authMs", body: "bodyReadMs", admission: "admissionMs", row: "rowMs", initialize: "initializeMs", write: "writeMs", transaction: "transactionMs" } as const;
        for (const match of (response.headers.get("Server-Timing") || "").matchAll(/(?:^|,)\s*editor_(\w+);dur=([\d.]+)/g)) {
            const field = fields[match[1] as keyof typeof fields];
            if (field) timing[field] = Number(match[2]);
        }
        const result = await readPlatformJson<CanvasEditorDecision>(response, signal);
        timing.bodyMs = canvasEditRequestStarted() - started - timing.headersMs;
        if (response.status !== 200 || !result
            || !["owned", "held", "waiting", "yielding", "released", "lost"].includes(result.state)
            || !Number.isFinite(result.validForMs) || result.validForMs < 0 || result.validForMs > 30_000
            || (["owned", "yielding"].includes(result.state) && result.ownerId !== input.id)
            || (["held", "waiting"].includes(result.state) && (typeof result.ownerId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(result.ownerId)))) {
            throw platformResponseInvalid(response.status);
        }
        calibrateCanvasEditClock(response, started);
        return { ...result, editorTiming: finishTiming() };
    } catch (error) {
        // Keep the original permission/status/error classification intact.
        if (error && typeof error === "object") Object.assign(error, { editorTiming: finishTiming() });
        throw error;
    } finally { observer?.disconnect(); }
}
