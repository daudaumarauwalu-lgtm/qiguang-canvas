import type { CanvasConnection, CanvasGroupColor, CanvasNodeData, ViewportTransform } from "@/types/canvas";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import type { CanvasEditOrder } from "@/lib/canvas/canvas-edit-order";

export const CANVAS_CLOUD_LEGACY_SCHEMA_VERSION = 1 as const;
export const CANVAS_CLOUD_SCHEMA_VERSION = 2 as const;
// V2 keeps the V1 two-MiB payload plus enough room for twenty UTF-8 node IDs.
export const MAX_CANVAS_CLOUD_CONTENT_BYTES = 2 * 1024 * 1024 + 16 * 1024;
export const MAX_CANVAS_SHARED_TEXT_BYTES = 6 * 1024 * 1024;
export const MAX_CANVAS_CLOUD_DOCUMENT_BYTES = MAX_CANVAS_CLOUD_CONTENT_BYTES + MAX_CANVAS_SHARED_TEXT_BYTES;
export const MAX_CANVAS_CLOUD_NODES = 500;
export const MAX_CANVAS_CLOUD_EDGES = 1500;
export const MAX_CANVAS_CLOUD_IDENTIFIER_CHARACTERS = 128;
export const MAX_CANVAS_CLOUD_TITLE_CHARACTERS = 200;
export const MAX_CANVAS_CLOUD_TEXT_BYTES = 32 * 1024;
export const MAX_CANVAS_CLOUD_ITEMS = 15;
export const MAX_CANVAS_RECENT_EDITED_NODE_IDS = 20;
export const MAX_CANVAS_GENERATION_CARDS = 256;
export const MIN_CANVAS_CLOUD_PANORAMA_LONGITUDE = -180;
export const MAX_CANVAS_CLOUD_PANORAMA_LONGITUDE = 180;
export const MIN_CANVAS_CLOUD_PANORAMA_LATITUDE = -84;
export const MAX_CANVAS_CLOUD_PANORAMA_LATITUDE = 84;
export const MIN_CANVAS_CLOUD_PANORAMA_FOV = 38;
export const MAX_CANVAS_CLOUD_PANORAMA_FOV = 86;

export type CanvasCloudMediaKind = "image" | "video" | "audio";
export type CanvasCloudBackgroundMode = "dots" | "lines" | "blank";
export type CanvasCloudNodeType = CanvasCloudMediaKind | "text" | "group" | "panorama:viewer" | "scene-plan";
export type CanvasCloudPosition = { x: number; y: number };
export type CanvasCloudSize = { width: number; height: number };
export type CanvasCloudImageSlot = { id: string; mediaId: string; generationHistoryRecordId?: string };
export type CanvasCloudTextSlot = { id: string; content: string; generationHistoryRecordId?: string };
export type CanvasCloudGenerationCard = {
    id: string;
    kind: "image" | "video" | "audio";
    taskId?: string;
    status: "loading" | "success" | "error" | "paused";
    startedAt: number;
    finishedAt?: number;
    /** Delivery failed after generation; retains task identity without a user retry. */
    failureStage?: "saving";
    error?: string;
    resultIds?: string[];
};

export type CanvasCloudSafeGenerationData = {
    [key: `option${string}`]: string | number | undefined;
    generationCards?: CanvasCloudGenerationCard[];
    selectedGenerationCardId?: string;
    deletedGenerationCardIds?: string[];
    generationHistoryRecordId?: string;
    composerContent?: string;
    composerDocument?: CanvasPromptDocument;
    prompt?: string;
    promptDocument?: CanvasPromptDocument;
    generationPrompt?: string;
    errorDetails?: string;
    generationMode?: "text" | "image" | "video" | "audio";
    generationType?: "generation" | "edit";
    model?: string;
    imageVariantId?: string;
    imageOutputFormat?: string;
    imageGifFrameCount?: string;
    imageGifFrameDurationMs?: string;
    optionImageGifQuality?: string;
    imageGifComplexity?: string;
    imageComplexity?: string;

    imageSwapFaceSourceId?: string;
    imageAspectRatio?: string;
    reasoningEffort?: "auto" | "low" | "medium" | "high" | "xhigh";
    size?: string;
    quality?: string;
    background?: string;
    count?: number;
    textCount?: number;
    midjourneyPersonalization?: string;
    midjourneyStylize?: number;
    midjourneyWeird?: number;
    midjourneyChaos?: number;
    midjourneyImageWeight?: number;
    seconds?: string;
    vquality?: string;
    generateAudio?: string;
    watermark?: string;
    videoMode?: string;
    videoVariantId?: string;
    videoAspectRatio?: string;
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioInstructions?: string;
    audioLane?: string;
    audioCardId?: string;
    audioMusicMode?: string;
    audioLyrics?: string;
    audioSubtitleEnable?: string;
    audioVoiceAction?: string;
    audioVoiceSourceMode?: string;
    audioVoiceSourceType?: string;
    audioVoiceLibraryEntryId?: string;
    audioCloneSampleAssetId?: string;
    audioVolume?: string;
    audioRate?: string;
    audioPitch?: string;
    audioLanguageHint?: string;
    referenceMediaIds?: string[];
};

