import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { CanvasNodeData } from "@/types/canvas";
import { appPopupLayer } from "@/lib/app-layers";
import { CanvasMediaPreview } from "./canvas-media-preview";
import { useCanvasMediaPreview } from "./use-canvas-media-preview";
import { animateCanvasMediaEnter, animateCanvasMediaExit, captureCanvasMediaOrigin } from "./canvas-media-motion";

export type ImageEditorSource = { node: CanvasNodeData; scope: string; invalid?: boolean; error?: boolean; retry?: () => void };
export function imageEditorInitialSize(source?: ImageEditorSource) {
    if (!source) return null;
    const { node } = source;
    if (node.metadata?.naturalWidth && node.metadata?.naturalHeight) return { width: node.metadata.naturalWidth, height: node.metadata.naturalHeight };
    const thumbnail = document.querySelector<HTMLImageElement>(`[data-node-id="${CSS.escape(node.id)}"] img`);
    // A derivative supplies display ratio only, never permission to edit/export original pixels.
    return thumbnail?.naturalWidth ? { width: thumbnail.naturalWidth, height: thumbnail.naturalHeight } : { width: node.width, height: node.height };
}

/** A temporary fixed overlay avoids clipping the node-to-editor flight by the zoom viewport. */
export function useImageEditorPresentation({ source, dataUrl, stageRef, viewportRef, imageRef, onReady, onClose, previewOnly = false }: {
    source?: ImageEditorSource; dataUrl: string; stageRef: RefObject<HTMLDivElement | null>; viewportRef?: RefObject<HTMLDivElement | null>;
    imageRef?: RefObject<HTMLImageElement | null>; onReady: (size: { width: number; height: number }) => void; onClose: () => void; previewOnly?: boolean;
}) {
    const [origin] = useState(() => source ? captureCanvasMediaOrigin(source.node.id) : undefined);
    const [decodedUrl, setDecodedUrl] = useState("");
    const [decodeFailed, setDecodeFailed] = useState(false);
    const [failedPreview, setFailedPreview] = useState("");
    const originalImageRef = useRef<HTMLImageElement | null>(null);
    const renderedImageRef = imageRef || originalImageRef;
    const ready = Boolean(dataUrl && decodedUrl === dataUrl && !source?.error && !source?.invalid);
    const original = useRef({ ready, error: decodeFailed || Boolean(source?.error), invalid: source?.invalid });
    original.current = { ready, error: decodeFailed || Boolean(source?.error), invalid: source?.invalid };
    const waiting = useRef<{ check: () => void; cancel: () => void } | null>(null);
    useLayoutEffect(() => { waiting.current?.check(); });
    useLayoutEffect(() => () => waiting.current?.cancel(), []);
    const waitForOriginal = (signal: AbortSignal) => new Promise<HTMLImageElement>((resolve, reject) => {
        signal.throwIfAborted();
        const finish = (error?: unknown) => {
            signal.removeEventListener('abort', abort);
            waiting.current = null;
            if (error) reject(error); else resolve(renderedImageRef.current!);
        };
        const abort = () => finish(signal.reason || new DOMException('已取消导入', 'AbortError'));
        const check = () => {
            if (original.current.invalid) finish(new Error('原图片或编辑权限已变化，请重新打开'));
            else if (original.current.error) finish(new Error('原图读取失败，请重试读取后再提交；编辑内容已保留'));
            else if (original.current.ready && renderedImageRef.current?.naturalWidth) finish();
        };
        waiting.current = { check, cancel: () => finish(new DOMException('已关闭编辑器', 'AbortError')) };
        signal.addEventListener('abort', abort, { once: true });
        check();
    });
    const [phase, setPhase] = useState<"opening" | "revealing" | "open" | "closing">(source ? "opening" : "open");
    const entering = phase === "opening" || phase === "revealing";
    const closing = phase === "closing";
    const closeRequested = useRef(false);
    const snapshot = useRef<HTMLElement | null>(null);
    const callbacks = useRef({ onClose }); callbacks.current = { onClose };
    const [bounds, setBounds] = useState<DOMRect | null>(null);
    const overlay = useRef<HTMLDivElement>(null), animation = useRef<Animation | null>(null);
    const node = source?.node;
    const [reducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    useLayoutEffect(() => {
        if (!node) return;
        const image = document.querySelector<HTMLImageElement>(`[data-node-id="${CSS.escape(node.id)}"] img`);
        if (!image) return;
        const visibility = image.style.visibility;
        image.style.visibility = "hidden";
        return () => { image.style.visibility = visibility; };
    }, [node?.id]);
    const preview = useCanvasMediaPreview({ scope: source?.scope || 'image-editor', kind: 'image', storageKey: node?.metadata?.storageKey, fallback: node?.metadata?.content, previewKey: node?.metadata?.generationHistoryRecordId, tier: 1600 }, Boolean(source), false, undefined, false, { previewOnly: true });
    useLayoutEffect(() => {
        if (!source || phase !== "opening" || bounds) return;
        // The viewport must have measured its final layout before the flight starts.
        const id = requestAnimationFrame(() => {
            const rect = stageRef.current?.getBoundingClientRect();
            if (rect && rect.width > 0 && rect.height > 0) setBounds(rect);
        });
        return () => cancelAnimationFrame(id);
    });
    useLayoutEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;
        stage.dataset.imageEditorStage = "";
        stage.style.visibility = phase === "opening" || closing ? "hidden" : "visible";
        return () => { stage.style.visibility = ""; delete stage.dataset.imageEditorStage; };
    }, [phase, closing, stageRef, bounds]);
    useLayoutEffect(() => {
        if (phase !== "revealing") return;
        const timer = window.setTimeout(() => { setPhase("open"); setBounds(null); }, reducedMotion ? 0 : 180);
        return () => clearTimeout(timer);
    }, [phase, reducedMotion]);
    useLayoutEffect(() => {
        const element = overlay.current;
        if (!element || !bounds || phase === "revealing" || phase === "open") return;
        if (snapshot.current) element.replaceChildren(snapshot.current);
        const motion = closing ? animateCanvasMediaExit(element, node?.id) : animateCanvasMediaEnter(element, origin);
        animation.current = motion;
        void motion.finished.then(() => {
            if (closing) callbacks.current.onClose(); else setPhase("revealing");
        }, () => undefined);
        return () => { motion.cancel(); animation.current = null; };
    }, [bounds, phase, closing, node?.id, origin]);
    const close = () => {
        if (closeRequested.current) return;
        closeRequested.current = true;
        const stage = stageRef.current;
        if (!source || !stage?.getBoundingClientRect().width) { onClose(); return; }
        if (phase === "opening" && overlay.current) {
            // Continue from the interpolated position, never jump to the final stage.
            setBounds(overlay.current.getBoundingClientRect());
        } else {
            const captured = snapshotStage(stage, viewportRef?.current);
            snapshot.current = captured.snapshot;
            setBounds(captured.bounds);
        }
        setPhase("closing");
    };
    const panelStyle: CSSProperties = { opacity: phase === "opening" || closing ? 0 : 1, transition: reducedMotion ? "none" : "opacity 180ms ease-in-out", pointerEvents: closing ? "none" : undefined };
    const poster = origin?.poster || preview.url || dataUrl;
    const flight = bounds ? createPortal(<div ref={overlay} data-image-editor-flight aria-hidden="true" className="pointer-events-none fixed overflow-hidden" style={{ left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, transformOrigin: 'top left', zIndex: appPopupLayer(stageRef.current), opacity: phase === "revealing" ? 0 : 1, transition: phase === "revealing" && !reducedMotion ? "opacity 180ms ease-in-out" : undefined }}>
        {!snapshot.current && poster && <img src={poster} alt="" className="size-full object-contain" />}
    </div>, document.body) : null;
    const previewUrl = preview.url || origin?.poster;
    const media = <>{source?.invalid && <div role="alert" className="absolute inset-0 z-20 grid place-content-center bg-black/60 p-6 text-center text-white">原图片或编辑权限已变化，请退出后重新打开</div>}{previewOnly ? <div className="relative flex size-full items-center justify-center">
        {previewUrl && failedPreview !== previewUrl && <img src={previewUrl} alt="图片预览" draggable={false} className="size-full object-contain" onError={() => setFailedPreview(previewUrl)} />}
        {(preview.status === "error" || Boolean(previewUrl && failedPreview === previewUrl)) && <button type="button" className="absolute bottom-0 p-2 text-sm" onClick={() => { setFailedPreview(""); preview.retry(); }}>预览暂时不可用，点击重试</button>}
    </div> : <CanvasMediaPreview embedded progressive kind="image" url={dataUrl || undefined} imageRef={renderedImageRef}
        title="标注原图" previewUrl={preview.tierReady ? preview.url : origin?.poster} previewBlurred={!preview.tierReady}
        loading={!dataUrl} error={source?.error} onRetry={source?.retry} onClose={close}
        onStatus={(status, dimensions) => { setDecodedUrl(status === 'ready' ? dataUrl : ''); setDecodeFailed(status === 'error'); if (status === 'ready' && dimensions) onReady(dimensions); }} />}</>;
    const knownSize = !previewOnly && Boolean(imageEditorInitialSize(source));
    // Draft coordinates need reliable geometry; exporting still requires the original.
    const editable = !source?.invalid && (ready || (knownSize && Boolean(origin?.poster || (preview.tierReady && preview.url))));
    const canSubmit = (previewOnly || knownSize || ready) && !source?.invalid && !entering && !closing;
    return { ready, editable, canSubmit, error: decodeFailed || Boolean(source?.error), waitForOriginal, entering, closing, close, flight, media, panelStyle };
}

