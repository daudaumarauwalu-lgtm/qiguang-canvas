import { memo, useCallback, useEffect, useMemo, useState, useRef } from "react";
import { canvasPreviewTier } from "./canvas-preview-policy";
import { CanvasNode, type CanvasNodeProps } from "./canvas-node";
import { useCanvasMediaPreview } from "./use-canvas-media-preview";
import { canvasGenerationCardOwnsImageTask, canvasImageTaskOwnsPrimarySelection, selectedCanvasGenerationCardView, selectedCanvasPanoramaResultCard } from "@/lib/canvas/canvas-generation-cards";
import { useCanvasHistorySelection } from "./use-canvas-history-selection";
import type { CanvasMediaOperations } from "@/pages/canvas/canvas-media-operation";
import { CanvasOutlineNode } from "./canvas-outline-node";
import { canvasMediaResultIdentity, canvasMediaResultTaskId, canvasTaskMediaDisplayNode, canvasTaskResultOwnsDisplay, resolveCanvasTaskMediaPreview, type CanvasTransientTaskMedia } from "./canvas-task-media-preview";
import { resolveCanvasTaskImagePreview, type CanvasTransientTaskImage } from "@/lib/canvas/canvas-task-image-preview";

export type { CanvasTransientTaskImage } from "@/lib/canvas/canvas-task-image-preview";
type DisplayProps = CanvasNodeProps & { mediaOperations?: CanvasMediaOperations; outline?: boolean; mediaScope: string; transientImages?: readonly CanvasTransientTaskImage[]; transientMedia?: CanvasTransientTaskMedia; onTransientHandoff?: (nodeId: string, image: CanvasTransientTaskImage) => void };

// Display values never enter the document or its edit history. This wrapper is
// mounted only for strictly visible nodes; each temporary URL has one owner.
export const CanvasDisplayNode = memo(function CanvasDisplayNode(props: DisplayProps) {
    if (props.outline) return <CanvasOutlineNode {...props} />;
    return <CanvasDisplayNodeContent {...props} />;
});

