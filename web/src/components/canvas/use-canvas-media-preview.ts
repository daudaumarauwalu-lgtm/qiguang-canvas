import { useCallback, useEffect, useRef, useState } from "react";
import { acquireMediaNativeOriginalFrame, acquireMediaOriginalFrame, mediaPreviewFrameReady, mediaPreviewOriginalFallback, subscribeMediaPreview } from "@/services/media-preview-cache";
import { readCanvasTaskImageOriginal } from "@/services/api/canvas-media-preview";
import { acquireCanvasMediaPreview, canvasMediaPreviewCacheKey, type CanvasPreviewSource } from "@/services/canvas-media-preview";
import { canvasImageTaskContentPath, canvasTaskNativeDisplayPath } from "@/services/canvas-media-preview-source";

type PreviewState = { identity: string; mediaKey: string; url: string; kind?: "original" | "preview"; status: "idle" | "loading" | "ready" | "error" };
const ORIGINAL_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];

function pause(milliseconds: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, milliseconds);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
    });
}

export function useCanvasMediaPreview(source: CanvasPreviewSource, enabled: boolean, large = false, continuityKey?: string, originalEnabled = enabled, options: { previewOnly?: boolean } = {}) {
    const previewOnly = Boolean(options.previewOnly);
    const { storageKey, previewKey, fallback, kind, scope } = source;
    const cacheKey = canvasMediaPreviewCacheKey(source, large);
    const mediaKey = continuityKey || cacheKey;
    const identity = `${scope}\n${cacheKey}\n${fallback || ""}\n${enabled}\n${source.projectIds?.join("\n") || ""}`;
    const [attempt, setAttempt] = useState(0);
    const [originalAllowed, setOriginalAllowed] = useState("");
    const [state, setState] = useState<PreviewState>({ identity, mediaKey, url: "", status: "idle" });
    const identityRef = useRef(identity);
    const mediaKeyRef = useRef(cacheKey);
    const activeRef = useRef<{ controller: AbortController; kind: "original" | "preview"; native?: boolean; mediaKey: string; cacheKey: string } | null>(null);
    const failedNativeIdentity = useRef("");
    const previewReadRef = useRef<{ controller: AbortController; cacheKey: string } | null>(null);
    identityRef.current = identity;
    mediaKeyRef.current = mediaKey;
    const retry = useCallback(() => {
        // The visible native element can fail after predecode (for example a
        // signed URL expires). Retire that transport once and use owned bytes.
        if (activeRef.current?.native) {
            failedNativeIdentity.current = identityRef.current;
            activeRef.current.controller.abort();
            activeRef.current = null;
        }
        setAttempt(value => value + 1);
    }, []);
    useEffect(() => {
        if (mediaPreviewOriginalFallback(cacheKey)) setOriginalAllowed(cacheKey);
        return subscribeMediaPreview(cacheKey, reason => {
            if (reason === "original") setOriginalAllowed(cacheKey);
            else {
                // This request already receives the loaded frame through its
                // promise. Restarting it here can cancel and decode it twice.
                // Invalidations have no ready frame and must still retry.
                const pending = previewReadRef.current;
                if (pending?.cacheKey === cacheKey && !pending.controller.signal.aborted && mediaPreviewFrameReady(cacheKey)) return;
                setAttempt((value) => value + 1);
            }
        });
    }, [cacheKey]);
    useEffect(() => () => activeRef.current?.controller.abort(), []);
    useEffect(() => {
        const original = !previewOnly && enabled && originalEnabled && kind === "image" && originalAllowed === cacheKey ? canvasImageTaskContentPath(fallback) : undefined;
        if (!original) return;
        if (activeRef.current?.kind === "original" && activeRef.current.cacheKey === cacheKey) return;
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            for (let retryIndex = 0; retryIndex <= ORIGINAL_RETRY_DELAYS_MS.length; retryIndex += 1) {
                try {
                    const originalKey = canvasMediaPreviewCacheKey({ kind: "image", scope, fallback: original });
                    let handle;
                    // Panorama consumes pixels through WebGL and needs CORS-safe
                    // bytes. Plain image display can use the native resource.
                    if (retryIndex === 0 && !large && failedNativeIdentity.current !== identity) {
                        handle = await acquireMediaNativeOriginalFrame(originalKey, canvasTaskNativeDisplayPath(original)!, signal);
                        try { await handle?.decode(); }
                        catch { handle?.release(); handle = null; signal.throwIfAborted(); }
                    }
                    handle ||= await acquireMediaOriginalFrame(originalKey, readSignal => readCanvasTaskImageOriginal(original, readSignal), signal);
                    if (!handle) return;
                    try { await handle.decode(); }
                    catch (error) { handle.release(); throw error; }
                    if (identityRef.current !== identity || activeRef.current?.kind === "preview" && activeRef.current.cacheKey === cacheKey) { handle.release(); return; }
                    const previous = activeRef.current;
                    activeRef.current = { controller, kind: "original", native: handle.url === canvasTaskNativeDisplayPath(original), mediaKey, cacheKey };
                    if (previous && previous.controller !== controller) previous.controller.abort();
                    setState({ identity, mediaKey, url: handle.url, kind: "original", status: "ready" });
                    return;
                } catch {
                    if (signal.aborted) return;
                    if (retryIndex === ORIGINAL_RETRY_DELAYS_MS.length) {
                        if (identityRef.current === identity) setState(previous => ({ identity, mediaKey, url: previous.url, kind: previous.kind, status: "error" }));
                        return;
                    }
                }
                await pause(ORIGINAL_RETRY_DELAYS_MS[retryIndex], signal);
            }
        })().catch(() => undefined);
        return () => {
            if (activeRef.current?.controller !== controller || mediaKeyRef.current !== mediaKey) controller.abort();
        };
    }, [cacheKey, enabled, originalEnabled, fallback, identity, kind, originalAllowed, attempt, mediaKey, scope, previewOnly, large]);
    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        const available = Boolean(storageKey || fallback);
        const publish = (url: string, status: PreviewState["status"], displayKind?: "preview") => {
            if (signal.aborted || identityRef.current !== identity) return;
            if (displayKind) {
                const previous = activeRef.current;
                activeRef.current = { controller, kind: displayKind, mediaKey, cacheKey };
                if (previous && previous.controller !== controller) previous.controller.abort();
            }
            setState({ identity, mediaKey, url, kind: displayKind, status });
        };
        setState(previous => ({ identity, mediaKey, url: enabled && available && previous.mediaKey === mediaKey ? previous.url : "", kind: previous.mediaKey === mediaKey ? previous.kind : undefined, status: enabled && available ? "loading" : "idle" }));
        if (activeRef.current?.mediaKey !== mediaKey) { activeRef.current?.controller.abort(); activeRef.current = null; }
        if (!available || !enabled) {
            activeRef.current?.controller.abort();
            activeRef.current = null;
            return () => controller.abort();
        }
        previewReadRef.current = { controller, cacheKey };
        void acquireCanvasMediaPreview(source, signal, { enabled, large, restoreMissingImage: !previewOnly })
            .then(async (handle) => {
                if (handle) {
                    try { await handle.decode(); }
                    catch (error) { handle.release(); throw error; }
                }
                if (handle) publish(handle.url, "ready", "preview");
                else if (!mediaPreviewOriginalFallback(cacheKey) && !signal.aborted && identityRef.current === identity) setState(previous => {
                    if (previous.identity === identity && previous.status === "ready" && previous.kind === "original") return previous;
                    const retained = previous.mediaKey === mediaKey && previous.url;
                    return { identity, mediaKey, url: retained ? previous.url : "", kind: retained ? previous.kind : undefined, status: retained ? "error" : "idle" };
                });
            })
            .catch(() => {
                if (!signal.aborted && identityRef.current === identity) setState(previous => {
                    if (previous.identity === identity && previous.status === "ready" && previous.kind === "original") return previous;
                    return { identity, mediaKey, url: previous.url, kind: previous.kind, status: "error" };
                });
            })
            .finally(() => { if (previewReadRef.current?.controller === controller) previewReadRef.current = null; });
        return () => {
            if (previewReadRef.current?.controller === controller) previewReadRef.current = null;
            if (activeRef.current?.controller !== controller || activeRef.current.kind !== "preview" || mediaKeyRef.current !== mediaKey) controller.abort();
        };
    }, [identity, cacheKey, storageKey, previewKey, fallback, kind, scope, enabled, large, attempt, mediaKey, previewOnly]);
    const current = state.identity === identity ? state : state.mediaKey === mediaKey && enabled ? { url: state.url, kind: state.kind, status: "loading" as const } : { url: "", kind: undefined, status: "idle" as const };
    return { url: current.url, status: current.status, tierReady: current.status === "ready" && current.kind === "preview", retry };
}