export type CanvasCloudCommonNodeData = CanvasCloudSafeGenerationData & { groupId?: string };

export type CanvasCloudTextNodeData = CanvasCloudCommonNodeData & {
    content?: string;
    fontSize?: number;
    texts?: CanvasCloudTextSlot[];
    primaryTextId?: string;
};

export type CanvasCloudImageNodeData = CanvasCloudCommonNodeData & {
    retainedMedia?: CanvasCloudImageSlot[];
    deletedImageResults?: Array<{ taskId: string; resultOrdinal: number }>;
    mediaId?: string;
    images?: CanvasCloudImageSlot[];
    primaryImageId?: string;
    freeResize?: boolean;
};

export type CanvasCloudMediaNodeData = CanvasCloudCommonNodeData & {
    retainedMedia?: CanvasCloudImageSlot[];
    mediaId?: string;
};

export type CanvasCloudVideoNodeData = CanvasCloudMediaNodeData & {
    sourceMediaId?: string;
};

export type CanvasCloudPanoramaView = { longitude: number; latitude: number; fov: number };

export type CanvasCloudPanoramaNodeData = CanvasCloudCommonNodeData & {
    mediaId?: string;
    panoramaView?: CanvasCloudPanoramaView;
};

export type CanvasCloudGroupNodeData = { groupColor?: CanvasGroupColor };

type CanvasCloudNodeBase<Type extends CanvasCloudNodeType, Data> = {
    id: string;
    type: Type;
    title: string;
    position: CanvasCloudPosition;
    size: CanvasCloudSize;
    data: Data;
};

export type CanvasCloudTextNode = CanvasCloudNodeBase<"text", CanvasCloudTextNodeData>;
export type CanvasCloudImageNode = CanvasCloudNodeBase<"image", CanvasCloudImageNodeData>;
export type CanvasCloudVideoNode = CanvasCloudNodeBase<"video", CanvasCloudVideoNodeData>;
export type CanvasCloudAudioNode = CanvasCloudNodeBase<"audio", CanvasCloudMediaNodeData>;
export type CanvasCloudGroupNode = CanvasCloudNodeBase<"group", CanvasCloudGroupNodeData>;
export type CanvasCloudPanoramaNode = CanvasCloudNodeBase<"panorama:viewer", CanvasCloudPanoramaNodeData>;
export type CanvasCloudScenePlanNode = CanvasCloudNodeBase<"scene-plan", CanvasCloudMediaNodeData & { scenePlan?: string; scenePlanOutputId?: string }>;
export type CanvasCloudNodeV1 = CanvasCloudTextNode | CanvasCloudImageNode | CanvasCloudVideoNode | CanvasCloudAudioNode | CanvasCloudGroupNode | CanvasCloudPanoramaNode | CanvasCloudScenePlanNode;
export type CanvasCloudNodeData = CanvasCloudNodeV1["data"];

export type CanvasCloudDocumentV1 = {
    schemaVersion: typeof CANVAS_CLOUD_LEGACY_SCHEMA_VERSION;
    canvas: { backgroundMode: CanvasCloudBackgroundMode; showImageInfo: boolean; viewport: ViewportTransform };
    nodes: CanvasCloudNodeV1[];
    edges: Array<{ id: string; fromNodeId: string; toNodeId: string }>;
};

export type CanvasCloudDocumentV2 = {
    sharedText?: { version: 1; state: string };
    editOrder?: CanvasEditOrder;
    schemaVersion: typeof CANVAS_CLOUD_SCHEMA_VERSION;
    canvas: { backgroundMode: CanvasCloudBackgroundMode; showImageInfo: boolean; viewport: ViewportTransform; recentEditedNodeIds: string[] };
    nodes: CanvasCloudNodeV1[];
    edges: Array<{ id: string; fromNodeId: string; toNodeId: string }>;
};

/** Runtime callers receive the current normalized document, including when the server stored V1. */
export type CanvasCloudDocument = CanvasCloudDocumentV2;

