import { useCallback, useEffect, useState } from "react";
import type { CanvasNodeData } from "@/types/canvas";
import { CanvasMediaPreview } from "./canvas-media-preview";
import { CanvasGifImage } from "./canvas-gif-image";
import { useCanvasOriginalNode } from "./use-canvas-original-url";
import { useCanvasMediaPreview } from "./use-canvas-media-preview";
import { pauseOtherCanvasMedia } from "./canvas-preview-policy";

export function detailMediaIdentity(node: CanvasNodeData) {
    const stableMediaKey = node.metadata?.generationHistoryRecordId || node.metadata?.storageKey || node.metadata?.content || "";
    return `${node.id}:${stableMediaKey}`;
}

// Only the current target and outgoing frame are mounted. Preview visibility is
// local presentation. A usable preview can complete selection; original loading
// remains owned by that same frame and never creates another document command.
export function CanvasDetailMedia({ node, scope, pending, onReady, onPrepared }: {
    node: CanvasNodeData; scope: string; pending?: string; onReady: () => void;
    onPrepared?: (node: CanvasNodeData, status: "ready" | "error", dimensions?: { width: number; height: number }) => void;
}) {
    const identity = detailMediaIdentity(node);
    const [frames, setFrames] = useState<{ current: CanvasNodeData; previous?: CanvasNodeData; visible: boolean; preview: boolean; ready: boolean; failed: boolean; dimensions?: { width: number; height: number } }>({ current: node, visible: false, preview: false, ready: false, failed: false });
    if (detailMediaIdentity(frames.current) !== identity) {
        const retained = frames.visible && (!frames.failed || frames.preview) ? frames.current : frames.previous;
        setFrames({ current: node, previous: retained && detailMediaIdentity(retained) !== identity ? retained : undefined, visible: false, preview: false, ready: false, failed: false });
    }
    useEffect(() => { pauseOtherCanvasMedia(); }, [identity]);
    useEffect(() => {
        // Retire only after a usable target appears and the crossfade finishes.
        if (!(frames.ready || frames.preview) || !frames.previous) return;
        const timer = window.setTimeout(() => setFrames(state => detailMediaIdentity(state.current) === identity ? { ...state, previous: undefined } : state), 180);
        return () => clearTimeout(timer);
    }, [identity, frames.ready, frames.preview, frames.previous]);
    const report = useCallback((key: string, status: "preview" | "ready" | "loading" | "error", dimensions?: { width: number; height: number }) => {
        if (key !== identity) return;
        setFrames(state => {
            if (detailMediaIdentity(state.current) !== key) return state;
            if (status === "preview") return state.preview ? state : { ...state, visible: true, preview: true };
            return { ...state, visible: state.visible || status === "ready" || status === "error", ready: status === "ready", failed: status === "error", dimensions };
        });
        if (status !== "loading") onReady();
    }, [identity, onReady]);
    useEffect(() => {
        // Never replace original dimensions with the smaller derivative's size.
        const knownSize = Number(frames.current.metadata?.naturalWidth) > 0 && Number(frames.current.metadata?.naturalHeight) > 0;
        const usable = frames.ready || frames.preview && knownSize;
        if (detailMediaIdentity(frames.current) === identity && (usable || frames.failed)) onPrepared?.(frames.current, usable ? "ready" : "error", frames.ready ? frames.dimensions : undefined);
    }, [identity, frames.current, frames.ready, frames.preview, frames.failed, frames.dimensions, onPrepared]);
    const waitingForTarget = Boolean(pending && node.metadata?.generationHistoryRecordId !== pending);
    return <div className="relative size-full" data-detail-ready={frames.ready} data-history-switching={Boolean(pending) || !frames.visible || undefined}>
        {[frames.previous, frames.current].filter((frame): frame is CanvasNodeData => Boolean(frame)).map(frame => {
            const key = detailMediaIdentity(frame);
            const current = key === identity;
            return <div key={key} inert={!current || Boolean(pending) || !frames.ready && !frames.failed} data-detail-frame={key} data-detail-current={current} data-frame-visible={current && frames.visible} className="canvas-history-media-layer absolute inset-0"
                style={{ opacity: current ? frames.visible ? 1 : 0 : frames.visible ? 0 : 1, filter: !current || waitingForTarget ? "blur(4px)" : undefined, pointerEvents: current && frames.ready && !pending ? "auto" : frames.failed && current ? "auto" : "none" }}>
                <DetailFrame node={frame} scope={scope} identity={key} report={report} active={current && !pending} />
            </div>;
        })}
    </div>;
}

function DetailFrame({ node, scope, identity, report, active }: {
    node: CanvasNodeData; scope: string; identity: string; report: (key: string, status: "preview" | "ready" | "loading" | "error", dimensions?: { width: number; height: number }) => void;
    active: boolean;
}) {
    const isGif = node.type === 'image' && node.metadata?.mimeType === 'image/gif';
    const original = useCanvasOriginalNode(isGif ? null : node, scope);
    const kind = node.type === "video" ? "video" : node.type === "audio" ? "audio" : "image";
    const preview = useCanvasMediaPreview({ scope, kind: kind === "video" ? "video" : "image", storageKey: node.metadata?.storageKey, fallback: node.metadata?.content, previewKey: node.metadata?.generationHistoryRecordId, tier: 1600 }, kind === "image", false, undefined, false, { previewOnly: true });
    const onStatus = useCallback((status: "ready" | "loading" | "error", dimensions?: { width: number; height: number }) => report(identity, status, dimensions), [identity, report]);
    const [previewReady, setPreviewReady] = useState(false);
    const onPreviewReady = useCallback(() => setPreviewReady(true), []);
    useEffect(() => { if (previewReady) report(identity, "preview"); }, [identity, previewReady, report]);
    // A retained element may become current again without another load event.
    const [status, setStatus] = useState<{ value: "ready" | "loading" | "error"; dimensions?: { width: number; height: number } }>({ value: "loading" });
    const rememberStatus = useCallback((value: "ready" | "loading" | "error", dimensions?: { width: number; height: number }) => setStatus({ value, dimensions }), []);
    useEffect(() => onStatus(status.value, status.dimensions), [onStatus, status]);
    if (isGif) return <CanvasGifImage node={node} scope={scope} mode="controls" suspended={!active}
        cover={preview.tierReady ? preview.url : undefined} onPreviewReady={onPreviewReady} onStatus={rememberStatus} />;
    return <CanvasMediaPreview embedded paused progressive={kind === "image"} kind={kind} url={original.node?.metadata?.content} title={node.title}
        previewUrl={preview.tierReady ? preview.url : undefined} onPreviewReady={onPreviewReady}
        loading={!original.node?.metadata?.content && !original.error} error={original.error} onRetry={original.retry} onClose={() => undefined} onStatus={rememberStatus} />;
}
