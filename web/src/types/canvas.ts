export type GenerationBilling = {
    status: "reserved" | "settled";
    reservedCredits: number;
    consumedCredits: number;
    refundedCredits: number;
};
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
export type Position = {
    x: number;
    y: number;
};

export type ViewportTransform = {
    x: number;
    y: number;
    k: number;
};

export enum CanvasNodeType {
    Image = "image",
    Text = "text",
    Video = "video",
    Audio = "audio",
    Group = "group",
}

// Node types are open strings: built-ins use CanvasNodeType and plugins use "<pluginId>:<name>".
export type CanvasNodeTypeId = CanvasNodeType | (string & {});

export type CanvasNodeStatus = "idle" | "success" | "loading" | "error";
export type CanvasGenerationMode = "text" | "image" | "video" | "audio";
export type CanvasImageGenerationType = "generation" | "edit";
import type { CanvasGroupColor } from "@/lib/canvas/canvas-group-color";
export type { CanvasGroupColor } from "@/lib/canvas/canvas-group-color";

export type CanvasNodeImage = {
    generationHistoryRecordId?: string;
    generationTaskId?: string;
    generationResultOrdinal?: number;
    id: string;
    status: CanvasNodeStatus;
    errorDetails?: string;
    content?: string;
    storageKey?: string;
    naturalWidth?: number;
    naturalHeight?: number;
    bytes: number;
    mimeType: string;
};

/** Durable references awaiting history confirmation, shared by all media nodes. */
export type CanvasRetainedMedia = Pick<CanvasNodeMetadata, "content" | "storageKey" | "naturalWidth" | "naturalHeight" | "bytes" | "mimeType" | "durationMs" | "generationHistoryRecordId" | "prompt" | "model"> & {
    id: string;
    status: "success";
};

export type CanvasDeletedImageResult = {
    taskId: string;
    resultOrdinal: number;
};

export type CanvasNodeText = {
    id: string;
    status: CanvasNodeStatus;
    errorDetails?: string;
    content: string;
    generationHistoryRecordId?: string;
    generationHistoryText?: string;
};

export type CanvasGenerationCard = {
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

export type CanvasNodeMetadata = {
    [key: `option${string}`]: string | number | undefined;
    retainedMedia?: CanvasRetainedMedia[];
    generationCards?: CanvasGenerationCard[];
    selectedGenerationCardId?: string;
    deletedGenerationCardIds?: string[];
    generationBilling?: Record<string, GenerationBilling>;
    /** Local accepted-operation identity used to reject callbacks from an older run. */
    generationRunId?: string;
    content?: string;
    composerContent?: string;
    composerDocument?: CanvasPromptDocument;
    prompt?: string;
    promptDocument?: CanvasPromptDocument;
    generationPrompt?: string;
    status?: CanvasNodeStatus;
    errorDetails?: string;
    /** A remote task needs manual review; keep its original identity and draft, but do not auto-poll. */
    taskReviewRequired?: boolean;
    /** Local-only warning for cloud media that stayed referenced but was unavailable while opening. */
    cloudRestoreWarning?: string;
    fontSize?: number;
    generationMode?: CanvasGenerationMode;
    generationType?: CanvasImageGenerationType;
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
    texts?: CanvasNodeText[];
    primaryTextId?: string;
    generationHistoryRecordId?: string;
    generationHistoryText?: string;
    /** Local-only identity of a user-created snapshot that must not inherit the source history receipt. */
    generationHistoryDetachedIdentity?: string;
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
    /** Persisted asset selection. The copyright confirmation remains session-only. */
    audioCloneSampleAssetId?: string;
    audioVolume?: string;
    audioRate?: string;
    audioPitch?: string;
    audioLanguageHint?: string;
    /** Session-only consent; deliberately excluded from cloud projection and copies. */
    audioCloneConsentConfirmed?: string;
    scenePlan?: string;
    scenePlanOutputId?: string;
    references?: string[];
    naturalWidth?: number;
    naturalHeight?: number;
    freeResize?: boolean;
    images?: CanvasNodeImage[];
    primaryImageId?: string;
    storageKey?: string;
    /** Immutable cloud-media key for the pre-edit source, retained for one-click restore. */
    sourceVideoStorageKey?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
    videoTaskId?: string;
    audioTaskId?: string;
    imageTaskId?: string;
    // Present only while a newly started platform image task is delivering its
    // results. It distinguishes that task from a user-selected history preview.
    latestGeneratedPrimaryTaskId?: string;
    imageTaskRecoveryBlocked?: boolean;
    deletedImageResults?: CanvasDeletedImageResult[];
    videoTaskProvider?: "openai" | "gemini" | "platform";
    groupId?: string;
    groupColor?: CanvasGroupColor;
    interactive?: boolean; // Plugin node interaction/move state; see CanvasNodeDefinition.interactionToggle.
    panoramaView?: { longitude: number; latitude: number; fov: number };
};

export type CanvasNodeData = {
    id: string;
    type: CanvasNodeTypeId;
    title: string;
    position: Position;
    width: number;
    height: number;
    metadata?: CanvasNodeMetadata;
};

export type CanvasConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

export type CanvasAssistantReference = {
    id: string;
    type: CanvasNodeTypeId;
    title: string;
    dataUrl?: string;
    storageKey?: string;
    text?: string;
};

export type CanvasAssistantImage = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    prompt: string;
};

export type CanvasAssistantMessage = {
    id: string;
    role: "user" | "assistant" | "system" | "tool" | "error";
    title?: string;
    text: string;
    meta?: string;
    detail?: unknown;
    references?: CanvasAssistantReference[];
};

export type CanvasAssistantSession = {
    id: string;
    title: string;
    messages: CanvasAssistantMessage[];
    createdAt: string;
    updatedAt: string;
};

export type ConnectionHandle = {
    nodeId: string;
    handleType: "source" | "target";
};

export type SelectionBox = {
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    additive: boolean;
    initialSelectedNodeIds: string[];
};

export type ContextMenuState =
    | {
          type: "node";
          x: number;
          y: number;
          nodeId: string;
      }
    | {
          type: "connection";
          x: number;
          y: number;
          connectionId: string;
      }
    | {
          type: "selection";
          x: number;
          y: number;
          nodeIds: string[];
      };
