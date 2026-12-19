import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { AlertCircle, LoaderCircle, PauseCircle, RefreshCw, Trash2 } from "lucide-react";

import { canvasGenerationProgress, canvasGenerationStatusTiming, type CanvasGenerationTaskFacts } from "@/lib/canvas/canvas-generation-cards";
import { getCanvasGenerationProgress, subscribeCanvasGenerationProgress } from "@/lib/canvas/canvas-generation-progress";
import { canvasThemes } from "@/lib/canvas-theme";
import { isSubmissionUnknownRefundNotice } from "@/services/api/platform-generation-request";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasGenerationCard, CanvasNodeImage } from "@/types/canvas";
import { useCanvasEditorAccess } from "./canvas-editor-access";

type Props = {
    card: CanvasGenerationCard;
    observing: boolean;
    task?: CanvasGenerationTaskFacts;
    failedImage?: CanvasNodeImage;
    retryMode?: "query-original" | "regenerate";
    onRetry?: () => void;
    onDelete?: () => void;
    audioPreviewPending?: boolean;
    panoramaPreviewPending?: boolean;
};

/** A self-contained live task display so its seconds counter never rerenders the canvas node. */
export function CanvasGenerationStatus({ card, observing, task, failedImage, retryMode, onRetry, onDelete, audioPreviewPending = false, panoramaPreviewPending = false }: Props) {
    const { cloudEditable } = useCanvasEditorAccess();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const rootRef = useRef<HTMLDivElement>(null);
    const visible = useElementVisibility(rootRef);
    const documentVisible = useDocumentVisibility();
    const [now, setNow] = useState(() => Date.now());
    const subscribe = useCallback((listener: () => void) => subscribeCanvasGenerationProgress(card.id, listener), [card.id]);
    const getSnapshot = useCallback(() => getCanvasGenerationProgress(card.id), [card.id]);
    const observedProgress = useSyncExternalStore(
        subscribe,
        getSnapshot,
        () => undefined,
    );
    // A lost editor session stops this browser's observation, not the server
    // task. Do not keep counting a request the page has already aborted.
    const timing = canvasGenerationStatusTiming(card, observing && cloudEditable, now, observedProgress, task);
    const { runtime, running, paused, observationPaused, connecting, completed, delivering, unconfirmed, failed } = timing;

    useEffect(() => {
        if (!running || completed || !visible || !documentVisible) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [completed, documentVisible, running, visible]);

    const progress = running && runtime ? canvasGenerationProgress(runtime, card.kind) : undefined;
    const elapsed = timing.elapsedMs === undefined ? undefined : formatElapsed(timing.elapsedMs);
    const error = card.error || "生成失败，请稍后再试";
    const failedOrdinal = failedImage?.generationResultOrdinal;
    const title = card.failureStage === "saving" ? "视频保存失败" : unconfirmed ? "提交未确认" : failed ? "生成失败" : connecting ? "正在连接生成任务" : observationPaused ? "查询已暂停" : delivering ? "结果已生成" : running ? "生成中" : paused ? "任务暂时暂停" : failedImage ? `第${failedOrdinal === undefined ? 1 : failedOrdinal + 1}个结果失败` : "生成失败";
    const detail = unconfirmed ? "本次提交未收到模型确认，请查询原任务核对结果。" : connecting ? "正在同步原任务状态，无需重复提交。" : observationPaused ? completed ? "结果已生成，请继续查询以恢复结果。" : "当前查询已停止，可继续查询原任务。" : paused ? (card.error || (task?.id === card.taskId ? task?.error : undefined) || "任务仍在保留，等待恢复") : failedImage?.errorDetails || error;
    const isCardFailed = Boolean(failedImage || failed || card.status === "error");
    const canShowRetry = Boolean(onRetry && !isSubmissionUnknownRefundNotice(detail));
    const showActions = Boolean(isCardFailed && !running && !connecting && !paused && !unconfirmed && (canShowRetry || onDelete));

    return (
        <div
            ref={rootRef}
            role={card.status === "error" ? "alert" : "status"}
            aria-live="polite"
            data-canvas-generation-card-overlay={card.id}
            data-generation-card-status={unconfirmed ? "paused" : failed ? "error" : connecting ? "connecting" : observationPaused ? "paused" : card.status}
            data-generation-card-stage={unconfirmed || failed ? undefined : runtime?.stage}
            className={audioPreviewPending ? "pointer-events-none absolute inset-x-3 top-2 z-[55] text-center text-xs" : "pointer-events-none absolute inset-0 z-[55] flex flex-col items-center justify-center gap-3 rounded-[inherit] px-5 text-center"}
            style={{ background: audioPreviewPending ? undefined : `color-mix(in srgb, ${theme.canvas.background} 86%, transparent)`, color: theme.node.text }}
        >
            {panoramaPreviewPending ? <span>全景图已生成，正在加载</span> : audioPreviewPending ? <span>音频已生成，等待播放就绪</span> : <>
            <div
                data-batch-image-error={failedImage?.id}
                className={isCardFailed && !running && !connecting && !paused && !unconfirmed ? "pointer-events-auto flex max-h-full max-w-full flex-col items-center gap-3 overflow-hidden py-3" : "contents"}
                onMouseDown={showActions || isCardFailed ? (event) => event.stopPropagation() : undefined}
                onPointerDown={showActions || isCardFailed ? (event) => event.stopPropagation() : undefined}
            >
                <div className="flex shrink-0 items-center gap-2 text-sm font-medium">
                    {running || connecting ? <LoaderCircle className={`size-4 ${visible && documentVisible ? "animate-spin" : ""}`} style={{ color: theme.node.activeStroke }} /> : paused ? <PauseCircle className="size-4" /> : <AlertCircle className="size-4 text-red-400" />}
                    <span>{title}{running && !delivering ? progress && !progress.estimated ? ` ${progress.percent}%…` : "…" : ""}</span>
                </div>
                <div className={isCardFailed && !running && !connecting && !paused && !unconfirmed ? "thin-scrollbar max-h-[55%] max-w-full select-text overflow-y-auto break-words px-1 text-xs leading-5 opacity-75" : "max-w-full text-xs leading-5 opacity-70"}>{running ? completed ? "正在恢复并保存原任务结果" : progress?.label : detail}</div>
                {elapsed === undefined ? null : <div className="shrink-0 text-[11px] tabular-nums opacity-55">{timing.elapsedLabel} {elapsed}</div>}
                {showActions ? (
                    <div className="flex shrink-0 items-center gap-2">
                        {canShowRetry ? <button type="button" className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => { event.stopPropagation(); onRetry?.(); }}><RefreshCw className="size-3.5" />{retryMode === "query-original" ? "重新检查并保存" : "重新生成"}</button> : null}
                        {onDelete ? <button type="button" className="grid size-8 cursor-pointer place-items-center rounded-lg border transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} aria-label="删除" title="删除" onClick={(event) => { event.stopPropagation(); onDelete(); }}><Trash2 className="size-3.5" /></button> : null}
                    </div>
                ) : null}
            </div>
            {running && progress && !progress.estimated ? (
                <div className="h-1.5 w-36 overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                    <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${progress?.percent ?? 0}%`, background: theme.node.activeStroke }} />
                </div>
            ) : null}
            </>}
        </div>
    );
}

function useDocumentVisibility() {
    const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
    useEffect(() => {
        const update = () => setVisible(document.visibilityState !== "hidden");
        document.addEventListener("visibilitychange", update);
        return () => document.removeEventListener("visibilitychange", update);
    }, []);
    return visible;
}

function useElementVisibility(ref: RefObject<Element | null>) {
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        if (typeof IntersectionObserver === "undefined") {
            setVisible(true);
            return;
        }
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.01 });
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);
    return visible;
}

function formatElapsed(milliseconds: number) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const minutes = Math.floor(seconds / 60);
    return minutes ? `${minutes}分${String(seconds % 60).padStart(2, "0")}秒` : `${seconds}秒`;
}
