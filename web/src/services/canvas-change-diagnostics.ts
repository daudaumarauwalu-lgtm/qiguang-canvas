import type { CanvasChangeContext, CanvasChangeOutcome, CanvasDiagnostic } from "@/types/canvas-change-records";

export type CanvasDiagnosticInput = CanvasDiagnostic & {
    localProjectId?: string;
    projectId?: string;
    ownerId?: string;
    revision?: string;
    outcome?: CanvasChangeOutcome;
    observedAt?: string;
    context?: CanvasChangeContext;
};

/** Pure-local desktop edition does not upload telemetry/diagnostics to a remote server. */
export function reportCanvasDiagnostic(_input: CanvasDiagnosticInput): string | undefined {
    return undefined;
}

export function startCanvasChangeDiagnosticDelivery(): () => void {
    return () => undefined;
}

export function startCanvasSaveDiagnosticReporting(): () => void {
    return () => undefined;
}

function errorStatus(error: unknown) {
    return error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number"
        ? (error as { status: number }).status
        : undefined;
}

export function canvasDiagnosticErrorCode(error: unknown): string {
    if (!error || typeof error !== "object") return "UNKNOWN_ERROR";
    const value = error as { code?: unknown; name?: unknown };
    if (typeof value.code === "string" && value.code.trim()) return value.code.trim();
    const status = errorStatus(error);
    if (status !== undefined && Number.isInteger(status) && status >= 400 && status <= 599) return `HTTP_${status}`;
    const names: Record<string, string> = {
        AbortError: "ABORTED",
        TimeoutError: "TIMEOUT",
        QuotaExceededError: "LOCAL_STORAGE_QUOTA",
        TypeError: "TYPE_ERROR",
        RangeError: "RANGE_ERROR",
        ReferenceError: "REFERENCE_ERROR",
        SyntaxError: "SYNTAX_ERROR",
        SecurityError: "SECURITY_ERROR",
    };
    return typeof value.name === "string" ? names[value.name] || "UNKNOWN_ERROR" : "UNKNOWN_ERROR";
}

export function canvasDiagnosticErrorDetails(error: unknown): Partial<CanvasDiagnostic> {
    return { code: canvasDiagnosticErrorCode(error) };
}
