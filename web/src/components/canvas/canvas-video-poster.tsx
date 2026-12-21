import { useEffect, useRef, useState } from "react";
import { acquireMediaDisplayUrl } from "@/services/file-storage";
import { withLocalProxy } from "@/stores/use-config-store";
import { acquireMediaPreviewDecoder, acquireMediaPreviewFrame } from "@/services/media-preview-cache";
import { canvasMediaPreviewCacheKey, readCanvasTaskPreviewWhenReady } from "@/services/canvas-media-preview";
import { type CanvasPreviewTier, canvasTaskNativeDisplayPath, canvasTaskVideoContentPath, resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import { readCanvasMediaPreview } from "@/services/api/canvas-media-preview";

type Props = { storageKey?: string; previewKey?: string; resultIdentity?: string; src?: string; scope?: string; enabled: boolean; tier?: CanvasPreviewTier; posterSrc?: string; onReady?: (ready: boolean) => void };

function detach(video: HTMLVideoElement | undefined) {
    if (!video) return;
    video.onloadeddata = null;
    video.onseeked = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
}

async function readFirstFrame(storageKey: string | undefined, src: string, signal: AbortSignal, displayFrame: (video: HTMLVideoElement, width: number, height: number) => void, side = 512) {
    const releaseDecoder = await acquireMediaPreviewDecoder(signal);
    let releaseUrl: (() => void) | undefined;
    let video: HTMLVideoElement | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const proxiedFallback = !storageKey && src && /^https?:\/\//i.test(src) ? withLocalProxy(src) : src;
        const handle = await acquireMediaDisplayUrl(storageKey, proxiedFallback);
        releaseUrl = handle.release;
        signal.throwIfAborted();
        if (!handle.url) throw new Error("视频封面暂时无法读取");
        video = document.createElement("video");
        if (!storageKey && /^https?:\/\//i.test(handle.url)) {
            video.crossOrigin = "anonymous";
        }
        video.muted = true;
        video.playsInline = true;
        // Start with metadata so Range-capable servers only send container headers + first keyframe,
        // and promote to auto only if metadata alone hasn't decoded frame 0 yet.
        video.preload = "metadata";
        const frame = await new Promise<Blob>((resolve, reject) => {
            let captured = false;
            const cleanup = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", abort);
                if (video) {
                    video.onloadedmetadata = null;
                    video.onloadeddata = null;
                    video.onseeked = null;
                    video.onerror = null;
                }
            };
            const finish = (error?: Error, blob?: Blob) => {
                if (captured && !error) return;
                captured = true;
                cleanup();
                error ? reject(error) : blob ? resolve(blob) : reject(new Error("视频封面暂时无法读取"));
            };
            const abort = () => finish(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
            const captureDecodedFrame = () => {
                if (captured || !video || signal.aborted) return false;
                if (video.videoWidth <= 0 || video.videoHeight <= 0 || video.readyState < 2) return false;
                const ratio = Math.min(1, side / Math.max(video.videoWidth, video.videoHeight));
                const canvas = document.createElement("canvas");
                canvas.width = Math.max(1, Math.round(video.videoWidth * ratio));
                canvas.height = Math.max(1, Math.round(video.videoHeight * ratio));
                try {
                    canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
                    displayFrame(video, canvas.width, canvas.height);
                    canvas.toBlob((blob) => {
                        cleanup();
                        if (blob) resolve(blob);
                        else reject(new Error("视频封面暂时无法读取"));
                    }, "image/webp", 0.8);
                    captured = true;
                    return true;
                } catch {
                    finish(new Error("视频封面暂时无法读取"));
                    return true;
                }
            };
            timer = setTimeout(() => finish(new Error("视频封面读取超时")), 25_000);
            video!.onerror = () => finish(new Error("视频封面暂时无法读取"));
            video!.onloadedmetadata = () => {
                if (!video || signal.aborted || captureDecodedFrame()) return;
                video.preload = "auto";
                try {
                    video.currentTime = 0.001;
                } catch {
                    // Non-seekable stream will fire loadeddata once first frame arrives
                }
            };
            video!.onloadeddata = () => {
                if (!video || signal.aborted || captureDecodedFrame()) return;
                try {
                    video.currentTime = 0.001;
                } catch {}
            };
            video!.onseeked = () => {
                captureDecodedFrame();
            };
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) return abort();
            video!.src = handle.url;
        });
        signal.throwIfAborted();
        return frame;
    } finally {
        clearTimeout(timer);
        detach(video);
        releaseUrl?.();
        releaseDecoder();
    }
}

