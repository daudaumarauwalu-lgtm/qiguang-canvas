import { memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, type ComponentPropsWithRef } from "react";
import { acquireMediaDisplayUrl } from "@/services/file-storage";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { createCanvasVideoPlaybackState, reduceCanvasVideoPlayback } from "./canvas-video-playback-state";
import { CanvasVideoPoster } from "./canvas-video-poster";
import { canvasMediaPreviewPath, canvasTaskNativeDisplayPath, canvasTaskVideoContentPath, resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import { canvasMediaPreviewCacheKey } from "@/services/canvas-media-preview";
import { mediaPreviewFrameReady } from "@/services/media-preview-cache";
import { Play, RefreshCw, Volume2, VolumeX } from "lucide-react";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasTouchMode } from "./use-canvas-touch-mode";
import { CanvasViewportScaleContext } from "./canvas-viewport-context";
import { CanvasVideoControls } from "./canvas-video-controls";

import { pauseOtherCanvasMedia } from "./canvas-preview-policy";
import { withLocalProxy } from "@/stores/use-config-store";
import { retryBackgroundMediaDownload, useBackgroundMediaDownloadState } from "@/services/background-media-download";

type Props = { hovered?: boolean; selected?: boolean; suspended?: boolean; tier?: 320 | 1600; storageKey?: string; previewKey?: string; resultIdentity?: string; src?: string; poster?: string; scope?: string; enabled: boolean; stopped?: boolean; onReady?: (ready: boolean) => void; nodeId?: string; onMetadata?: (width: number, height: number) => void; onExpand?: () => void };

function detachPlayer(video: HTMLVideoElement | null) {
    if (!video) return;
    video.controls = false;
    video.pause();
    // Assigning an empty source before load tells Chromium to cancel an active
    // range request even after React has removed this element.
    video.src = "";
    video.removeAttribute("src");
    video.load();
}

// The DOM player owns its decoder. Parent refs can already
// be null when a conditional player disappears, or move from pending to displayed
// while the SAME player stays mounted; neither is a reliable teardown boundary.
function CanvasVideoElement({ ref, ...props }: ComponentPropsWithRef<"video">) {
    const element = useRef<HTMLVideoElement | null>(null);
    const attach = useCallback((video: HTMLVideoElement | null) => {
        element.current = video;
        if (!video) return;
        return () => {
            element.current = null;
            // React clears refs before removing DOM; StrictMode also replays
            // refs on a still-mounted player. Release only after real removal.
            queueMicrotask(() => { if (!video.isConnected) detachPlayer(video); });
        };
    }, []);
    useImperativeHandle(ref, () => element.current!, []);
    return <video {...props} ref={attach} />;
}

// Some mobile browsers place native playback hit regions using layout sizes,
// even though the canvas camera scales the visible video. Give the player its
// screen-sized layout, cancelling only the camera scale on this same element.
// Its node, clipping, stacking, events and decoder ownership stay in place.
function CanvasControlledVideoElement({ ref, touch, onExpand, ...props }: ComponentPropsWithRef<"video"> & { touch: boolean; onExpand?: () => void }) {
    const k = useContext(CanvasViewportScaleContext);
    const videoRef = useRef<HTMLVideoElement>(null);
    const frameRef = useRef<HTMLDivElement>(null);
    useImperativeHandle(ref, () => videoRef.current!, []);
    return <div ref={frameRef} data-touch-video-frame={touch || undefined} className="absolute inset-0 z-0 overflow-hidden rounded-[inherit] bg-black [&:fullscreen>video]:!w-full [&:fullscreen>video]:!h-full [&:fullscreen>video]:!transform-none" style={{ visibility: props.style?.visibility }}>
        <CanvasVideoElement
            {...props}
            ref={videoRef}
            controls={false}
            className={`${props.className || ""} pointer-events-none`}
            style={{
                ...props.style,
                ...(touch ? { width: `${100 * k}%`, height: `${100 * k}%`, transform: `scale(${1 / k})`, transformOrigin: "top left" } : {}),
            }}
        />
        <CanvasVideoControls videoRef={videoRef} frameRef={frameRef} touch={touch} onExpand={onExpand} />
    </div>;
}

