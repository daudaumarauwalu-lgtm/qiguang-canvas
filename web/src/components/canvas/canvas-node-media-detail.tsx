import { animateCanvasMediaEnter, animateCanvasMediaExit } from "./canvas-media-motion";
import type { CanvasPreviewOrigin } from "./canvas-media-motion";
export type { CanvasPreviewOrigin } from "./canvas-media-motion";
import type { CanvasHistoryMediaDimensions } from "@/pages/canvas/canvas-history-media";
import { applyNodeHistoryResult } from "@/lib/canvas/canvas-node-history";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { modelOptionName, useEffectiveConfig } from "@/stores/use-config-store";
import { matchRemoteModel } from "@/services/platform-model-directory";
import { useCanvasHistorySelection } from "./use-canvas-history-selection";
import type { CanvasMediaOperations } from "@/pages/canvas/canvas-media-operation";
import { Modal } from "antd";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, Download, Music2, Plus } from "lucide-react";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCopyText } from "@/hooks/use-copy-text";
import { useCanvasNodeHistoryResults } from "./use-canvas-node-history-results";
import { HistoryMediaThumbnail, isSelectedHistoryRecord } from "./canvas-node-history";
import { CanvasDetailMedia, detailMediaIdentity } from "./canvas-detail-media";
import { pauseOtherCanvasMedia } from "./canvas-preview-policy";
import { selectedCanvasGenerationCardView } from "@/lib/canvas/canvas-generation-cards";

type Props = {
    mediaOperations?: CanvasMediaOperations;
    projectId: string; node: CanvasNodeData; displayNode?: CanvasNodeData; mediaScope: string; origin?: CanvasPreviewOrigin;
    onClose: () => void;
    onSelect: (nodeId: string, record: GenerationHistoryRecord, url: string, prepareDisplay: (record: GenerationHistoryRecord, signal: AbortSignal) => Promise<CanvasHistoryMediaDimensions | null>) => void;
    onDownload: (node: CanvasNodeData) => void;
    onSaveAsset: (node: CanvasNodeData) => void;
};