const CanvasDisplayNodeContent = memo(function CanvasDisplayNodeContent(props: DisplayProps) {
    const { outline: _outline, transientImages, transientMedia, onTransientHandoff, mediaOperations, ...nodeProps } = props;
    const { data, contentEnabled, mediaScope } = nodeProps;
    const pendingSelection = useCanvasHistorySelection(mediaOperations, data.id);
    const image = data.type === "image" || data.type === "panorama:viewer" || data.type === "scene-plan";
    const panorama = data.type === "panorama:viewer";
    const video = data.type === "video";
    const metadata = data.metadata;
    const [display, setDisplay] = useState<{ identity: string; state: "ready" | "error" }>();
    const readyMediaIdentity = display?.state === "ready" ? display.identity : undefined;
    const incomingMediaIdentity = transientMedia ? `${mediaScope}:${data.type}:${canvasMediaResultIdentity(transientMedia.taskId)}` : undefined;
    const mediaPreview = resolveCanvasTaskMediaPreview(data, transientMedia, mediaScope, incomingMediaIdentity === readyMediaIdentity ? transientMedia?.taskId : undefined);
    const mediaResultIdentity = canvasMediaResultIdentity(mediaPreview?.taskId, 0, metadata?.generationHistoryRecordId);
    const videoCard = video ? selectedCanvasGenerationCardView(data)?.card : undefined;
    const videoPreview = video ? mediaPreview : undefined;
    const selectedCard = image ? selectedCanvasGenerationCardView(data)?.card : undefined;
    const archivedPanorama = panorama && !selectedCard ? selectedCanvasPanoramaResultCard(data) : undefined;
    const primaryById = metadata?.images?.find((item) => item.id === metadata.primaryImageId);
    const topLevelSource = Boolean(metadata?.storageKey || metadata?.content);
    const primaryBySource = topLevelSource ? metadata?.images?.find((item) => metadata?.storageKey ? item.storageKey === metadata.storageKey : item.content === metadata?.content) : undefined;
    // History selection clears primaryImageId but intentionally keeps batch slots.
    // Regeneration preserves the previous top-level media until durable delivery.
    // Only the selected task card may preload its new slot over that old source;
    // CanvasNode decides whether the prepared pixels are currently visible.
    const currentTaskPrimary = metadata?.imageTaskId && canvasImageTaskOwnsPrimarySelection(metadata, metadata.imageTaskId)
        ? metadata.images?.find(item => item.generationTaskId === metadata.imageTaskId) : undefined;
    const restoredPreview = !metadata?.images?.length ? resolveCanvasTaskImagePreview(data, transientImages, mediaScope) : undefined;
    const candidate = primaryById || currentTaskPrimary || (topLevelSource ? primaryBySource : metadata?.images?.[0])
        || (restoredPreview ? { id: restoredPreview.slotId, generationTaskId: restoredPreview.taskId, generationResultOrdinal: restoredPreview.resultOrdinal, status: "loading" as const, storageKey: undefined, content: undefined, generationHistoryRecordId: undefined } : undefined);
    const candidateTaskId = image ? candidate?.generationTaskId : undefined;
    const candidateOrdinal = image ? candidate?.generationResultOrdinal : undefined;
    const candidateTaskIdentity = candidateTaskId && Number.isSafeInteger(candidateOrdinal) && candidateOrdinal! >= 0 ? `${mediaScope}:image-task:${candidateTaskId}:${candidateOrdinal}` : undefined;
    const candidateTransient = candidateTaskIdentity ? transientImages?.find(item => item.scope === mediaScope && item.taskId === candidateTaskId && item.resultOrdinal === candidateOrdinal && item.slotId === candidate?.id && item.runId === metadata?.generationRunId) : undefined;
    const selectedCardOwnsCurrentRun = Boolean(selectedCard && (selectedCard.id === metadata?.generationRunId || selectedCard.taskId && selectedCard.taskId === metadata?.imageTaskId));
    const incomingReady = Boolean(candidateTaskId && candidateTaskId === metadata?.imageTaskId && (candidateTransient || candidate?.storageKey || candidate?.content));
    const preservePrevious = Boolean(topLevelSource && selectedCardOwnsCurrentRun && !incomingReady);
    const primary = preservePrevious ? primaryBySource : candidate;
    const imageResultIdentity = image ? canvasMediaResultIdentity(Number.isSafeInteger(primary?.generationResultOrdinal) ? primary?.generationTaskId : undefined,
        primary?.generationResultOrdinal, primary?.generationHistoryRecordId || metadata?.generationHistoryRecordId) : undefined;
    const taskId = image ? canvasMediaResultTaskId(imageResultIdentity) : undefined;
    const actualResultIdentity = image ? imageResultIdentity : mediaResultIdentity;
    const mediaIdentity = actualResultIdentity ? `${mediaScope}:${data.type}:${actualResultIdentity}` : undefined;
    // An overview thumbnail cannot acknowledge a newly mounted interactive viewer.
    const displayKey = panorama && mediaIdentity ? `${mediaIdentity}:${contentEnabled ? "viewer" : "thumbnail"}` : mediaIdentity;
    const activeMediaIdentity = useRef(displayKey);
    activeMediaIdentity.current = displayKey;
    const onDisplayState = useCallback((state: "loading" | "ready" | "error") => {
        if (!displayKey || activeMediaIdentity.current !== displayKey) return;
        setDisplay(previous => state === "loading" ? undefined :
            previous?.identity === displayKey && previous.state === state ? previous : { identity: displayKey, state });
    }, [displayKey]);
    const onMediaReady = useCallback((ready: boolean) => onDisplayState(ready ? "ready" : "loading"), [onDisplayState]);
    const mediaReady = Boolean(displayKey && readyMediaIdentity === displayKey);
    const panoramaFailed = Boolean(panorama && displayKey && display?.identity === displayKey && display.state === "error");
    const ordinal = image ? primary?.generationResultOrdinal : undefined;
    const selectedCardOwnsTask = canvasGenerationCardOwnsImageTask(selectedCard, metadata, taskId);
    const taskIdentity = taskId && Number.isSafeInteger(ordinal) && ordinal! >= 0 ? `${mediaScope}:image-task:${taskId}:${ordinal}` : undefined;
    const selectedTransient = image && taskIdentity ? transientImages?.find((item) => item.scope === mediaScope && item.taskId === taskId && item.resultOrdinal === ordinal && item.slotId === primary?.id && item.runId === data.metadata?.generationRunId) : undefined;
    const durable = image && primary?.status === "success" && Boolean(primary.storageKey || primary.content);
    const storageKey = videoPreview ? undefined : image ? preservePrevious ? metadata?.storageKey : primary ? primary.storageKey : metadata?.storageKey : video ? metadata?.storageKey : undefined;
    const fallback = videoPreview ? videoPreview.url : image ? selectedTransient && !durable ? selectedTransient.url : preservePrevious ? metadata?.content : primary ? primary.content : metadata?.content : video ? metadata?.content : undefined;
    const tierRef = useRef<320 | 1600>(320);
    tierRef.current = canvasPreviewTier(Math.max(data.width, data.height) * props.scale * Math.min(window.devicePixelRatio || 1, 2), tierRef.current);
    const source = { storageKey: selectedTransient && !durable ? undefined : storageKey, previewKey: primary?.generationHistoryRecordId || data.metadata?.generationHistoryRecordId, fallback, kind: video ? "video" as const : "image" as const, scope: mediaScope, tier: tierRef.current };
    const rawDisplayIdentity = `${mediaScope}:${storageKey || fallback || ""}:${source.previewKey || ""}`;
    const handoffDisplayRef = useRef({ nodeId: data.id, storageKey, fallback, identity: rawDisplayIdentity });
    if (
        handoffDisplayRef.current.nodeId === data.id
        && !handoffDisplayRef.current.storageKey
        && Boolean(handoffDisplayRef.current.fallback)
        && Boolean(storageKey)
        && !fallback
    ) {
        handoffDisplayRef.current = { nodeId: data.id, storageKey, fallback, identity: handoffDisplayRef.current.identity };
    } else if (
        handoffDisplayRef.current.nodeId !== data.id
        || handoffDisplayRef.current.storageKey !== storageKey
        || handoffDisplayRef.current.fallback !== fallback
    ) {
        handoffDisplayRef.current = { nodeId: data.id, storageKey, fallback, identity: rawDisplayIdentity };
    }
    const displayIdentity = handoffDisplayRef.current.identity;
    // Panorama needs more pixels for interactive viewing, but not the original.
    // This wrapper is already visibility-gated. Overview disables heavy content,
    // not the lightweight result preview or its in-flight handoff.
    // Preserved old pixels keep their OWN result identity. They must never be
    // retained under the incoming task's key while its response is unavailable.
    const continuityKey = imageResultIdentity ? `${mediaScope}:image:${imageResultIdentity}`
        : video ? mediaIdentity || displayIdentity : displayIdentity;
    const preview = useCanvasMediaPreview(source, Boolean(props.scale >= .2 && !videoCard?.failureStage && (image || video) && (!selectedCard || selectedCardOwnsTask || preservePrevious)), panorama && contentEnabled, continuityKey, contentEnabled);
    // A generated result keeps its identity when its temporary URL becomes a
    // durable source. Other history selections still use their own identity.
    const resultDisplayIdentity = continuityKey;
    const readyIdentity = useRef(resultDisplayIdentity);
    if (preview.status === "ready") readyIdentity.current = resultDisplayIdentity;
    const historySwitching = Boolean(pendingSelection || preview.url && preview.status === "loading" && readyIdentity.current !== resultDisplayIdentity);
    useEffect(() => {
        if (durable && selectedTransient && preview.tierReady) onTransientHandoff?.(data.id, selectedTransient);
    }, [data.id, durable, selectedTransient, preview.tierReady, onTransientHandoff]);
    const displayData = useMemo(() => panorama
        ? { ...data, metadata: { ...data.metadata, content: preview.url || undefined } }
        : canvasTaskMediaDisplayNode(data, mediaPreview), [data, panorama, preview.url, mediaPreview]);
    // An empty panorama provides the upload and prompt UI itself. Only wait for
    // preview pixels when this node already has an image source to display.
    const ownsDisplay = Boolean(archivedPanorama) || canvasTaskResultOwnsDisplay(data, image ? taskId : canvasMediaResultTaskId(mediaResultIdentity));
    const staticDisplayFailed = !contentEnabled && panoramaFailed;
    const retryPreview = () => { setDisplay(undefined); preview.retry(); };
    const waitingForPanoramaPreview = panorama && Boolean(source.storageKey || source.fallback) && !preview.url;
    return <CanvasNode {...nodeProps} mediaScope={mediaScope} data={displayData} contentEnabled={contentEnabled && !waitingForPanoramaPreview}
        onMediaReady={mediaIdentity ? onMediaReady : undefined} previewTier={tierRef.current}
        panoramaPreviewCard={archivedPanorama && !mediaReady ? archivedPanorama : undefined}
        onDisplayState={panorama && displayKey && (taskId || archivedPanorama) ? onDisplayState : undefined}
        panoramaDisplayFailed={panorama && ownsDisplay && !preservePrevious && (panoramaFailed || preview.status === "error" && !preview.url)}
        previewUrl={staticDisplayFailed ? undefined : preview.url}
        previewStatus={staticDisplayFailed ? "error" : preview.status}
        historySwitching={historySwitching}
        // Same-result decoded pixels survive the temporary -> durable handoff,
        // including the first delivered slot while the rest of a batch saves.
        generationPreviewAvailable={Boolean(mediaPreview || image && !preservePrevious && preview.url)}
        generationPreviewReady={ownsDisplay
            && Boolean(image ? !preservePrevious && preview.url && mediaReady : mediaReady)}
        onRetryPreview={staticDisplayFailed ? retryPreview : preview.retry} />;
});