export const CanvasHoverVideo = memo(function CanvasHoverVideo({ storageKey, previewKey, resultIdentity, src, poster, scope = "local", enabled, stopped = false, onReady, nodeId, onMetadata, hovered = false, selected = false, suspended = false, tier, onExpand }: Props) {
    const rawSourceIdentity = resultIdentity || `${storageKey || ""}\n${src || ""}`;
    const stableSourceRef = useRef({ nodeId, storageKey, src, resolvedIdentity: rawSourceIdentity });
    if (resultIdentity) {
        stableSourceRef.current = { nodeId, storageKey, src, resolvedIdentity: resultIdentity };
    } else if (
        nodeId
        && stableSourceRef.current.nodeId === nodeId
        && !stableSourceRef.current.storageKey
        && Boolean(stableSourceRef.current.src)
        && Boolean(storageKey)
        && !src
    ) {
        stableSourceRef.current = { nodeId, storageKey, src, resolvedIdentity: stableSourceRef.current.resolvedIdentity };
    } else if (
        stableSourceRef.current.nodeId !== nodeId
        || stableSourceRef.current.storageKey !== storageKey
        || stableSourceRef.current.src !== src
    ) {
        stableSourceRef.current = { nodeId, storageKey, src, resolvedIdentity: rawSourceIdentity };
    }
    const identity = `${scope}\n${stableSourceRef.current.resolvedIdentity}`;
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const touchMode = useCanvasTouchMode();
    const [readyIdentity, setReadyIdentity] = useState("");
    const coverReady = readyIdentity === identity;
    const onCoverReady = useCallback((ready: boolean) => setReadyIdentity(ready ? identity : ""), [identity]);
    const [automatic, setAutomatic] = useState(false);
    const automaticRef = useRef(false);
    const manualRequest = useRef(false);
    const blockedUntilLeave = useRef(false);
    const [failedPreviewUrl, setFailedPreviewUrl] = useState("");
    const [failedNativeUrl, setFailedNativeUrl] = useState("");
    const taskOriginal = canvasTaskVideoContentPath(src);
    const nativeUrl = canvasTaskNativeDisplayPath(taskOriginal);
    const originalBase = taskOriginal || (resultIdentity && canvasMediaPreviewPath(src, "video-preview") ? src : undefined);
    const originalUrl = nativeUrl && failedNativeUrl !== nativeUrl ? nativeUrl : originalBase;
    const savedPreviewReady = originalUrl && poster && mediaPreviewFrameReady(canvasMediaPreviewCacheKey({ storageKey, previewKey, fallback: src, kind: "video", scope, tier }));
    const previewUrl = canvasMediaPreviewPath(originalBase || src, "video-preview") || "";
    const remoteStreamUrl = !storageKey && src
        ? /^https?:\/\//i.test(src)
            ? withLocalProxy(src)
            : /^(blob:|data:|qiguang:)/i.test(src)
                ? src
                : ""
        : "";
    // A just-completed result can be playable before its preview or local archive
    // finishes downloading. Stream the proxied URL immediately and hand off when ready.
    const hoverUrl = (originalUrl && previewUrl === failedPreviewUrl ? originalUrl : previewUrl) || remoteStreamUrl;
    const explicitUrl = (originalUrl
        ? savedPreviewReady && previewUrl !== failedPreviewUrl ? previewUrl || originalUrl : originalUrl
        : storageKey ? "" : canvasMediaPreviewPath(src, "video-preview") || "") || remoteStreamUrl;
    const directUrl = automatic ? hoverUrl : explicitUrl;
    const bgDownload = useBackgroundMediaDownloadState(src, "video", Boolean(storageKey));
    const [playback, dispatch] = useReducer(reduceCanvasVideoPlayback, { identity, directUrl }, createCanvasVideoPlaybackState);
    const defaultMuted = useCanvasPreferencesStore(state => state.videoDefaultMuted);
    const volume = useCanvasPreferencesStore(state => state.mediaVolume);
    const playbackVolume = useRef(volume);
    useLayoutEffect(() => { playbackVolume.current = volume; }, [volume]);
    const [muted, setMuted] = useState(defaultMuted);
    const mutedRef = useRef(muted);
    mutedRef.current = muted;
    const [playRequested, setPlayRequested] = useState(false);
    const playRequestedRef = useRef(false);
    useEffect(() => setMuted(defaultMuted), [defaultMuted, identity]);
    const containerRef = useRef<HTMLDivElement>(null);
    const displayedRef = useRef<HTMLVideoElement>(null);
    const pendingRef = useRef<HTMLVideoElement>(null);
    const [playBlocked, setPlayBlocked] = useState(false);
    // A play promise belongs to this exact player and attempt, not the document.
    const playAttemptRef = useRef<{ player: HTMLVideoElement } | null>(null);
    const releaseByUrl = useRef(new Map<string, () => void>());
    // A saved URL for the same result is a transport handoff, not a new video.
    // Keep the active stream while playing; adopt the new source on pause/end.
    const latestSource = useRef({ identity, directUrl });
    latestSource.current = { identity, directUrl };
    const savedLocalUrlRef = useRef<{ identity: string; url: string } | null>(null);
    const handoffPosition = useRef<{ time: number; volume: number; rate: number; loop: boolean } | null>(null);
    const handoffPaused = useRef(false);
    useLayoutEffect(() => {
        handoffPosition.current = null;
        savedLocalUrlRef.current = null;
        setFailedPreviewUrl("");
        setFailedNativeUrl("");
        handoffPaused.current = false;
        manualRequest.current = false;
        playAttemptRef.current = null;
        setPlayBlocked(false);
        playRequestedRef.current = false;
        setPlayRequested(false);
        dispatch({ type: "source", identity, directUrl });
    }, [identity]);
    const adoptSavedSource = (player = displayedRef.current, overrideUrl?: string) => {
        if (latestSource.current.identity !== identity) return;
        const targetUrl = overrideUrl || (savedLocalUrlRef.current?.identity === identity ? savedLocalUrlRef.current.url : "") || directUrl;
        if (automaticRef.current && !savedLocalUrlRef.current && !targetUrl.includes("variant=video-preview")) return;
        if (!player || playback.displayed?.identity !== identity || !targetUrl || playback.displayed.url === targetUrl) return;
        if (playback.pending?.url === targetUrl || player.src === new URL(targetUrl, window.location.href).href) return;
        handoffPosition.current = { time: player.currentTime, volume: player.volume, rate: player.playbackRate, loop: player.loop };
        playbackVolume.current = player.volume;
        handoffPaused.current = player.paused;
        dispatch({ type: "resolved", identity, url: targetUrl, attempt: playback.attempt });
    };
    useEffect(() => {
        if (playRequested && displayedRef.current?.paused && !handoffPaused.current) adoptSavedSource();
    }, [directUrl, identity, playRequested]);
    useEffect(() => {
        if (!enabled || !playRequested || !storageKey || originalUrl) return;
        let current = true;
        const controller = new AbortController();
        const attempt = playback.attempt;
        void (async () => {
            const content = await resolveCanvasPreviewContent({ scope, storageKey, fallback: src, kind: "video" }, controller.signal);
            const preview = canvasMediaPreviewPath(content, "video-preview");
            if (preview) return { url: preview, release: () => undefined };
            const cleanFallback = src && !src.startsWith("/api/") ? src : "";
            return acquireMediaDisplayUrl(storageKey, cleanFallback);
        })().then((handle) => {
            if (!current) return handle.release();
            if (!handle.url) { handle.release(); throw new Error("视频暂时无法读取"); }
            releaseByUrl.current.get(handle.url)?.();
            releaseByUrl.current.set(handle.url, handle.release);
            savedLocalUrlRef.current = { identity, url: handle.url };
            const activePlayer = displayedRef.current;
            if (activePlayer && playback.displayed?.identity === identity) {
                // Keep active playback completely uninterrupted; adopt the local file on pause or loop/end.
                if (!activePlayer.paused && !activePlayer.ended) {
                    return;
                }
                adoptSavedSource(activePlayer, handle.url);
                return;
            }
            dispatch({ type: "resolved", identity, url: handle.url, attempt });
        }).catch(() => {
            if (current && playback.displayed?.identity !== identity) {
                dispatch({ type: "failed", identity, url: "" });
            }
        });
        return () => { current = false; controller.abort(); };
    }, [enabled, identity, playback.attempt, playback.displayed?.identity, playRequested, storageKey, src, scope, originalUrl]);
    useEffect(() => {
        if (enabled && playRequested && !storageKey && !directUrl) dispatch({ type: "failed", identity, url: "" });
    }, [enabled, playRequested, storageKey, directUrl, identity]);
    useEffect(() => {
        const retained = new Set([playback.displayed?.url, playback.pending?.url].filter(Boolean));
        for (const [url, release] of releaseByUrl.current) {
            if (retained.has(url)) continue;
            release();
            releaseByUrl.current.delete(url);
        }
    }, [playback.displayed, playback.pending]);
    useLayoutEffect(() => {
        for (const video of [displayedRef.current, pendingRef.current]) {
            if (video) { video.volume = playbackVolume.current; video.muted = muted; }
        }
    }, [playback.displayed, playback.pending, volume, muted]);
    const startPlayer = (player: HTMLVideoElement | null, force = false) => {
        if (!player || !enabled || suspended || stopped || document.hidden || !playRequestedRef.current || handoffPaused.current) return;
        if (!force && playAttemptRef.current?.player === player) return;
        const request = { player };
        playAttemptRef.current = request;
        setPlayBlocked(false);
        void player.play().catch((error: unknown) => {
            if (playAttemptRef.current !== request || latestSource.current.identity !== identity || !player.isConnected
                || (player !== pendingRef.current && player !== displayedRef.current)
                || !playRequestedRef.current || handoffPaused.current || !player.paused) return;
            // pause(), source replacement and unmount normally cancel play().
            if (error instanceof DOMException && error.name === "AbortError") return;
            if (error instanceof DOMException && error.name === "NotAllowedError") {
                // Expose the controls on this player even before a first frame
                // arrives, so the next user tap can start this same player.
                setPlayBlocked(true);
            } else {
                dispatch({ type: "failed", identity, url: player.getAttribute("src") || "" });
            }
        });
    };
    useLayoutEffect(() => {
        const current = playback.pending || playback.displayed;
        if (!playRequested || current?.identity !== identity) return;
        // Touch playback starts only after an explicit tap, without waiting for
        // loadeddata. Desktop keeps the original first-frame hover behavior.
        if (playback.pending && !touchMode) return;
        startPlayer(playback.pending ? pendingRef.current : displayedRef.current);
    }, [identity, playback.displayed, playback.pending, playRequested, touchMode]);
    useEffect(() => {
        const pauseWhenHidden = () => {
            if (!document.hidden) return;
            displayedRef.current?.pause();
            pendingRef.current?.pause();
            playRequestedRef.current = false;
            playAttemptRef.current = null;
            setPlayBlocked(false);
            setPlayRequested(false);
            dispatch({ type: "stop" });
        };
        document.addEventListener("visibilitychange", pauseWhenHidden);
        return () => document.removeEventListener("visibilitychange", pauseWhenHidden);
    }, []);
    useEffect(() => {
        if (!enabled) { displayedRef.current?.pause(); pendingRef.current?.pause(); }
    }, [enabled]);
    useLayoutEffect(() => () => {
        playAttemptRef.current = null;
        for (const release of releaseByUrl.current.values()) release();
        releaseByUrl.current.clear();
    }, []);
    // Playback intent is local, never a canvas/document update. Keep a selected
    // paused frame; release unselected players and cancelled hover requests.
    const stopHover = (reset: boolean) => {
        if (!playRequestedRef.current && !displayedRef.current && !pendingRef.current) return;
        handoffPaused.current = true;
        playRequestedRef.current = false;
        playAttemptRef.current = null;
        setPlayBlocked(false);
        displayedRef.current?.pause(); pendingRef.current?.pause();
        if (reset) { setPlayRequested(false); dispatch({ type: "stop" }); }
    };
    useEffect(() => {
        if (!hovered) { blockedUntilLeave.current = false; manualRequest.current = false; }
        if (!enabled || suspended || stopped) { blockedUntilLeave.current = hovered; stopHover(!selected); return; }
        if (!hovered) { if (!touchMode) stopHover(!selected); return; }
        if (touchMode) return;
        if (blockedUntilLeave.current) return;
        const timer = window.setTimeout(() => {
            if (document.hidden || manualRequest.current) return;
            automaticRef.current = true; setAutomatic(true);
            handoffPaused.current = false; playRequestedRef.current = true;
            const player = displayedRef.current;
            if (player && playback.displayed?.identity === identity) {
                if (player.ended) player.currentTime = 0;
                player.muted = mutedRef.current;
                startPlayer(player, true);
            } else {
                setPlayRequested(true);
                dispatch({ type: "retry", directUrl: hoverUrl });
            }
        }, 150);
        return () => window.clearTimeout(timer);
    }, [hovered, selected, suspended, enabled, stopped, identity, touchMode]);
    useEffect(() => {
        if (!playRequested) return;
        const interrupt = () => { if (blockedUntilLeave.current && handoffPaused.current) return; blockedUntilLeave.current = true; stopHover(!selected); };
        // Canvas zoom (including trackpad pinch) keeps the same player alive.
        // Ordinary scrolling retains the existing hover interruption policy.
        const wheel = (event: WheelEvent) => { if (!event.ctrlKey && !event.metaKey) interrupt(); };
        const drag = (event: PointerEvent) => {
            // Native media controls share the video target (including seeking).
            // They are not canvas drags, even when their pointerdown is hidden.
            if (event.target instanceof Element && event.target.closest("video, audio, [data-canvas-media-control]")) return;
            if (event.buttons) interrupt();
        };
        document.addEventListener("wheel", wheel, { passive: true, capture: true });
        document.addEventListener("pointermove", drag, { passive: true, capture: true });
        return () => { document.removeEventListener("wheel", wheel, true); document.removeEventListener("pointermove", drag, true); };
    }, [selected, playRequested]);
    const requestPlayback = () => {
        if (!enabled || suspended || stopped || document.hidden) return;
        manualRequest.current = true;
        handoffPaused.current = false;
        playRequestedRef.current = true;
        automaticRef.current = false; setAutomatic(false);
        handoffPosition.current = null;
        playAttemptRef.current = null;
        setPlayBlocked(false);
        setPlayRequested(true);
        dispatch({ type: "retry", directUrl: explicitUrl });
    };
    const video = (candidate: NonNullable<typeof playback.pending>, pending: boolean) => <CanvasControlledVideoElement
        key={`${candidate.identity}\n${candidate.url}`}
        ref={pending ? pendingRef : displayedRef}
        src={candidate.url}
        poster={poster}
        touch={touchMode}
        onExpand={onExpand}
        controls={false}
        controlsList={touchMode ? "nodownload noremoteplayback" : undefined}
        disableRemotePlayback={touchMode || undefined}
        disablePictureInPicture={touchMode || undefined}
        muted={muted}
        playsInline
        preload={touchMode ? "auto" : "metadata"}
        style={{ width: "100%", height: "100%", maxWidth: "none", ...(pending && playback.displayed ? { visibility: "hidden" } : {}) }}
        className="absolute inset-0 size-full rounded-[inherit] bg-black object-contain"
        data-canvas-video={nodeId}
        data-canvas-no-zoom
        onPointerDown={() => { manualRequest.current = true; }}
        onLoadedData={pending ? (event) => {
            const player = event.currentTarget;
            if (player.seeking) return;
            if (!touchMode) startPlayer(player);
            handoffPosition.current = null;
            dispatch({ type: "ready", identity: candidate.identity, url: candidate.url });
        } : undefined}
        onSeeked={pending ? (event) => {
            const player = event.currentTarget;
            if (player.readyState < 2) return;
            if (!touchMode) startPlayer(player);
            handoffPosition.current = null;
            dispatch({ type: "ready", identity: candidate.identity, url: candidate.url });
        } : undefined}
        onLoadedMetadata={(event) => {
            if (pending && handoffPosition.current) {
                const player = event.currentTarget;
                const position = handoffPosition.current;
                player.currentTime = Math.min(position.time, Number.isFinite(player.duration) ? player.duration : position.time);
                player.volume = position.volume;
                player.playbackRate = position.rate;
                player.loop = position.loop;
            }
            // Proxy dimensions are display-only and must not overwrite original metadata.
            if (candidate.identity === identity && !candidate.url.includes("variant=video-preview")) onMetadata?.(event.currentTarget.videoWidth, event.currentTarget.videoHeight);
        }}
        onPlay={(event) => {
            // A queued play event may arrive after a hover/visibility stop.
            if (event.currentTarget.paused) return;
            if (candidate.identity !== identity || !enabled || suspended || stopped || document.hidden) { event.currentTarget.pause(); return; }
            // A prior pause only blocks automatic play calls, never an explicit
            // resume from the shared controls.
            manualRequest.current = true;
            playRequestedRef.current = true;
            pauseOtherCanvasMedia(event.currentTarget); handoffPaused.current = false;
        }}
        onPlaying={() => setPlayBlocked(false)}
        onPause={!pending ? event => { handoffPaused.current = true; adoptSavedSource(event.currentTarget); } : undefined}
        onEnded={!pending ? event => adoptSavedSource(event.currentTarget) : undefined}
        onVolumeChange={(event) => { playbackVolume.current = event.currentTarget.volume; setMuted(event.currentTarget.muted); }}
        onError={() => {
            if (candidate.identity !== latestSource.current.identity) return;
            if (originalBase && candidate.url !== originalBase && candidate.url.endsWith("display=native")) {
                setFailedNativeUrl(candidate.url);
                dispatch({ type: "failed", identity: candidate.identity, url: candidate.url });
                dispatch({ type: "resolved", identity: candidate.identity, url: originalBase, attempt: playback.attempt });
                return;
            }
            if (originalUrl && candidate.url !== originalUrl && candidate.url.includes("variant=video-preview")) {
                setFailedPreviewUrl(candidate.url);
                dispatch({ type: "resolved", identity: candidate.identity, url: originalUrl, attempt: playback.attempt });
            } else dispatch({ type: "failed", identity: candidate.identity, url: candidate.url });
        }}
    />;
    const displayed = playback.displayed?.identity === identity ? playback.displayed : null;
    const pending = playback.pending?.identity === identity ? playback.pending : null;
    const coverVisible = !playRequested || (!displayed && !playBlocked);
    const displayReady = coverVisible ? coverReady : Boolean(displayed);
    useEffect(() => { onReady?.(displayReady); }, [displayReady, onReady]);
    useEffect(() => () => onReady?.(false), [onReady]);
    return <div ref={containerRef} data-video-preview onPointerDownCapture={() => { manualRequest.current = true; }} className="absolute inset-0 overflow-hidden rounded-[inherit]" style={{ background: coverReady ? "black" : theme.node.fill, color: theme.node.activeStroke }}>
        {playRequested ? [displayed, pending].filter((item): item is NonNullable<typeof item> => Boolean(item)).map(item => video(item, item === pending)) : null}
        <div data-video-cover aria-hidden={!coverVisible} className={`absolute inset-0 z-10 ${coverVisible ? "" : "pointer-events-none invisible"}`}>
            <CanvasVideoPoster key={identity} storageKey={storageKey} previewKey={previewKey} resultIdentity={identity} src={src} posterSrc={poster} scope={scope} tier={tier} enabled={enabled && !stopped} onReady={onCoverReady} />
        </div>
        {!playRequested && enabled && coverReady ? <button type="button" data-canvas-media-control aria-label="播放视频" className="canvas-video-touch-play absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/60 px-3 py-2 text-xs text-white" onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); requestPlayback(); }}><Play className="mr-1 inline size-4" fill="currentColor" />播放视频</button> : null}
        {enabled && !stopped && !storageKey && bgDownload?.status === "error" ? (
            <button
                type="button"
                data-canvas-media-control
                className="absolute right-2.5 top-2.5 z-20 flex items-center gap-1 rounded-full bg-red-950/80 px-2.5 py-1 text-[11px] font-medium text-red-200 backdrop-blur-sm transition hover:bg-red-900/90"
                title={bgDownload.error || "后台下载失败，点击重新下载到本地"}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    retryBackgroundMediaDownload(src, "video");
                }}
            >
                <RefreshCw className="size-3" />
                <span>下载失败 · 重试</span>
            </button>
        ) : null}
        {enabled && playRequested && playback.status === "loading" && !displayed && !pending ? <span className="text-xs text-white/70">视频读取中…</span> : null}
        {enabled && !stopped && playback.status === "error" ? <button type="button" data-canvas-media-control className="absolute z-20 rounded-lg bg-black/70 px-3 py-2 text-xs text-white" onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); requestPlayback(); }}>重试播放</button> : null}
    </div>;
});

