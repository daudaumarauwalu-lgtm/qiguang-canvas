import { getNodeSpec, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { fitCanvasNodeToMedia, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { invalidateStaleCanvasPromptDocuments } from "@/lib/canvas/canvas-prompt-document";
import type { AiConfig } from "@/stores/use-config-store";
import type { UploadedImage } from "@/services/image-storage";
import type { UploadedFile } from "@/services/file-storage";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasImageGenerationType, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeTypeId, type Position } from "@/types/canvas";

export function createCanvasNode(type: CanvasNodeTypeId, position: Position, metadata?: CanvasNodeMetadata, options: { title?: string } = {}): CanvasNodeData {
    const spec = getNodeSpec(type);
    const id = `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ratio = type === CanvasNodeType.Image ? metadata?.imageAspectRatio || metadata?.size : type === CanvasNodeType.Video ? metadata?.videoAspectRatio || metadata?.size : undefined;
    const size = ratio ? nodeSizeFromRatio(ratio, spec.width, spec.height) || spec : spec;

    return {
        id,
        type,
        title: options.title ?? spec.title,
        position: {
            x: position.x - size.width / 2,
            y: position.y - size.height / 2,
        },
        width: size.width,
        height: size.height,
        metadata: { ...spec.metadata, ...metadata },
    };
}

/** Persist the original's key, not its disposable display handle. Keep blob-only sources until stored. */
export function durableMediaContent(storageKey: string | undefined, url: string | undefined) {
    return !url || (storageKey && (url.startsWith("blob:") || url.startsWith("qiguang:"))) ? undefined : url;
}

/** Copy the displayed original only, with fresh-node geometry and no task ownership. */
export function createCanvasImageClipboardNode(source: CanvasNodeData): CanvasNodeData {
    const media = source.metadata || {};
    const node = createCanvasNode(CanvasNodeType.Image, { x: 0, y: 0 }, imageMetadata({
        storageKey: media.storageKey, url: media.content,
        width: media.naturalWidth, height: media.naturalHeight,
        bytes: media.bytes || 0, mimeType: media.mimeType || "",
    }), { title: source.title });
    return fitCanvasNodeToMedia(node, media.naturalWidth, media.naturalHeight);
}

export function imageMetadata(image: UploadedImage, fallbackUrl?: string): CanvasNodeMetadata {
    const content = durableMediaContent(image.storageKey, image.url || fallbackUrl);
    return {
        ...(content ? { content } : {}),
        ...(image.storageKey ? { storageKey: image.storageKey } : {}),
        status: "success",
        ...(image.width && image.height ? { naturalWidth: image.width, naturalHeight: image.height } : {}),
        bytes: image.bytes,
        mimeType: image.mimeType,
    };
}

export function replaceImageMetadata(metadata: CanvasNodeMetadata | undefined, image: UploadedImage, fallbackUrl?: string): CanvasNodeMetadata {
    const { content: _content, storageKey: _storageKey, naturalWidth: _naturalWidth, naturalHeight: _naturalHeight, bytes: _bytes, mimeType: _mimeType, ...rest } = metadata || {};
    return { ...rest, generationHistoryRecordId: undefined, generationHistoryDetachedIdentity: undefined, ...imageMetadata(image, fallbackUrl) };
}

export function videoMetadata(video: UploadedFile): CanvasNodeMetadata {
    const content = durableMediaContent(video.storageKey, video.url);
    return {
        ...(content ? { content } : {}),
        ...(video.storageKey ? { storageKey: video.storageKey } : {}),
        status: "success",
        ...(video.width && video.height ? { naturalWidth: video.width, naturalHeight: video.height } : {}),
        bytes: video.bytes,
        mimeType: video.mimeType || "video/mp4",
        ...(video.durationMs !== undefined ? { durationMs: video.durationMs } : {}),
    };
}

export function audioMetadata(audio: UploadedFile): CanvasNodeMetadata {
    const content = durableMediaContent(audio.storageKey, audio.url);
    return {
        ...(content ? { content } : {}),
        ...(audio.storageKey ? { storageKey: audio.storageKey } : {}),
        status: "success",
        bytes: audio.bytes,
        mimeType: audio.mimeType || "audio/mpeg",
        ...(audio.durationMs !== undefined ? { durationMs: audio.durationMs } : {}),
    };
}

export function replaceVideoMetadata(metadata: CanvasNodeMetadata | undefined, video: UploadedFile): CanvasNodeMetadata {
    return { ...withoutMediaBinding(metadata), ...videoMetadata(video) };
}

export function applyGeneratedVideoResult(item: CanvasNodeData, video: UploadedFile & { error?: string }, extra: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    // Result replacement owns geometry. The media player only reports facts
    // for display and must not create repeated document writes while loading.
    const fitted = fitCanvasNodeToMedia(item, video.width, video.height);
    return {
        ...fitted,
        metadata: {
            ...replaceVideoMetadata(fitted.metadata, video),
            ...extra,
            videoTaskId: undefined,
            videoTaskProvider: undefined,
            errorDetails: video.error,
        },
    };
}

export function replaceAudioMetadata(metadata: CanvasNodeMetadata | undefined, audio: UploadedFile): CanvasNodeMetadata {
    return { ...withoutMediaBinding(metadata), ...audioMetadata(audio) };
}

function withoutMediaBinding(metadata: CanvasNodeMetadata | undefined) {
    const { content: _content, storageKey: _storageKey, sourceVideoStorageKey: _sourceVideoStorageKey, naturalWidth: _naturalWidth, naturalHeight: _naturalHeight, bytes: _bytes, mimeType: _mimeType, durationMs: _durationMs, ...rest } = metadata || {};
    return { ...rest, generationHistoryRecordId: undefined, generationHistoryDetachedIdentity: undefined };
}

export function referenceUrl(image: ReferenceImage) {
    return image.storageKey || image.url || (!image.dataUrl.startsWith("data:") ? image.dataUrl : undefined);
}

export function buildImageGenerationMetadata(type: CanvasImageGenerationType, config: AiConfig, count: number, references: ReferenceImage[]): CanvasNodeMetadata {
    return {
        generationType: type,
        model: config.model,
        imageVariantId: config.imageVariantId,
        imageOutputFormat: config.imageOutputFormat,
        imageGifFrameCount: config.imageGifFrameCount,
        imageGifFrameDurationMs: config.imageGifFrameDurationMs,
        optionImageGifQuality: config.optionImageGifQuality,
        imageGifComplexity: config.imageGifComplexity,
        imageComplexity: config.imageComplexity,

        imageAspectRatio: config.imageAspectRatio,
        midjourneyPersonalization: config.midjourneyPersonalization ?? "",
        size: config.size,
        quality: config.quality,
        ...(config.background ? { background: config.background } : {}),
        ...(typeof config.midjourneyStylize === "number" ? { midjourneyStylize: config.midjourneyStylize } : {}),
        ...(typeof config.midjourneyWeird === "number" ? { midjourneyWeird: config.midjourneyWeird } : {}),
        ...(typeof config.midjourneyChaos === "number" ? { midjourneyChaos: config.midjourneyChaos } : {}),
        ...(typeof config.midjourneyImageWeight === "number" ? { midjourneyImageWeight: config.midjourneyImageWeight } : {}),
        count,
        references: references.map(referenceUrl).filter((url): url is string => Boolean(url)),
    };
}

export function buildAudioGenerationMetadata(config: AiConfig): CanvasNodeMetadata {
    return {
        model: config.model,
        audioVoice: config.audioVoice,
        audioFormat: config.audioFormat,
        audioSpeed: config.audioSpeed,
        audioInstructions: config.audioInstructions,
        audioLane: config.audioLane,
        audioCardId: config.audioCardId,
        audioMusicMode: config.audioMusicMode,
        audioLyrics: config.audioLyrics,
        audioSubtitleEnable: config.audioSubtitleEnable,
        audioVoiceAction: config.audioVoiceAction,
        audioVoiceSourceMode: config.audioVoiceSourceMode,
        audioVoiceSourceType: config.audioVoiceSourceType,
        audioVoiceLibraryEntryId: config.audioVoiceLibraryEntryId,
        audioCloneSampleAssetId: config.audioCloneSampleAssetId,
        audioVolume: config.audioVolume,
        audioRate: config.audioRate,
        audioPitch: config.audioPitch,
        audioLanguageHint: config.audioLanguageHint,
        audioCloneConsentConfirmed: config.audioCloneConsentConfirmed,
    };
}

export function applyNodeConfigPatch(node: CanvasNodeData, patch: Partial<CanvasNodeData["metadata"]>) {
    const safePatch = invalidateStaleCanvasPromptDocuments(patch || {});
    if (Object.entries(safePatch).every(([key, value]) => Object.is(node.metadata?.[key as keyof CanvasNodeMetadata], value))) return node;
    const next = { ...node, metadata: { ...node.metadata, ...safePatch } };
    // Generation settings describe the next result. Existing media keeps its
    // display frame (including a user's manual resize); history selection owns
    // fitting a replacement result. Only an empty node previews the new ratio.
    const hasMedia = Boolean(node.metadata?.storageKey || node.metadata?.content || node.metadata?.images?.some(image => image.storageKey || image.content));
    if (hasMedia) return next;
    if (!["imageAspectRatio", "videoAspectRatio", "size"].some(key => Object.prototype.hasOwnProperty.call(safePatch, key))) return next;
    const spec = node.type === CanvasNodeType.Video ? NODE_DEFAULT_SIZE[CanvasNodeType.Video] : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const ratio = node.type === CanvasNodeType.Video ? next.metadata.videoAspectRatio || next.metadata.size : next.metadata.imageAspectRatio || next.metadata.size;
    const size = typeof ratio === "string" ? nodeSizeFromRatio(ratio, spec.width, spec.height) : null;
    return size && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) ? { ...next, ...size, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 } } : next;
}