// The cached Blob owns the decoded pixels. Each visible poster only draws that
// small image into its own canvas, so history and selected-node views never
// initiate separate video downloads or frame decodes.
export function CanvasVideoPoster({ storageKey, previewKey, resultIdentity, src, scope = "canvas-video-poster", enabled, posterSrc, onReady, tier }: Props) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const taskOriginal = canvasTaskVideoContentPath(src);
    const sharedKey = canvasMediaPreviewCacheKey({ storageKey, previewKey, fallback: src, kind: "video", scope, tier });
    const variant = tier ? `video-poster-${tier}` as const : "video-poster";
    const cacheKey = taskOriginal ? `${sharedKey}\noriginal-poster` : sharedKey;
    const identity = `${cacheKey}\n${src || ""}`;
    // Transport/tier changes load new pixels while this same result's canvas
    // remains usable. Requests still use their exact source and tier identities.
    const displayIdentity = resultIdentity || identity;
    const [poster, setPoster] = useState<{ identity: string; url: string; controller?: AbortController }>({ identity: "", url: "" });
    const displayedController = useRef<AbortController | undefined>(undefined);
    const currentDisplay = useRef({ identity: displayIdentity, enabled });
    currentDisplay.current = { identity: displayIdentity, enabled };
    useEffect(() => () => { displayedController.current?.abort(); displayedController.current = undefined; }, []);
    const [displayed, setDisplayed] = useState({ identity: "", url: "" });
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [failedPoster, setFailedPoster] = useState("");

    // Keep decoded original pixels until the later server cover is drawable.
    useEffect(() => {
        if (!posterSrc) return;
        const image = new Image();
        image.onload = () => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            canvas.getContext("2d")!.drawImage(image, 0, 0);
            displayedController.current?.abort();
            displayedController.current = undefined;
            setDisplayed({ identity: displayIdentity, url: posterSrc });
            setFailed(false);
        };
        image.onerror = () => setFailedPoster(posterSrc);
        image.src = posterSrc;
        return () => { image.onload = null; image.onerror = null; };
    }, [displayIdentity, identity, posterSrc]);

    useEffect(() => {
        if (!enabled || (!src && !storageKey) || posterSrc && failedPoster !== posterSrc) return;
        const controller = new AbortController();
        const { signal } = controller;
        let displayedDirectFrame = false;
        setFailed(false);
        const draw = (video: HTMLVideoElement, width: number, height: number) => {
            const canvas = canvasRef.current;
            if (!canvas || signal.aborted) return;
            canvas.width = width;
            canvas.height = height;
            canvas.getContext("2d")!.drawImage(video, 0, 0, width, height);
            displayedDirectFrame = true;
            setDisplayed(previous => ({ identity: displayIdentity, url: previous.identity === displayIdentity ? previous.url : "" }));
        };
        const localFrame = async (readSignal: AbortSignal) => {
            const native = canvasTaskNativeDisplayPath(taskOriginal);
            if (native) {
                try { return await readFirstFrame(undefined, native, readSignal, draw, tier); }
                catch {
                    // Public native frames may taint canvas export while still
                    // being visible. Only an unreadable frame needs fallback.
                    if (displayedDirectFrame) return null;
                    readSignal.throwIfAborted();
                }
            }
            return readFirstFrame(taskOriginal ? undefined : storageKey, taskOriginal || src || "", readSignal, draw, tier);
        };
        // The server output is already a bounded WebP. Store it directly so
        // a newly restored device needs an image decode, never video decode.
        const acquire = acquireMediaPreviewFrame(cacheKey, async readSignal => {
            const content = await resolveCanvasPreviewContent({ storageKey, fallback: src, kind: "video", scope }, readSignal);
            return taskOriginal ? localFrame(readSignal) : content ? readCanvasMediaPreview(content, variant, readSignal) : (storageKey || src) ? localFrame(readSignal) : null;
        }, signal);
        void acquire
            .then((handle) => {
                if (!handle) {
                    if (displayedDirectFrame) return;
                    throw new Error("视频封面暂时无法读取");
                }
                if (signal.aborted) return handle.release();
                setPoster({ identity, url: handle.url, controller });
            })
            .catch(() => {
                if (signal.aborted || displayedDirectFrame) return;
                if (!taskOriginal) return setFailed(true);
                // A completed provider task can still be downloading into the
                // platform archive. Join the shared readiness reader instead
                // of turning that expected handoff window into a sticky error.
                void acquireMediaPreviewFrame(sharedKey, readSignal => readCanvasTaskPreviewWhenReady(taskOriginal, variant, readSignal), signal)
                    .then((handle) => {
                        if (!handle) throw new Error("视频封面暂时无法读取");
                        if (signal.aborted) return handle.release();
                        setPoster({ identity, url: handle.url, controller });
                    })
                    .catch(() => { if (!signal.aborted && !displayedDirectFrame) setFailed(true); });
            });
        return () => {
            // The visible cover URL is also used by the expansion animation.
            // Keep only its lease until replacement pixels can actually draw.
            if (displayedController.current !== controller || currentDisplay.current.identity !== displayIdentity || !currentDisplay.current.enabled) controller.abort();
        };
    }, [cacheKey, enabled, displayIdentity, identity, scope, src, storageKey, attempt, taskOriginal, posterSrc, failedPoster, tier, variant]);

    useEffect(() => {
        if (poster.identity !== identity || !poster.url) return;
        const image = document.createElement("img");
        image.onload = () => {
            const canvas = canvasRef.current;
            if (!canvas || poster.identity !== identity) return;
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
            const previous = displayedController.current;
            displayedController.current = poster.controller;
            if (previous !== poster.controller) previous?.abort();
            setDisplayed({ identity: displayIdentity, url: poster.url });
        };
        image.onerror = () => setFailed(true);
        image.src = poster.url;
        return () => { image.onload = null; image.onerror = null; };
    }, [displayIdentity, identity, poster]);

    const ready = displayed.identity === displayIdentity;
    useEffect(() => { onReady?.(ready); }, [ready, onReady]);
    return <>
        <canvas ref={canvasRef} data-video-poster data-preview-src={ready ? displayed.url || undefined : undefined} data-ready={ready} aria-label="视频封面" className={`pointer-events-none size-full object-contain ${ready ? "" : "invisible"}`} />
        {!enabled ? null : failed && !ready ? <div className="pointer-events-none absolute inset-0 grid place-items-center text-xs opacity-75"><button type="button" className="pointer-events-auto relative z-10 rounded px-3 py-2 hover:bg-black/5 dark:hover:bg-white/10" onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setAttempt(value => value + 1); }}>重试封面</button></div> : !ready ? <div role="status" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3"><div className="size-10 animate-spin rounded-full border-2 border-current border-t-transparent" /><span className="text-xs">正在准备视频画面…</span></div> : null}
    </>;
}
