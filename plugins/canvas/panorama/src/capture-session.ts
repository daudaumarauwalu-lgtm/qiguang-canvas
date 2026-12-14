import type { CanvasPluginAddImageOptions, CanvasPluginAddedImage, CanvasPluginPageScope } from "@infinite-canvas/plugin-sdk";

export type PanoramaView = { longitude: number; latitude: number; fov: number };
export type PanoramaCaptureRatio = "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "2:1";
export type PanoramaCardinalDirection = "front" | "back" | "left" | "right";
export type PanoramaCaptureSettings = { baseView: PanoramaView; captureRatio: PanoramaCaptureRatio; verticalFraction: number };
export type PanoramaCaptureReceipt = { nodeId: string; storageKey?: string };
export type PanoramaCaptureProgress = {
    status: "idle" | "running" | "interrupted" | "failed" | "complete";
    completed: Partial<Record<PanoramaCardinalDirection, PanoramaCaptureReceipt>>;
    completedCount: number;
    remainingCount: number;
    running: boolean;
    error?: string;
};

type CaptureSession = {
    key: string;
    operationId: number;
    sourceIdentity: string;
    settings: PanoramaCaptureSettings;
    completed: Partial<Record<PanoramaCardinalDirection, PanoramaCaptureReceipt>>;
    status: PanoramaCaptureProgress["status"];
    error?: string;
    running: boolean;
    activeAttempt?: { id: number; direction: PanoramaCardinalDirection; controller: AbortController };
    listeners: Set<(progress: PanoramaCaptureProgress) => void>;
    removeScopeListener: () => void;
};

type RunPanoramaCardinalCaptureOptions = {
    pageScope: CanvasPluginPageScope;
    nodeId: string;
    sourceIdentity: string;
    settings: PanoramaCaptureSettings;
    capture: (direction: PanoramaCardinalDirection, settings: PanoramaCaptureSettings, signal: AbortSignal) => Promise<Blob>;
    addImageNode: (blob: Blob, options: CanvasPluginAddImageOptions) => Promise<CanvasPluginAddedImage>;
    title?: (direction: PanoramaCardinalDirection, ratio: PanoramaCaptureRatio) => string;
    onProgress?: (progress: PanoramaCaptureProgress) => void;
};

export const PANORAMA_CARDINAL_DIRECTIONS: PanoramaCardinalDirection[] = ["front", "back", "left", "right"];

const captureSessions = new Map<string, CaptureSession>();
let nextOperationId = 0;
let nextAttemptId = 0;

function sessionKey(pageScope: CanvasPluginPageScope, nodeId: string) {
    return JSON.stringify([pageScope.id, pageScope.projectId, pageScope.accountId, nodeId]);
}

function sessionProgress(session?: CaptureSession, status = session?.status || "idle"): PanoramaCaptureProgress {
    const completed = session ? { ...session.completed } : {};
    const completedCount = Object.keys(completed).length;
    return {
        status,
        completed,
        completedCount,
        remainingCount: PANORAMA_CARDINAL_DIRECTIONS.length - completedCount,
        running: Boolean(session?.running),
        ...(session?.error ? { error: session.error } : {}),
    };
}

function removeSession(session: CaptureSession) {
    if (captureSessions.get(session.key) !== session) return;
    captureSessions.delete(session.key);
    session.activeAttempt?.controller.abort();
    session.removeScopeListener();
    session.listeners.clear();
}

function notifySession(session: CaptureSession, listener?: (progress: PanoramaCaptureProgress) => void) {
    const progress = sessionProgress(session);
    session.listeners.forEach((current) => current(progress));
    listener?.(progress);
    return progress;
}

function matchingSession(pageScope: CanvasPluginPageScope, nodeId: string, sourceIdentity: string) {
    const session = captureSessions.get(sessionKey(pageScope, nodeId));
    if (session && session.sourceIdentity !== sourceIdentity) {
        removeSession(session);
        return undefined;
    }
    return session;
}