// Capture once on exit; no encoding, document writes, or per-frame React updates.
function snapshotStage(stage: HTMLDivElement, viewport?: HTMLDivElement | null) {
    const rect = stage.getBoundingClientRect(), clip = viewport?.getBoundingClientRect() || rect;
    const left = Math.max(rect.left, clip.left), top = Math.max(rect.top, clip.top);
    const bounds = new DOMRect(left, top, Math.max(1, Math.min(rect.right, clip.right) - left), Math.max(1, Math.min(rect.bottom, clip.bottom) - top));
    const snapshot = stage.cloneNode(true) as HTMLElement;
    snapshot.removeAttribute("data-image-editor-stage");
    const styles = getComputedStyle(stage);
    for (const key of styles) if (key.startsWith("--")) snapshot.style.setProperty(key, styles.getPropertyValue(key));
    Object.assign(snapshot.style, { position: "absolute", left: `${rect.left - left}px`, top: `${rect.top - top}px`, width: `${rect.width}px`, height: `${rect.height}px`, visibility: "visible", color: styles.color, font: styles.font });
    snapshot.querySelectorAll("[id]").forEach(element => element.removeAttribute("id"));
    const canvases = snapshot.querySelectorAll("canvas");
    stage.querySelectorAll("canvas").forEach((canvas, index) => canvases[index]?.getContext("2d")?.drawImage(canvas, 0, 0));
    snapshot.querySelectorAll("textarea").forEach((input, index) => { input.value = stage.querySelectorAll("textarea")[index].value; });
    return { bounds, snapshot };
}