export type CanvasCloudLocalSnapshot = {
    sharedText?: { version: 1; state: string };
    editOrder?: CanvasEditOrder;
    title: string;
    backgroundMode: CanvasCloudBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
    recentEditedNodeIds: string[];
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

export type CanvasCloudMediaBindings = {
    mediaIdsByLocalKey?: Readonly<Record<string, string>>;
    /** Allows an adopted project to keep unavailable remote media ids without reading or re-uploading bytes. */
    preservedCloudProjectId?: string;
};

/** Safe validation evidence only; never includes a rejected value or document text. */
export type CanvasValidationDetails = {
    field?: string;
    reason?: "INVALID_TYPE" | "INVALID_VALUE" | "UNKNOWN_FIELD" | "DUPLICATE_ID" | "TEXT_BYTES_EXCEEDED" | "DOCUMENT_BYTES_EXCEEDED" | "COLLECTION_LIMIT_EXCEEDED" | "IDENTITY_MISMATCH" | "STATE_INVARIANT" | "INVALID_IDENTIFIER" | "INVALID_REVISION" | "TRANSACTION_CONFLICT" | "DATABASE_UNAVAILABLE" | "DATABASE_CONSTRAINT" | "DATABASE_QUERY_FAILED";
    actual?: number;
    limit?: number;
    unit?: "bytes" | "items" | "characters";
};

export type CanvasCloudCompatibilityDiagnostic = CanvasValidationDetails & {
    code:
        | "UNSUPPORTED_NODE_TYPE"
        | "INVALID_NODE"
        | "INVALID_IDENTIFIER"
        | "INVALID_TITLE"
        | "INVALID_NODE_DATA"
        | "TEXT_TOO_LARGE"
        | "COLLECTION_LIMIT_EXCEEDED"
        | "DUPLICATE_SLOT_ID"
        | "DUPLICATE_GENERATION_CARD_ID"
        | "DUPLICATE_GENERATION_CARD_RESULT_ID"
        | "DUPLICATE_MEDIA_ID"
        | "INVALID_MEDIA_ID"
        | "DANGLING_PRIMARY_IMAGE_ID"
        | "DANGLING_PRIMARY_TEXT_ID"
        | "DUPLICATE_NODE_ID"
        | "INVALID_EDGE"
        | "SELF_EDGE"
        | "NODE_LIMIT_EXCEEDED"
        | "EDGE_LIMIT_EXCEEDED"
        | "DOCUMENT_TOO_LARGE"
        | "MEDIA_BINDING_REQUIRED";
    nodeId: string;
    localKey?: string;
};

export type CanvasCloudDocumentProjection = {
    document: CanvasCloudDocument | null;
    diagnostics: CanvasCloudCompatibilityDiagnostic[];
};

export type CanvasCloudLocalMediaBinding = {
    nodeId: string;
    mediaId?: string;
    sourceMediaId?: string;
    imageMediaIds?: CanvasCloudImageSlot[];
    retainedMediaIds?: CanvasCloudImageSlot[];
    referenceMediaIds?: string[];
};

export type CanvasCloudLocalDocument = Omit<CanvasCloudLocalSnapshot, "title"> & {
    mediaBindings: CanvasCloudLocalMediaBinding[];
};

export type CanvasCloudProjectSummary = {
    lastOpenedAt?: string | null;
    id: string;
    name: string;
    revision: string;
    nodeCount: number;
    edgeCount: number;
    updatedAt: string;
};

export type CanvasCloudTrashProject = {
    id: string;
    name: string;
    nodeCount: number;
    edgeCount: number;
    updatedAt: string;
    deletedAt: string;
    expiresAt: string;
    purgeState: "trashed" | "cleanup_pending" | "cleanup_failed";
};

export type CanvasCloudProject = CanvasCloudProjectSummary & {
    archivedDraftRevision?: string;
    /** Registered identities bundled for opening; not a guarantee of original availability. */
    media?: CanvasCloudMedia[];
    schemaVersion: typeof CANVAS_CLOUD_SCHEMA_VERSION;
    document: CanvasCloudDocument;
    canvasBytes: number;
    createdAt: string;
};

export type CanvasCloudMedia = {
    id: string;
    /** Server-confirmed immutable file, independent of the source canvas. */
    fileReference?: string;
    projectId: string;
    mediaKind: CanvasCloudMediaKind;
    contentType: string;
    byteSize: number;
    format: string;
    width?: number;
    height?: number;
    durationSeconds?: number;
    sha256: string;
    contentPath: string;
    createdAt: string;
    updatedAt: string;
};
