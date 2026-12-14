import { CanvasVideoControls } from "./canvas-video-controls";
import { pauseOtherCanvasMedia } from "./canvas-preview-policy";
import { Modal } from "antd";
import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

type Props = {
    imageRef?: RefObject<HTMLImageElement | null>;
    previewBlurred?: boolean;
    progressive?: boolean;
    onPreviewReady?: () => void;
    onStatus?: (status: "ready" | "loading" | "error", dimensions?: { width: number; height: number }) => void;
    embedded?: boolean;
    paused?: boolean;
    kind: "image" | "video" | "audio";
    url?: string;
    title?: string;
    onClose: () => void;
    loading?: boolean;
    error?: boolean;
    onRetry?: () => void;
    previewUrl?: string;
    playbackStart?: { time: number; muted: boolean; volume: number };
    open?: boolean;
    afterClose?: () => void;
    focusTriggerAfterClose?: boolean;
};

// Shared by node double-click and history expansion; keep the existing node preview sizing.
export function CanvasMediaPreview({ kind, url, title, onClose, loading, error, onRetry, previewUrl, playbackStart, open, afterClose, focusTriggerAfterClose, embedded = false, paused = false, onStatus, progressive = false, onPreviewReady, imageRef, previewBlurred }: Props) {
    const { t } = useTranslation();
    const [loadedUrl, setLoadedUrl] = useState("");
    const [failedUrl, setFailedUrl] = useState("");
    const [attempt, setAttempt] = useState(0);
    const request = useMemo(() => ({}), [url, kind, attempt]);
    const activeRequest = useRef(request);
    activeRequest.current = request;
    const [retiredPreview, setRetiredPreview] = useState("");
    const previewReadyRef = useRef(onPreviewReady);
    previewReadyRef.current = onPreviewReady;
    useEffect(() => {
        if (!progressive || !url || loadedUrl !== url) return;
        // Both layers remain mounted for the same opacity transition.
        const timer = window.setTimeout(() => setRetiredPreview(url), 180);
        return () => clearTimeout(timer);
    }, [progressive, url, loadedUrl]);
    const statusRef = useRef(onStatus);
    statusRef.current = onStatus;
    useEffect(() => { statusRef.current?.(error ? "error" : "loading"); }, [error, request]);
    const videoRef = useRef<HTMLVideoElement>(null);
    const audioRef = useRef<HTMLAudioElement>(null);
    const videoFrameRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const media = [videoRef.current, audioRef.current];
        const hide = () => { if (document.hidden) media.forEach(player => player?.pause()); };
        document.addEventListener("visibilitychange", hide);
        return () => { document.removeEventListener("visibilitychange", hide); media.forEach(player => { if (player) { player.pause(); player.removeAttribute("src"); player.load(); } }); };
    }, [url, kind, attempt]);
    const imageLoaded = async (image: HTMLImageElement, source: string) => {
        try { await image.decode(); }
        catch {
            if (image.isConnected && activeRequest.current === request) { setFailedUrl(source); statusRef.current?.("error"); }
            return;
        }
        if (!image.isConnected || activeRequest.current !== request) return;
        // A cached image can decode before its first paint. Commit the initial
        // opacity once so both layers transition instead of the original jumping in.
        if (progressive) void getComputedStyle(image).opacity;
        setLoadedUrl(source);
        setFailedUrl("");
        statusRef.current?.("ready", { width: image.naturalWidth, height: image.naturalHeight });
    };
    const failed = error || Boolean(url && failedUrl === url);
    const content = <>
            {loading && !previewUrl ? <p className="p-8 text-sm">正在读取原件…</p> : null}
            {failed ? <div className={embedded ? "absolute inset-0 z-10 grid place-content-center bg-black/60 p-8 text-center text-sm" : "p-8 text-center text-sm"}><p>素材原件暂时无法读取</p><button className="mt-3 underline" onClick={() => { setFailedUrl(""); statusRef.current?.("loading"); setAttempt(value => value + 1); onRetry?.(); }}>重试读取</button></div> : null}
            {kind === "image" ? <div className="relative flex size-full items-center justify-center">
                {previewUrl && (!url || (progressive ? retiredPreview !== url : loadedUrl !== url) || failed) ? <img className={progressive ? "canvas-history-media-layer" : undefined} src={previewUrl} data-detail-preview={progressive || undefined} alt={title || "图片预览"}
                    onLoad={progressive ? event => { const image = event.currentTarget; void image.decode().then(() => { if (image.isConnected) previewReadyRef.current?.(); }, () => undefined); } : undefined}
                    style={{ ...(progressive ? { position: "absolute", inset: 0, width: "100%", height: "100%", opacity: url && loadedUrl === url && !failed ? 0 : 1 } : {}), filter: previewBlurred ? "blur(4px)" : undefined, maxWidth: "100%", maxHeight: embedded ? "100%" : "80vh", objectFit: "contain" }} /> : null}
                {url ? <img ref={imageRef} className={progressive ? "canvas-history-media-layer" : undefined} key={`${url}:${attempt}`} src={url} onLoad={event => { void imageLoaded(event.currentTarget, url); }} onError={() => { setFailedUrl(url); statusRef.current?.("error"); }} alt={title || t("assets.kinds.image")} style={{ ...(embedded ? { width: "100%", height: "100%" } : {}), maxWidth: "100%", maxHeight: embedded ? "100%" : "80vh", objectFit: "contain", opacity: loadedUrl === url ? 1 : 0, transition: progressive ? undefined : "opacity 160ms ease", ...(previewUrl && loadedUrl !== url ? { position: "absolute", inset: 0, opacity: 0 } : {}) }} /> : null}
            </div> : null}
            {!url && kind === "video" && previewUrl ? <img src={previewUrl} alt="视频封面" className="size-full object-contain" /> : null}
            {url && kind === "video" ? <div key={`${url}:${attempt}`} ref={videoFrameRef} className="relative flex items-center justify-center overflow-hidden bg-black" style={{ ...(embedded ? { width: "100%", height: "100%" } : { maxWidth: "100%" }) }}><video ref={videoRef} key={`${url}:${attempt}`} src={url} poster={previewUrl} controls={false} autoPlay={!paused} preload={onStatus ? "auto" : "metadata"} data-media-detail-player onLoadedData={event => statusRef.current?.("ready", { width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} onPlay={event => pauseOtherCanvasMedia(event.currentTarget)} playsInline onError={() => { setFailedUrl(url); statusRef.current?.("error"); }} onLoadedMetadata={event => {
                if (paused || !playbackStart) return;
                const video = event.currentTarget;
                video.muted = playbackStart.muted; video.volume = playbackStart.volume;
                if (Number.isFinite(playbackStart.time) && playbackStart.time > 0) video.currentTime = Math.min(playbackStart.time, Number.isFinite(video.duration) ? video.duration : playbackStart.time);
            }} style={{ ...(embedded ? { width: "100%", height: "100%" } : {}), maxWidth: "100%", maxHeight: embedded ? "100%" : "80vh", objectFit: "contain" }} /><CanvasVideoControls videoRef={videoRef} frameRef={videoFrameRef} variant="preview" /></div> : null}
            {url && kind === "audio" ? <audio ref={audioRef} key={`${url}:${attempt}`} src={url} controls autoPlay={!paused} preload="metadata" data-media-detail-player onLoadedMetadata={() => statusRef.current?.("ready")} onError={() => { setFailedUrl(url); statusRef.current?.("error"); }} onPlay={event => pauseOtherCanvasMedia(event.currentTarget)} style={{ width: "min(520px, 80vw)" }} /> : null}
    </>;
    if (embedded) return <div className="relative flex size-full items-center justify-center overflow-hidden">{content}</div>;
    return (
        <Modal
            title={kind === "image" ? t("canvas.projectPage.imageDetails") : kind === "video" ? "视频预览" : "音频预览"}
            open={open ?? Boolean(url || loading || error)}
            centered
            onCancel={onClose}
            afterClose={afterClose}
            focusTriggerAfterClose={focusTriggerAfterClose}
            footer={null}
            width="auto"
            destroyOnHidden
            styles={{ body: { padding: 0, display: "flex", justifyContent: "center", alignItems: "center", maxHeight: "80vh" } }}
        >
            {content}
        </Modal>
    );
}
