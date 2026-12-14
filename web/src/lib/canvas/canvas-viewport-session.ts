import type { ViewportTransform } from "@/types/canvas";

export type CanvasViewportReason = "gesture" | "zoom" | "minimap" | "reset" | "focus" | "connection_pan" | "agent" | "unknown";
export type CanvasViewportObservation = {
    stage: CanvasViewportReason | "open" | "editor_remount";
    viewportBefore: ViewportTransform;
    viewportAfter: ViewportTransform;
    observedAt: number;
    lastInputAgeMs?: number;
    interactionActive: boolean;
};

/** Route-owned, above the keyed editor; never shared across accounts/projects. */
export type CanvasViewportSession = {
    current?: ViewportTransform;
    lastInputAt?: number;
    recent: CanvasViewportObservation[];
};
export function createCanvasViewportSession(): CanvasViewportSession {
    return { recent: [] };
}

export function observeCanvasViewport(session: CanvasViewportSession, next: ViewportTransform, stage: CanvasViewportObservation["stage"], now = Date.now(), interactionActive = false) {
    const previous = session.current || next;
    const changed = previous.x !== next.x || previous.y !== next.y || previous.k !== next.k;
    if (!changed && stage !== "open" && stage !== "editor_remount") return;
    if (["gesture", "zoom", "minimap", "reset", "focus", "connection_pan"].includes(stage)) session.lastInputAt = now;
    const observation: CanvasViewportObservation = {
        stage, interactionActive, viewportBefore: { ...previous }, viewportAfter: { ...next }, observedAt: now,
        ...(session.lastInputAt !== undefined ? { lastInputAgeMs: Math.max(0, Math.min(604_800_000, now - session.lastInputAt)) } : {}),
    };
    const last = session.recent.at(-1);
    // Coalesce consecutive frames. This is diagnostic context, never editing history.
    if (last?.stage === stage && now - last.observedAt < 500 && stage !== "open" && stage !== "editor_remount") {
        observation.viewportBefore = last.viewportBefore;
        session.recent[session.recent.length - 1] = observation;
    } else {
        session.recent.push(observation);
        if (session.recent.length > 12) session.recent.shift();
    }
    session.current = { ...next };
}