function createSession(options: RunPanoramaCardinalCaptureOptions) {
    const key = sessionKey(options.pageScope, options.nodeId);
    const session: CaptureSession = {
        key,
        operationId: ++nextOperationId,
        sourceIdentity: options.sourceIdentity,
        settings: { ...options.settings, baseView: { ...options.settings.baseView } },
        completed: {},
        status: "idle",
        running: false,
        listeners: new Set(),
        removeScopeListener: () => undefined,
    };
    const onScopeAbort = () => removeSession(session);
    options.pageScope.signal.addEventListener("abort", onScopeAbort, { once: true });
    session.removeScopeListener = () => options.pageScope.signal.removeEventListener("abort", onScopeAbort);
    captureSessions.set(key, session);
    return session;
}

export function getPanoramaCardinalProgress(pageScope: CanvasPluginPageScope, nodeId: string, sourceIdentity: string) {
    return sessionProgress(matchingSession(pageScope, nodeId, sourceIdentity));
}

export function subscribePanoramaCardinalProgress(
    pageScope: CanvasPluginPageScope,
    nodeId: string,
    sourceIdentity: string,
    listener: (progress: PanoramaCaptureProgress) => void,
) {
    const session = matchingSession(pageScope, nodeId, sourceIdentity);
    if (!session) return () => undefined;
    session.listeners.add(listener);
    listener(sessionProgress(session));
    return () => session.listeners.delete(listener);
}

export function interruptPanoramaCardinalCapture(pageScope: CanvasPluginPageScope, nodeId: string, sourceIdentity: string) {
    const session = matchingSession(pageScope, nodeId, sourceIdentity);
    if (!session) return sessionProgress();
    session.status = "interrupted";
    session.error = undefined;
    session.activeAttempt?.controller.abort();
    return notifySession(session);
}

export async function runPanoramaCardinalCapture(options: RunPanoramaCardinalCaptureOptions): Promise<PanoramaCaptureProgress> {
    if (options.pageScope.signal.aborted) return sessionProgress(undefined, "interrupted");
    const session = matchingSession(options.pageScope, options.nodeId, options.sourceIdentity) || createSession(options);
    if (session.running) return sessionProgress(session);

    session.running = true;
    session.status = "running";
    session.error = undefined;
    notifySession(session, options.onProgress);
    try {
        for (const direction of PANORAMA_CARDINAL_DIRECTIONS) {
            if (session.completed[direction]) continue;
            if (options.pageScope.signal.aborted) throw abortError();
            const controller = new AbortController();
            const attempt = { id: ++nextAttemptId, direction, controller };
            session.activeAttempt = attempt;
            const blob = await options.capture(direction, session.settings, controller.signal);
            if (controller.signal.aborted || options.pageScope.signal.aborted) throw abortError();
            const receipt = await options.addImageNode(blob, {
                title: options.title?.(direction, session.settings.captureRatio),
                signal: controller.signal,
            });

            const current = captureSessions.get(session.key);
            if (current === session && current.operationId === session.operationId && current.activeAttempt?.id === attempt.id && current.activeAttempt.direction === direction) {
                current.completed[direction] = { nodeId: receipt.id, ...(receipt.storageKey ? { storageKey: receipt.storageKey } : {}) };
                notifySession(current, options.onProgress);
            }
            if (controller.signal.aborted || options.pageScope.signal.aborted) throw abortError();
        }
        session.status = "complete";
    } catch (error) {
        session.status = isAbortError(error) ? "interrupted" : "failed";
        session.error = session.status === "failed" ? (error instanceof Error ? error.message : "截图失败，请重试") : undefined;
    } finally {
        if (captureSessions.get(session.key) === session) {
            session.activeAttempt = undefined;
            session.running = false;
        }
    }

    const stillCurrent = captureSessions.get(session.key) === session;
    const progress = stillCurrent ? notifySession(session, options.onProgress) : sessionProgress(session);
    if (stillCurrent && progress.status === "complete") removeSession(session);
    return progress;
}

function abortError() {
    return new DOMException("操作已取消", "AbortError");
}

function isAbortError(error: unknown) {
    return error instanceof DOMException && error.name === "AbortError";
}