// This shell owns only presentation. Selecting a result goes through the page's
// existing history command; stores remain the sole authority for media/history.
export function CanvasNodeMediaDetail({ projectId, node, displayNode = node, mediaScope, origin, onClose, onSelect, onDownload, onSaveAsset, mediaOperations }: Props) {
    const cloudProjectId = useCanvasStore(state => state.projects.find(project => project.id === projectId)?.cloud?.cloudProjectId);
    const history = useCanvasNodeHistoryResults(projectId, node, cloudProjectId);
    const selected = history.results.find(record => record.id === displayNode.metadata?.generationHistoryRecordId)
        || history.results.find(record => isSelectedHistoryRecord(displayNode, record));
    const pendingSelection = useCanvasHistorySelection(mediaOperations, node.id);
    const details = history.results.find(record => record.id === pendingSelection) || selected;
    const config = useEffectiveConfig();
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const model = matchRemoteModel(directory.models, details?.model);
    const modelName = model?.displayName || model?.model || (details?.model && !/^c[a-z0-9]{24,}$/i.test(details.model) ? modelOptionName(details.model) : directory.status === "loading" ? "读取中…" : "未记录名称");
    useEffect(() => () => mediaOperations?.cancelSelection(node.id, "preview-unmounted"), [mediaOperations, node.id]);
    const [selectionError, setSelectionError] = useState("");
    const [candidate, setCandidate] = useState<CanvasNodeData>();
    const preparation = useRef<{ identity: string; finish: (error?: Error, dimensions?: CanvasHistoryMediaDimensions) => void } | undefined>(undefined);
    useEffect(() => () => preparation.current?.finish(new DOMException("preview-unmounted", "AbortError")), []);
    const prepareDisplay = (record: GenerationHistoryRecord, signal: AbortSignal) => new Promise<CanvasHistoryMediaDimensions | null>((resolve, reject) => {
        const target = applyNodeHistoryResult(node, record, record.fallbackUrl || "");
        const identity = detailMediaIdentity(target);
        const abort = () => finish(new DOMException("selection-cancelled", "AbortError"));
        const finish = (error?: Error, dimensions?: CanvasHistoryMediaDimensions) => {
            signal.removeEventListener("abort", abort);
            if (preparation.current?.finish !== finish) return;
            preparation.current = undefined;
            if (error) { setCandidate(undefined); if (error.name !== "AbortError") setSelectionError("目标预览暂时无法读取，已保留原结果，请再次点击重试"); reject(error); }
            else resolve(dimensions || null); // Keep this element alive through the document commit.
        };
        preparation.current?.finish(new DOMException("superseded", "AbortError"));
        preparation.current = { identity, finish };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) { abort(); return; }
        setSelectionError("");
        setCandidate(target);
    });
    const prepared = useCallback((target: CanvasNodeData, status: "ready" | "error", dimensions?: CanvasHistoryMediaDimensions) => {
        if (preparation.current?.identity === detailMediaIdentity(target)) preparation.current.finish(status === "error" ? new Error("MEDIA_DISPLAY_FAILED") : undefined, dimensions);
    }, []);
    useEffect(() => {
        if (candidate && detailMediaIdentity(candidate) === detailMediaIdentity(node)) setCandidate(undefined);
    }, [node, candidate]);
    const kind = node.type === "video" ? "video" : node.type === "audio" ? "audio" : "image";
    const sourceIdentity = detailMediaIdentity(displayNode);
    const mediaTask = node.type === "video" || node.type === "image" ? selectedCanvasGenerationCardView(node)?.card : undefined;
    const originalPending = Boolean(mediaTask);
    const durableActionsDisabled = originalPending || node.type === "video" && !node.metadata?.storageKey && !node.metadata?.content;
    const downloadDisabled = Boolean(mediaTask?.failureStage) || durableActionsDisabled && !(displayNode !== node && displayNode.metadata?.content);
    const currentIdentity = useRef(sourceIdentity);
    currentIdentity.current = sourceIdentity;
    const prompt = details?.prompt || "";
    const copy = useCopyText();
    const [copied, setCopied] = useState(false);
    useEffect(() => { setCopied(false); }, [sourceIdentity]);
    useEffect(() => { if (!copied) return; const timer = window.setTimeout(() => setCopied(false), 2000); return () => clearTimeout(timer); }, [copied]);
    const shellRef = useRef<HTMLDivElement>(null);
    const mediaRef = useRef<HTMLDivElement>(null);
    const overlayRef = useRef<HTMLDivElement>(null);
    const [entering, setEntering] = useState(true);
    const [displayReady, setDisplayReady] = useState(false);
    const [overlayRemoved, setOverlayRemoved] = useState(false);
    const markDisplayReady = useCallback(() => setDisplayReady(true), []);
    useEffect(() => {
        if (entering || !displayReady) return;
        const timer = window.setTimeout(() => setOverlayRemoved(true), 180);
        return () => clearTimeout(timer);
    }, [entering, displayReady]);
    const [closing, setClosing] = useState(false);
    const animationRef = useRef<Animation | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    // Fixed row height enables cheap virtualization: at most four thumbnail
    // readers are mounted, regardless of how many history pages are cached.
    const rowHeight = 88;
    const first = Math.floor(scrollTop / rowHeight);
    const visible = history.results.slice(first, first + 4);
    const positioned = useRef(false);
    useEffect(() => {
        if (positioned.current || !selected || !scrollRef.current) return;
        const index = history.results.findIndex(record => record.id === selected.id);
        if (index < 0) return;
        positioned.current = true;
        scrollRef.current.scrollTop = Math.max(0, index - 1) * rowHeight;
        setScrollTop(scrollRef.current.scrollTop);
    }, [selected, history.results]);
    const more = () => {
        if (!history.accountId || !cloudProjectId || history.cloudHistory?.status === "loading") return;
        void history.loadNodeHistory(history.accountId, cloudProjectId, node.id, { append: Boolean(history.cloudHistory?.nextCursor) }).catch(() => undefined);
    };
    useLayoutEffect(() => {
        pauseOtherCanvasMedia();
        const media = mediaRef.current;
        const overlay = overlayRef.current;
        if (!media || !overlay) { setEntering(false); return; }
        const bounds = media.getBoundingClientRect();
        const width = selected?.width || node.metadata?.naturalWidth || node.width;
        const height = selected?.height || node.metadata?.naturalHeight || node.height;
        const factor = Math.min(bounds.width / width, bounds.height / height);
        if (kind !== "audio" && Number.isFinite(factor) && factor > 0) {
            Object.assign(overlay.style, { inset: "auto", left: `${(bounds.width - width * factor) / 2}px`, top: `${(bounds.height - height * factor) / 2}px`, width: `${width * factor}px`, height: `${height * factor}px` });
        }
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const animation = animateCanvasMediaEnter(overlay, origin);
        const background = shellRef.current?.animate([{ backgroundColor: "rgba(0,0,0,0)" }, { backgroundColor: "#000" }], { duration: reduced ? 120 : 320, fill: "both" });
        animationRef.current = animation;
        void animation.finished.then(() => setEntering(false), () => undefined);
        return () => { animation.cancel(); background?.cancel(); animationRef.current?.cancel(); };
    }, []);
    const close = () => {
        if (closing) return;
        mediaOperations?.cancelSelection(node.id, "preview-closed");
        setClosing(true); pauseOtherCanvasMedia(); animationRef.current?.cancel();
        const media = mediaRef.current;
        if (!media) { onClose(); return; }
        const animation = animateCanvasMediaExit(media, node.id);
        animationRef.current = animation;
        void animation.finished.then(onClose, () => undefined);
    };
    const originalWidth = details?.width || (!pendingSelection ? node.metadata?.naturalWidth : undefined);
    const originalHeight = details?.height || (!pendingSelection ? node.metadata?.naturalHeight : undefined);
    const dimensions = originalWidth && originalHeight ? `${originalWidth} × ${originalHeight}` : "未记录";
    const duration = details?.durationMs ?? (!pendingSelection ? node.metadata?.durationMs : undefined);
    return <Modal open footer={null} title={null} closable={false} onCancel={close} width="100vw" transitionName="" maskTransitionName="" destroyOnHidden
        styles={{ container: { padding: 0, borderRadius: 0, background: "transparent", color: "#ddd", height: "100dvh", overflow: "auto" }, body: { height: "100%" } }}
        style={{ top: 0, maxWidth: "100vw", margin: 0, paddingBottom: 0 }}>
        <div ref={shellRef} data-canvas-media-detail className="relative min-h-full bg-black px-5 pb-8 pt-20 text-neutral-300 md:px-12" onWheel={event => event.stopPropagation()} onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }}>
            <button aria-label="返回画布" onClick={close} className="absolute left-5 top-5 grid size-11 place-items-center rounded-full bg-white/10 hover:bg-white/20"><ArrowLeft className="size-5" /></button>
            <div data-detail-layout className="grid w-full grid-cols-[minmax(0,1fr)_80px] gap-3 lg:grid-cols-[minmax(0,1fr)_88px_minmax(220px,18vw)_200px]">
                <div className="min-w-0">
                    <div ref={mediaRef} data-detail-media className="relative h-[min(66vh,800px)] origin-top-left">
                        <div className="size-full" style={{ opacity: entering ? 0 : 1 }}><CanvasDetailMedia node={candidate || displayNode} scope={mediaScope} pending={pendingSelection} onReady={markDisplayReady} onPrepared={prepared} /></div>
                        {!overlayRemoved ? <div className="pointer-events-none absolute inset-0 transition-opacity duration-160" style={{ opacity: !entering && displayReady ? 0 : 1 }}>
                            <div ref={overlayRef} data-detail-animation data-animating={entering} className="absolute inset-0 origin-top-left">{origin?.poster ? <img src={origin.poster} alt="" className="size-full object-contain" /> : <div className="grid size-full place-items-center bg-neutral-950">{kind === "audio" ? <Music2 className="size-12" /> : <span>正在读取原件…</span>}</div>}</div>
                        </div> : null}
                    </div>

                </div>
                <aside data-detail-history className="min-w-0" style={{ opacity: entering || closing ? 0 : 1, transition: "opacity 180ms" }}>
                    <div className="mb-3 text-center text-xs text-neutral-500">{selected ? history.results.indexOf(selected) + 1 : "—"} / {history.results.length}{history.cloudHistory?.nextCursor ? "+" : ""}</div>
                    <div ref={scrollRef} aria-label="历史结果" className="canvas-detail-history-scroll overflow-y-auto overscroll-contain" style={{ height: Math.min(4, Math.max(1, history.results.length)) * rowHeight }} onScroll={event => {
                        const root = event.currentTarget; setScrollTop(root.scrollTop);
                        if (root.scrollTop + root.clientHeight >= root.scrollHeight - rowHeight && history.cloudHistory?.nextCursor) more();
                    }}>
                        <div className="relative" style={{ height: history.results.length * rowHeight }}>
                            {visible.map((record, offset) => <div key={record.id} style={{ position: "absolute", top: (first + offset) * rowHeight, height: rowHeight, width: "100%" }}>
                                <button data-detail-history-result={record.id} aria-label={`预览结果：${record.title}`} aria-pressed={selected?.id === record.id} aria-busy={pendingSelection === record.id} data-pending={pendingSelection === record.id || undefined} disabled={closing} className={`relative h-[80px] w-full overflow-hidden rounded border-2 ${pendingSelection === record.id ? "border-white border-dashed" : selected?.id === record.id ? "border-white" : "border-transparent"}`} onClick={() => { if (pendingSelection === record.id || !pendingSelection && selected?.id === record.id) return; pauseOtherCanvasMedia(); onSelect(node.id, record, record.fallbackUrl?.startsWith("blob:") && record.storageKey ? "" : record.fallbackUrl || "", prepareDisplay); }}>
                                    {record.kind === "audio" ? <span className="flex h-full flex-col items-center justify-center gap-1 text-[10px]"><Music2 className="size-5" /><span className="w-full truncate">{record.title}</span><span>{formatDuration(record.durationMs)}</span></span> : <HistoryMediaThumbnail record={record} mediaScope={mediaScope} />}
                                    {pendingSelection === record.id ? <span className="absolute inset-x-0 bottom-0 bg-black/70 text-[10px] text-white">正在读取…</span> : null}
                                </button>
                            </div>)}
                        </div>
                    </div>
                    {pendingSelection ? <p role="status" className="mt-2 text-xs text-neutral-400">正在切换，完成后可下载或加入资产</p> : null}
                    {selectionError ? <p role="alert" className="mt-2 text-xs text-neutral-400">{selectionError}</p> : null}
                    {history.cloudHistory?.status === "error" || history.cloudHistory?.nextCursor ? <button className="mt-2 w-full text-xs text-neutral-400" disabled={history.cloudHistory?.status === "loading"} onClick={more}>{history.cloudHistory?.status === "error" ? "读取失败，重试" : history.cloudHistory?.status === "loading" ? "读取中…" : "更多记录"}</button> : null}
                </aside>
                    <section data-detail-prompt aria-label="素材提示词" className="col-span-2 flex max-h-[min(66vh,800px)] min-w-0 flex-col lg:col-span-1" style={{ opacity: entering || closing ? 0 : 1, transition: "opacity 180ms" }}>
                        <div className="mb-3 flex shrink-0 items-center gap-2 text-sm text-neutral-500">提示词<button aria-label={copied ? "已复制提示词" : "复制提示词"} disabled={!prompt || Boolean(pendingSelection)} onClick={() => { void copy(prompt).then(ok => { if (currentIdentity.current === sourceIdentity) setCopied(ok); }); }} className="p-1 disabled:opacity-30">{copied ? <Check className="size-4 text-green-500" /> : <Copy className="size-4" />}</button></div>
                        <p className="canvas-detail-history-scroll overflow-y-auto overscroll-contain whitespace-pre-wrap break-words pr-2 text-sm leading-7">{prompt || "未记录提示词"}</p>
                    </section>
                <aside data-detail-parameters className="col-span-2 min-w-0 space-y-6 text-sm lg:col-span-1" style={{ opacity: entering || closing ? 0 : 1, transition: "opacity 180ms" }}>
                    {kind !== "audio" ? <Detail label="分辨率" value={dimensions} /> : null}
                    <Detail label="模型" value={details?.model ? modelName : "未记录"} />
                    <Detail label="日期" value={details?.createdAt ? new Date(details.createdAt).toLocaleDateString() : "未记录"} />
                    {kind !== "image" ? <Detail label="时长" value={formatDuration(duration)} /> : null}
                    <div className="flex flex-wrap gap-2 pt-2">
                        <button className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-white/10 hover:text-white active:bg-white/20 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60" disabled={downloadDisabled || Boolean(pendingSelection) || closing} onClick={() => onDownload(node)}><Download className="size-4" />下载</button>
                        <button className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-white/10 hover:text-white active:bg-white/20 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60" disabled={durableActionsDisabled || Boolean(pendingSelection) || closing} onClick={() => onSaveAsset(node)}><Plus className="size-4" />加入资产</button>
                    </div>
                    {mediaTask?.failureStage === "saving" ? <p className="text-xs text-neutral-400">原件保存失败，暂时无法下载或加入资产</p> : null}
                </aside>
            </div>
        </div>
    </Modal>;
}

function Detail({ label, value }: { label: string; value: string }) {
    return <div><div className="mb-2 text-xs text-neutral-500">{label}</div><div className="break-words">{value}</div></div>;
}
function formatDuration(milliseconds?: number) {
    if (milliseconds === undefined || !Number.isFinite(milliseconds)) return "未记录";
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