// Audio also resolves a durable local original only after an explicit play click.
export function CanvasAudioPlayer({ storageKey, src, durationMs, resultIdentity, theme, onReady }: { storageKey?: string; src?: string; durationMs?: number; resultIdentity?: string; theme?: CanvasTheme; onReady?: (ready: boolean) => void }) {
    const volume = useCanvasPreferencesStore(state => state.mediaVolume);
    // A play click owns this source until playback ends. Archival updates props,
    // but must not release or reload the stream the user is already listening to.
    const [request, setRequest] = useState<{ storageKey?: string; src?: string } | null>(null);
    const active = request !== null;
    const [url, setUrl] = useState("");
    const [error, setError] = useState(false);
    const [muted, setMuted] = useState(false);
    const [readDuration, setReadDuration] = useState<{ source: string; seconds: number } | null>(null);
    const source = `${storageKey || ""}\n${src || ""}`;
    const identity = resultIdentity || source;
    const [readyIdentity, setReadyIdentity] = useState("");
    const ready = readyIdentity === identity;
    useEffect(() => { onReady?.(ready); }, [ready, onReady]);
    useEffect(() => () => onReady?.(false), [onReady]);
    const previousIdentity = useRef(identity);
    const duration = readDuration?.source === identity ? readDuration.seconds : typeof durationMs === "number" ? durationMs / 1000 : undefined;
    const durationLabel = typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, "0")}` : "--:--";
    const ref = useRef<HTMLAudioElement>(null);
    useLayoutEffect(() => {
        if (previousIdentity.current === identity) return;
        previousIdentity.current = identity;
        ref.current?.pause();
        setRequest(null);
    }, [identity]);
    useLayoutEffect(() => { if (ref.current) ref.current.volume = volume; }, [url, volume]);
    useEffect(() => {
        if (!request) return;
        let current = true;
        let release: (() => void) | undefined;
        setError(false);
        const effectiveSrc = !request.storageKey && request.src && /^https?:\/\//i.test(request.src)
            ? withLocalProxy(request.src)
            : (request.src || "");
        void acquireMediaDisplayUrl(request.storageKey, effectiveSrc).then(handle => {
            if (!current) return handle.release();
            release = handle.release;
            if (!handle.url || (request.storageKey && handle.url === request.src && request.src?.startsWith("blob:"))) throw new Error("音频暂时无法读取");
            setUrl(canvasTaskNativeDisplayPath(handle.url) || handle.url);
        }).catch(() => { if (current) { setReadyIdentity(""); setError(true); setRequest(null); } });
        return () => { current = false; release?.(); setUrl(""); };
    }, [request]);
    useLayoutEffect(() => {
        const player = ref.current;
        return () => { if (player) { player.pause(); player.removeAttribute("src"); player.load(); } };
    }, [url]);
    return url ? <audio key={url} ref={ref} src={url} controls autoPlay data-canvas-audio onPlay={event => pauseOtherCanvasMedia(event.currentTarget)} muted={muted} preload="none" className="h-[54px] w-full" data-canvas-no-zoom
        onCanPlay={() => setReadyIdentity(identity)}
        onLoadedMetadata={event => { if (Number.isFinite(event.currentTarget.duration)) setReadDuration({ source: identity, seconds: event.currentTarget.duration }); }}
        onVolumeChange={event => setMuted(event.currentTarget.muted)}
        onEnded={() => setRequest(null)}
        onError={() => {
            const native = canvasTaskNativeDisplayPath(request?.src);
            if (native && url === native && request?.src) { setReadyIdentity(""); setUrl(src || request.src); return; }
            setReadyIdentity(""); setError(true); setRequest(null);
        }} />
        : <div data-audio-idle-bar data-canvas-media-control data-canvas-no-zoom role="group" aria-label="音频播放器" className="flex h-[54px] w-full items-center gap-2 rounded-full px-3 font-sans" style={{ background: theme?.toolbar.panel || "var(--muted)", color: theme?.node.text || "var(--foreground)" }} onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
            <button type="button" aria-label={error ? "重试播放音频" : active ? "正在读取音频" : "播放音频"} title={error ? "音频读取失败，点击重试" : "播放音频"} disabled={active} className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-current/10 disabled:opacity-50" onClick={event => { event.stopPropagation(); setRequest({ storageKey, src }); }}>{active ? <RefreshCw className="size-4 animate-spin" /> : error ? <RefreshCw className="size-4" /> : <Play className="size-4" fill="currentColor" />}</button>
            <span className="shrink-0 whitespace-nowrap text-xs tabular-nums">{`0:00 / ${durationLabel}`}</span>
            <div aria-hidden="true" className="mx-1 h-1 min-w-4 flex-1 rounded-full bg-current/35"><div className="h-1 w-2 rounded-full bg-current" /></div>
            <button type="button" aria-label={muted ? "开启音频声音" : "关闭音频声音"} title={muted ? "开启声音" : "关闭声音"} className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-current/10" onClick={event => { event.stopPropagation(); setMuted(value => !value); }}>{muted || volume === 0 ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}</button>
        </div>;
}
