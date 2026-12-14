import { validateScenePlan } from "./scene-plan-wire";
import type { CanvasConnection, CanvasGroupColor, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { isCanvasGroupColor } from "./canvas-group-color";
import { CanvasCloudCodecError, decodeCanvasCloudDocument, decodeCanvasPromptDocument, renderCanvasPromptDocument } from "@/lib/canvas/canvas-cloud-codec";
import { canvasSharedFileContentPath, parseCanvasCloudMediaStorageKey, parseCanvasUnresolvedCloudMediaReference } from "@/services/canvas-cloud-media-identity";
import { isCanvasOptionKey, CANVAS_CLOUD_GENERATION_MODES, CANVAS_CLOUD_GENERATION_TYPES, CANVAS_CLOUD_NODE_TYPES, CANVAS_CLOUD_PROMPT_DOCUMENT_FIELDS, CANVAS_CLOUD_REASONING_EFFORTS, CANVAS_CLOUD_SAFE_NUMBER_FIELDS, CANVAS_CLOUD_SAFE_STRING_FIELDS } from "@/lib/canvas/canvas-cloud-schema";
import {
    CANVAS_CLOUD_SCHEMA_VERSION,
    MAX_CANVAS_CLOUD_DOCUMENT_BYTES,
    MAX_CANVAS_CLOUD_CONTENT_BYTES,
    MAX_CANVAS_CLOUD_EDGES,
    MAX_CANVAS_CLOUD_IDENTIFIER_CHARACTERS,
    MAX_CANVAS_CLOUD_ITEMS,
    MAX_CANVAS_GENERATION_CARDS,
    MAX_CANVAS_CLOUD_NODES,
    MAX_CANVAS_CLOUD_TEXT_BYTES,
    MAX_CANVAS_CLOUD_TITLE_CHARACTERS,
    MAX_CANVAS_CLOUD_PANORAMA_FOV,
    MAX_CANVAS_CLOUD_PANORAMA_LATITUDE,
    MAX_CANVAS_CLOUD_PANORAMA_LONGITUDE,
    MIN_CANVAS_CLOUD_PANORAMA_FOV,
    MIN_CANVAS_CLOUD_PANORAMA_LATITUDE,
    MIN_CANVAS_CLOUD_PANORAMA_LONGITUDE,
    type CanvasCloudCompatibilityDiagnostic,
    type CanvasCloudDocumentProjection,
    type CanvasCloudDocument,
    type CanvasCloudLocalDocument,
    type CanvasCloudLocalMediaBinding,
    type CanvasCloudLocalSnapshot,
    type CanvasCloudMediaBindings,
    type CanvasCloudMediaKind,
    type CanvasCloudImageSlot,
    type CanvasCloudNodeV1,
    type CanvasCloudNodeType,
    type CanvasCloudPanoramaView,
    type CanvasCloudSafeGenerationData,
    type CanvasCloudGenerationCard,
    type CanvasCloudTextSlot,
} from "@/types/canvas-cloud";

type ProjectedNodeData = CanvasCloudSafeGenerationData & {
    content?: string;
    fontSize?: number;
    texts?: CanvasCloudTextSlot[];
    primaryTextId?: string;
    mediaId?: string;
    sourceMediaId?: string;
    images?: CanvasCloudImageSlot[];
    retainedMedia?: CanvasCloudImageSlot[];
    deletedImageResults?: Array<{ taskId: string; resultOrdinal: number }>;
    primaryImageId?: string;
    freeResize?: boolean;
    groupId?: string;
    groupColor?: CanvasGroupColor;
    panoramaView?: CanvasCloudPanoramaView;
};

const NODE_TYPES = new Set<CanvasCloudNodeType>(CANVAS_CLOUD_NODE_TYPES);
const STRING_FIELDS = CANVAS_CLOUD_SAFE_STRING_FIELDS;
const NUMBER_FIELDS = CANVAS_CLOUD_SAFE_NUMBER_FIELDS;
const PROMPT_DOCUMENT_FIELDS = CANVAS_CLOUD_PROMPT_DOCUMENT_FIELDS;
const ENUM_FIELDS = {
    generationMode: new Set<string>(CANVAS_CLOUD_GENERATION_MODES),
    generationType: new Set<string>(CANVAS_CLOUD_GENERATION_TYPES),
    reasoningEffort: new Set<string>(CANVAS_CLOUD_REASONING_EFFORTS),
} as const;
const ENUM_FIELD_KEYS = Object.keys(ENUM_FIELDS) as Array<keyof typeof ENUM_FIELDS>;
export function projectCanvasCloudDocument(snapshot: CanvasCloudLocalSnapshot, bindings: CanvasCloudMediaBindings = {}): CanvasCloudDocumentProjection {
    const diagnostics: CanvasCloudCompatibilityDiagnostic[] = [];
    if (snapshot.nodes.length > MAX_CANVAS_CLOUD_NODES) diagnostics.push({ code: "NODE_LIMIT_EXCEEDED", nodeId: "document", field: "nodes", reason: "COLLECTION_LIMIT_EXCEEDED", actual: snapshot.nodes.length, limit: MAX_CANVAS_CLOUD_NODES, unit: "items" });
    if (snapshot.connections.length > MAX_CANVAS_CLOUD_EDGES) diagnostics.push({ code: "EDGE_LIMIT_EXCEEDED", nodeId: "document", field: "edges", reason: "COLLECTION_LIMIT_EXCEEDED", actual: snapshot.connections.length, limit: MAX_CANVAS_CLOUD_EDGES, unit: "items" });
    const nodeIds = new Set<string>();
    const nodes = snapshot.nodes.flatMap((node) => {
        if (nodeIds.has(node.id)) {
            diagnostics.push({ code: "DUPLICATE_NODE_ID", nodeId: node.id });
            return [];
        }
        nodeIds.add(node.id);
        const projected = projectNode(node, bindings, diagnostics);
        return projected ? [projected] : [];
    });
    const edges = projectEdges(snapshot.connections, new Set(nodes.map((node) => node.id)), diagnostics);
    if (diagnostics.length) return { document: null, diagnostics };
    const document: CanvasCloudDocument = {
        schemaVersion: CANVAS_CLOUD_SCHEMA_VERSION,
        canvas: {
            backgroundMode: snapshot.backgroundMode,
            showImageInfo: snapshot.showImageInfo,
            // Required by the existing cloud schema. These compatibility values
            // are not taken from one person's browser view.
            viewport: { x: 0, y: 0, k: 1 },
            recentEditedNodeIds: [],
        },
        nodes,
        edges,
        ...(snapshot.editOrder ? { editOrder: structuredClone(snapshot.editOrder) } : {}),
        ...(snapshot.sharedText ? { sharedText: { ...snapshot.sharedText } } : {}),
    };
    const documentBytes = utf8Bytes(JSON.stringify(document));
    const contentBytes = utf8Bytes(JSON.stringify({ ...document, sharedText: undefined }));
    if (contentBytes > MAX_CANVAS_CLOUD_CONTENT_BYTES) return { document: null, diagnostics: [{ code: "DOCUMENT_TOO_LARGE", nodeId: "document", field: "document", reason: "DOCUMENT_BYTES_EXCEEDED", actual: contentBytes, limit: MAX_CANVAS_CLOUD_CONTENT_BYTES, unit: "bytes" }] };
    if (documentBytes > MAX_CANVAS_CLOUD_DOCUMENT_BYTES) {
        return { document: null, diagnostics: [{ code: "DOCUMENT_TOO_LARGE", nodeId: "document", field: "document", reason: "DOCUMENT_BYTES_EXCEEDED", actual: documentBytes, limit: MAX_CANVAS_CLOUD_DOCUMENT_BYTES, unit: "bytes" }] };
    }
    try {
        return { diagnostics, document: decodeCanvasCloudDocument(document) };
    } catch (error) {
        return { document: null, diagnostics: [{ code: "INVALID_NODE_DATA", nodeId: "document", field: "document", ...(error instanceof CanvasCloudCodecError ? error.details : {}) }] };
    }
}

export function restoreCanvasCloudDocument(document: CanvasCloudDocument): CanvasCloudLocalDocument {
    document = decodeCanvasCloudDocument(document);
    const mediaBindings: CanvasCloudLocalMediaBinding[] = [];
    const nodes = document.nodes.map((node) => {
        const { data, mediaBinding } = restoreNodeData(node);
        if (mediaBinding) mediaBindings.push(mediaBinding);
        return { id: node.id, type: node.type, title: node.title, position: { ...node.position }, width: node.size.width, height: node.size.height, ...(Object.keys(data).length ? { metadata: data } : {}) };
    });
    return {
        backgroundMode: document.canvas.backgroundMode,
        ...(document.editOrder ? { editOrder: structuredClone(document.editOrder) } : {}),
        ...(document.sharedText ? { sharedText: { ...document.sharedText } } : {}),
        showImageInfo: document.canvas.showImageInfo,
        viewport: { ...document.canvas.viewport },
        recentEditedNodeIds: [...document.canvas.recentEditedNodeIds],
        nodes,
        connections: document.edges.map((edge) => ({ ...edge })),
        mediaBindings,
    };
}

function projectNode(node: CanvasNodeData, bindings: CanvasCloudMediaBindings, diagnostics: CanvasCloudCompatibilityDiagnostic[]) {
    if (!isBoundedId(node.id)) {
        diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId: typeof node.id === "string" ? node.id : "document" });
        return null;
    }
    if (!NODE_TYPES.has(node.type as CanvasCloudNodeType)) {
        diagnostics.push({ code: "UNSUPPORTED_NODE_TYPE", nodeId: node.id });
        return null;
    }
    if (!isFinitePoint(node.position) || !Number.isFinite(node.width) || !Number.isFinite(node.height)) {
        diagnostics.push({ code: "INVALID_NODE", nodeId: node.id });
        return null;
    }
    if (!isBoundedTitle(node.title)) {
        diagnostics.push({ code: "INVALID_TITLE", nodeId: node.id });
        return null;
    }
    const type = node.type as CanvasCloudNodeType;
    const data = projectNodeData(node, bindings, diagnostics);
    return { id: node.id, type, title: node.title, position: { ...node.position }, size: { width: node.width, height: node.height }, data };
}

function projectNodeData(node: CanvasNodeData, bindings: CanvasCloudMediaBindings, diagnostics: CanvasCloudCompatibilityDiagnostic[]): ProjectedNodeData {
    if (node.type === "group") {
        const groupColor = node.metadata?.groupColor;
        if (groupColor === undefined) return {};
        if (isCanvasGroupColor(groupColor)) return { groupColor };
        diagnostics.push({ code: "INVALID_NODE_DATA", nodeId: node.id });
        return {};
    }
    const metadata = node.metadata || {};
    const data: ProjectedNodeData = projectSafeGenerationData(metadata, node.id, diagnostics);
    const referenceMediaIds = mapMediaIds(metadata.references, node.id, bindings, diagnostics);
    if (referenceMediaIds.length) data.referenceMediaIds = referenceMediaIds;
    if (metadata.groupId !== undefined) {
        if (isBoundedId(metadata.groupId)) data.groupId = metadata.groupId;
        else diagnostics.push({ code: typeof metadata.groupId === "string" ? "INVALID_IDENTIFIER" : "INVALID_NODE_DATA", nodeId: node.id });
    }
    if (node.type === "text") {
        if (metadata.content !== undefined) {
            if (isBoundedText(metadata.content)) data.content = metadata.content;
            else diagnostics.push({ code: typeof metadata.content === "string" ? "TEXT_TOO_LARGE" : "INVALID_NODE_DATA", nodeId: node.id });
        }
        if (metadata.fontSize !== undefined) {
            if (Number.isFinite(metadata.fontSize)) data.fontSize = metadata.fontSize;
            else diagnostics.push({ code: "INVALID_NODE_DATA", nodeId: node.id });
        }
        projectTextSlots(metadata, node.id, data, diagnostics);
        return data;
    }
    const mediaId = mediaIdFor(metadata.storageKey, node.id, bindings, diagnostics, Boolean(metadata.content || metadata.storageKey), expectedPrimaryMediaKind(node.type));
    if (mediaId) data.mediaId = mediaId;
    if (node.type === "video" && metadata.sourceVideoStorageKey) {
        const sourceMediaId = mediaIdFor(metadata.sourceVideoStorageKey, node.id, bindings, diagnostics, true, "video");
        if (sourceMediaId) data.sourceMediaId = sourceMediaId;
    }
    if (["image", "audio", "video"].includes(node.type) && metadata.retainedMedia) {
        if (metadata.retainedMedia.length > MAX_CANVAS_GENERATION_CARDS * MAX_CANVAS_CLOUD_ITEMS) diagnostics.push({ code: "COLLECTION_LIMIT_EXCEEDED", nodeId: node.id });
        data.retainedMedia = metadata.retainedMedia.flatMap(output => {
            const mediaId = mediaIdFor(output.storageKey, node.id, bindings, diagnostics, Boolean(output.content || output.storageKey), node.type as CanvasCloudMediaKind);
            return mediaId ? [{ id: output.id, mediaId, ...(output.generationHistoryRecordId ? { generationHistoryRecordId: output.generationHistoryRecordId } : {}) }] : [];
        });
    }
    if (node.type === "image") {
        projectImageSlots(metadata, node.id, bindings, data, diagnostics);
        if (metadata.freeResize !== undefined) {
            if (typeof metadata.freeResize === "boolean") data.freeResize = metadata.freeResize;
            else diagnostics.push({ code: "INVALID_NODE_DATA", nodeId: node.id });
        }
    }
    if (node.type === "scene-plan" && metadata.scenePlanOutputId !== undefined) Object.assign(data, { scenePlanOutputId: metadata.scenePlanOutputId });
    if (node.type === "scene-plan" && metadata.scenePlan !== undefined) {
        try { Object.assign(data, {scenePlan: validateScenePlan(metadata.scenePlan, referenceMediaIds.length)}); }
        catch { diagnostics.push({code:"INVALID_NODE_DATA", nodeId:node.id, field:"scenePlan"}); }
    }
    if (node.type === "panorama:viewer" && metadata.panoramaView !== undefined) {
        if (isPanoramaView(metadata.panoramaView)) data.panoramaView = { ...metadata.panoramaView };
        else diagnostics.push({ code: "INVALID_NODE_DATA", nodeId: node.id });
    }
    return data;
}

function projectSafeGenerationData(metadata: CanvasNodeMetadata, nodeId: string, diagnostics: CanvasCloudCompatibilityDiagnostic[]): CanvasCloudSafeGenerationData {
    const data: CanvasCloudSafeGenerationData = {};
    for (const key of Object.keys(metadata)) if (isCanvasOptionKey(key)) {
        const value = metadata[key];
        if (value === undefined) continue;
        if (typeof value === "number" ? Number.isFinite(value) : isBoundedText(value)) data[key] = value;
        else diagnostics.push({ code: "INVALID_NODE_DATA", nodeId, reason: "INVALID_VALUE" });
    }
    if (metadata.generationHistoryRecordId !== undefined) {
        if (isBoundedId(metadata.generationHistoryRecordId)) data.generationHistoryRecordId = metadata.generationHistoryRecordId;
        else diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
    }
    for (const key of STRING_FIELDS) {
        const value = metadata[key];
        if (value === undefined) continue;
        if ((key === "prompt" && metadata.promptDocument !== undefined) || (key === "composerContent" && metadata.composerDocument !== undefined)) continue;
        if (key === "errorDetails" && metadata.status === "loading") continue;
        if (isBoundedText(value)) data[key] = value;
        else diagnostics.push({ code: typeof value === "string" ? "TEXT_TOO_LARGE" : "INVALID_NODE_DATA", nodeId, field: key, reason: typeof value === "string" ? "TEXT_BYTES_EXCEEDED" : "INVALID_TYPE", ...(typeof value === "string" ? { actual: utf8Bytes(value), limit: MAX_CANVAS_CLOUD_TEXT_BYTES, unit: "bytes" as const } : {}) });
    }
    for (const key of NUMBER_FIELDS) {
        const value = metadata[key];
        if (value === undefined) continue;
        if (Number.isFinite(value)) data[key] = value;
        else diagnostics.push({ code: "INVALID_NODE_DATA", nodeId, field: key, reason: "INVALID_VALUE" });
    }
    for (const key of ENUM_FIELD_KEYS) {
        const value = metadata[key];
        if (value === undefined) continue;
        if (typeof value === "string" && ENUM_FIELDS[key].has(value as never)) data[key] = value as never;
        else diagnostics.push({ code: "INVALID_NODE_DATA", nodeId, field: key, reason: "INVALID_VALUE" });
    }
    for (const key of PROMPT_DOCUMENT_FIELDS) {
        const value = metadata[key];
        if (value === undefined) continue;
        try {
            const document = decodeCanvasPromptDocument(value, key);
            data[key] = document;
            if (key === "promptDocument") data.prompt = renderCanvasPromptDocument(document);
            else data.composerContent = renderCanvasPromptDocument(document);
        } catch (error) {
            diagnostics.push({ code: "INVALID_NODE_DATA", nodeId, field: key, ...(error instanceof CanvasCloudCodecError ? error.details : {}) });
        }
    }
    projectGenerationCards(metadata, nodeId, data, diagnostics);
    return data;
}

function projectGenerationCards(metadata: CanvasNodeMetadata, nodeId: string, data: CanvasCloudSafeGenerationData, diagnostics: CanvasCloudCompatibilityDiagnostic[]) {
    if (metadata.generationCards !== undefined) {
        if (!Array.isArray(metadata.generationCards) || metadata.generationCards.length > MAX_CANVAS_GENERATION_CARDS) {
            diagnostics.push({ code: Array.isArray(metadata.generationCards) ? "COLLECTION_LIMIT_EXCEEDED" : "INVALID_NODE_DATA", nodeId });
            return;
        }
        const ids = new Set<string>();
        data.generationCards = metadata.generationCards.flatMap((card) => {
            if (!card || typeof card !== "object" || Array.isArray(card)) {
                diagnostics.push({ code: "INVALID_NODE_DATA", nodeId });
                return [];
            }
            if (!isOpaqueId(card.id)) {
                diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
                return [];
            }
            if (ids.has(card.id)) {
                diagnostics.push({ code: "DUPLICATE_GENERATION_CARD_ID", nodeId });
                return [];
            }
            ids.add(card.id);
            if ((card.kind !== "image" && card.kind !== "video" && card.kind !== "audio") || !isGenerationCardStatus(card.status) || !isNonnegativeFinite(card.startedAt) || (card.finishedAt !== undefined && !isNonnegativeFinite(card.finishedAt))) {
                diagnostics.push({ code: "INVALID_NODE_DATA", nodeId });
                return [];
            }
            if (card.taskId !== undefined && !isOpaqueId(card.taskId)) {
                diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
                return [];
            }
            if (card.error !== undefined && !isBoundedText(card.error)) {
                diagnostics.push({ code: typeof card.error === "string" ? "TEXT_TOO_LARGE" : "INVALID_NODE_DATA", nodeId });
                return [];
            }
            const resultIds = projectGenerationCardResultIds(card.resultIds, nodeId, diagnostics);
            if (resultIds === null) return [];
            const projected: CanvasCloudGenerationCard = {
                id: card.id,
                kind: card.kind,
                status: card.status,
                startedAt: card.startedAt,
                ...(card.taskId ? { taskId: card.taskId } : {}),
                ...(card.finishedAt !== undefined ? { finishedAt: card.finishedAt } : {}),
                ...(card.failureStage === "saving" ? { failureStage: card.failureStage } : {}),
                ...(card.error !== undefined ? { error: card.error } : {}),
                ...(resultIds !== undefined ? { resultIds } : {}),
            };
            return [projected];
        });
    }
    if (metadata.selectedGenerationCardId !== undefined) {
        if (!isOpaqueId(metadata.selectedGenerationCardId)) diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
        else data.selectedGenerationCardId = metadata.selectedGenerationCardId;
    }
    if (metadata.deletedGenerationCardIds !== undefined) {
        if (!Array.isArray(metadata.deletedGenerationCardIds) || metadata.deletedGenerationCardIds.length > MAX_CANVAS_GENERATION_CARDS) {
            diagnostics.push({ code: Array.isArray(metadata.deletedGenerationCardIds) ? "COLLECTION_LIMIT_EXCEEDED" : "INVALID_NODE_DATA", nodeId });
            return;
        }
        const ids = new Set(data.generationCards?.map((card) => card.id));
        data.deletedGenerationCardIds = metadata.deletedGenerationCardIds.flatMap((id) => {
            if (!isOpaqueId(id)) {
                diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
                return [];
            }
            if (ids.has(id)) {
                diagnostics.push({ code: "DUPLICATE_GENERATION_CARD_ID", nodeId });
                return [];
            }
            ids.add(id);
            return [id];
        });
    }
}

function projectGenerationCardResultIds(values: unknown, nodeId: string, diagnostics: CanvasCloudCompatibilityDiagnostic[]) {
    if (values === undefined) return undefined;
    if (!Array.isArray(values) || values.length > MAX_CANVAS_CLOUD_ITEMS) {
        diagnostics.push({ code: Array.isArray(values) ? "COLLECTION_LIMIT_EXCEEDED" : "INVALID_NODE_DATA", nodeId });
        return null;
    }
    const ids = new Set<string>();
    const result: string[] = [];
    for (const id of values) {
        if (!isOpaqueId(id)) {
            diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
            return null;
        }
        if (ids.has(id)) {
            diagnostics.push({ code: "DUPLICATE_GENERATION_CARD_RESULT_ID", nodeId });
            return null;
        }
        ids.add(id);
        result.push(id);
    }
    return result;
}

function mapMediaIds(values: string[] | undefined, nodeId: string, bindings: CanvasCloudMediaBindings, diagnostics: CanvasCloudCompatibilityDiagnostic[]) {
    if (values === undefined) return [];
    if (!Array.isArray(values) || values.length > MAX_CANVAS_CLOUD_ITEMS) {
        diagnostics.push({ code: Array.isArray(values) ? "COLLECTION_LIMIT_EXCEEDED" : "INVALID_NODE_DATA", nodeId });
        return [];
    }
    const mediaIds = values.flatMap((localKey) => {
        if (typeof localKey !== "string" || !localKey) {
            diagnostics.push({ code: "INVALID_NODE_DATA", nodeId });
            return [];
        }
        const mediaId = mediaIdFor(localKey, nodeId, bindings, diagnostics, true);
        return mediaId ? [mediaId] : [];
    });
    if (new Set(mediaIds).size !== mediaIds.length) diagnostics.push({ code: "DUPLICATE_MEDIA_ID", nodeId });
    return mediaIds;
}

function mediaIdFor(
    localKey: string | undefined,
    nodeId: string,
    bindings: CanvasCloudMediaBindings,
    diagnostics: CanvasCloudCompatibilityDiagnostic[],
    needed: boolean,
    expectedKind?: CanvasCloudMediaKind,
) {
    if (!needed) return undefined;
    const mediaId = localKey ? bindings.mediaIdsByLocalKey?.[localKey] : undefined;
    if (mediaId) {
        if (isOpaqueMediaId(mediaId)) return mediaId;
        diagnostics.push({ code: "INVALID_MEDIA_ID", nodeId, ...(localKey ? { localKey } : {}) });
        return undefined;
    }
    const preserved = preservedCloudMediaId(localKey, bindings.preservedCloudProjectId, expectedKind);
    if (preserved) return preserved;
    diagnostics.push({ code: "MEDIA_BINDING_REQUIRED", nodeId, ...(localKey ? { localKey } : {}) });
    return undefined;
}

function preservedCloudMediaId(localKey: string | undefined, projectId: string | undefined, expectedKind?: CanvasCloudMediaKind) {
    if (!localKey || !projectId) return undefined;
    const typed = parseCanvasCloudMediaStorageKey(localKey);
    if (typed && (typed.projectId === projectId || canvasSharedFileContentPath(typed.mediaId)) && (!expectedKind || typed.mediaKind === expectedKind)) return typed.mediaId;
    const unresolved = parseCanvasUnresolvedCloudMediaReference(localKey);
    if (!expectedKind && unresolved?.projectId === projectId) return unresolved.mediaId;
    return undefined;
}

function expectedPrimaryMediaKind(type: CanvasNodeData["type"]): CanvasCloudMediaKind | undefined {
    if (type === "image" || type === "scene-plan" || type === "panorama:viewer") return "image";
    if (type === "video") return "video";
    if (type === "audio") return "audio";
    return undefined;
}

function projectEdges(connections: CanvasConnection[], nodeIds: Set<string>, diagnostics: CanvasCloudCompatibilityDiagnostic[]) {
    const ids = new Set<string>();
    return connections.flatMap((edge) => {
        if (!isBoundedId(edge.id) || !isBoundedId(edge.fromNodeId) || !isBoundedId(edge.toNodeId)) {
            diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId: typeof edge.id === "string" ? edge.id : "document" });
            return [];
        }
        if (edge.fromNodeId === edge.toNodeId) {
            diagnostics.push({ code: "SELF_EDGE", nodeId: edge.id });
            return [];
        }
        if (ids.has(edge.id) || !nodeIds.has(edge.fromNodeId) || !nodeIds.has(edge.toNodeId)) {
            diagnostics.push({ code: "INVALID_EDGE", nodeId: edge.id });
            return [];
        }
        ids.add(edge.id);
        return [{ id: edge.id, fromNodeId: edge.fromNodeId, toNodeId: edge.toNodeId }];
    });
}

function restoreNodeData(node: CanvasCloudNodeV1) {
    const nodeId = node.id;
    const cloud = node.data as ProjectedNodeData;
    const metadata: CanvasNodeMetadata = {};
    for (const key of Object.keys(cloud)) if (isCanvasOptionKey(key)) metadata[key] = cloud[key];
    if ("scenePlanOutputId" in cloud && typeof cloud.scenePlanOutputId === "string") metadata.scenePlanOutputId = cloud.scenePlanOutputId;
    if ("scenePlan" in cloud && typeof cloud.scenePlan === "string") metadata.scenePlan = cloud.scenePlan;
    if (Array.isArray(cloud.generationCards)) metadata.generationCards = cloud.generationCards.map((card) => ({ ...card, ...(card.resultIds ? { resultIds: [...card.resultIds] } : {}) }));
    if (typeof cloud.selectedGenerationCardId === "string") metadata.selectedGenerationCardId = cloud.selectedGenerationCardId;
    if (Array.isArray(cloud.deletedGenerationCardIds)) metadata.deletedGenerationCardIds = [...cloud.deletedGenerationCardIds];
    if (typeof cloud.generationHistoryRecordId === "string") metadata.generationHistoryRecordId = cloud.generationHistoryRecordId;
    if (Array.isArray(cloud.deletedImageResults)) metadata.deletedImageResults = cloud.deletedImageResults.map(entry => ({ ...entry }));
    for (const key of STRING_FIELDS) if (typeof cloud[key] === "string") metadata[key] = cloud[key] as never;
    if (metadata.errorDetails) metadata.status = "error";
    for (const key of NUMBER_FIELDS) if (typeof cloud[key] === "number") metadata[key] = cloud[key] as never;
    for (const key of ENUM_FIELD_KEYS) if (typeof cloud[key] === "string") metadata[key] = cloud[key] as never;
    if (cloud.promptDocument) metadata.promptDocument = cloud.promptDocument;
    if (cloud.composerDocument) metadata.composerDocument = cloud.composerDocument;
    if (typeof cloud.content === "string") metadata.content = cloud.content;
    if (typeof cloud.fontSize === "number") metadata.fontSize = cloud.fontSize;
    if (Array.isArray(cloud.texts)) metadata.texts = cloud.texts.map((text) => ({ id: text.id, content: text.content, status: "success", ...(text.generationHistoryRecordId ? { generationHistoryRecordId: text.generationHistoryRecordId } : {}) }));
    if (typeof cloud.primaryTextId === "string") metadata.primaryTextId = cloud.primaryTextId;
    if (typeof cloud.primaryImageId === "string") metadata.primaryImageId = cloud.primaryImageId;
    if (typeof cloud.freeResize === "boolean") metadata.freeResize = cloud.freeResize;
    if (typeof cloud.groupId === "string") metadata.groupId = cloud.groupId;
    if (typeof cloud.groupColor === "string") metadata.groupColor = cloud.groupColor;
    if (isPanoramaView(cloud.panoramaView)) metadata.panoramaView = { ...cloud.panoramaView };
    const mediaBinding: CanvasCloudLocalMediaBinding | undefined =
        cloud.mediaId || cloud.sourceMediaId || Array.isArray(cloud.images) || Array.isArray(cloud.retainedMedia) || Array.isArray(cloud.referenceMediaIds)
            ? {
                  nodeId,
                  ...(typeof cloud.mediaId === "string" ? { mediaId: cloud.mediaId } : {}),
                  ...(typeof cloud.sourceMediaId === "string" ? { sourceMediaId: cloud.sourceMediaId } : {}),
                  ...(Array.isArray(cloud.images) ? { imageMediaIds: cloud.images.filter(isImageSlot) } : {}),
                  ...(Array.isArray(cloud.retainedMedia) ? { retainedMediaIds: cloud.retainedMedia.filter(isImageSlot) } : {}),
                  ...(Array.isArray(cloud.referenceMediaIds) ? { referenceMediaIds: cloud.referenceMediaIds.filter((id): id is string => typeof id === "string") } : {}),
              }
            : undefined;
    return { data: metadata, mediaBinding };
}

function isImageSlot(value: unknown): value is CanvasCloudImageSlot {
    return Boolean(value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string" && typeof (value as { mediaId?: unknown }).mediaId === "string");
}

function isPanoramaView(value: unknown): value is CanvasCloudPanoramaView {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.prototype.toString.call(value) !== "[object Object]") return false;
    const view = value as Record<string, unknown>;
    if (Object.keys(view).length !== 3 || !("longitude" in view) || !("latitude" in view) || !("fov" in view)) return false;
    return (
        isFiniteInRange(view.longitude, MIN_CANVAS_CLOUD_PANORAMA_LONGITUDE, MAX_CANVAS_CLOUD_PANORAMA_LONGITUDE) &&
        isFiniteInRange(view.latitude, MIN_CANVAS_CLOUD_PANORAMA_LATITUDE, MAX_CANVAS_CLOUD_PANORAMA_LATITUDE) &&
        isFiniteInRange(view.fov, MIN_CANVAS_CLOUD_PANORAMA_FOV, MAX_CANVAS_CLOUD_PANORAMA_FOV)
    );
}

function isFiniteInRange(value: unknown, minimum: number, maximum: number): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function isFinitePoint(value: { x: number; y: number }) {
    return Boolean(value && Number.isFinite(value.x) && Number.isFinite(value.y));
}

function projectTextSlots(metadata: CanvasNodeMetadata, nodeId: string, data: ProjectedNodeData, diagnostics: CanvasCloudCompatibilityDiagnostic[]) {
    if (metadata.texts !== undefined) {
        if (!Array.isArray(metadata.texts) || metadata.texts.length > MAX_CANVAS_CLOUD_ITEMS) {
            diagnostics.push({ code: Array.isArray(metadata.texts) ? "COLLECTION_LIMIT_EXCEEDED" : "INVALID_NODE_DATA", nodeId });
            return;
        }
        const ids = new Set<string>();
        data.texts = metadata.texts.flatMap((slot) => {
            if (!slot || typeof slot !== "object") {
                diagnostics.push({ code: "INVALID_NODE_DATA", nodeId });
                return [];
            }
            if (!isBoundedId(slot.id)) {
                diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
                return [];
            }
            if (ids.has(slot.id)) {
                diagnostics.push({ code: "DUPLICATE_SLOT_ID", nodeId });
                return [];
            }
            ids.add(slot.id);
            if (!isBoundedText(slot.content)) {
                diagnostics.push({ code: typeof slot.content === "string" ? "TEXT_TOO_LARGE" : "INVALID_NODE_DATA", nodeId });
                return [];
            }
            if (slot.generationHistoryRecordId !== undefined && !isBoundedId(slot.generationHistoryRecordId)) {
                diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
                return [];
            }
            return [{ id: slot.id, content: slot.content, ...(slot.generationHistoryRecordId ? { generationHistoryRecordId: slot.generationHistoryRecordId } : {}) }];
        });
    }
    if (metadata.primaryTextId !== undefined) {
        if (!isBoundedId(metadata.primaryTextId)) diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
        else if (!data.texts?.some((slot) => slot.id === metadata.primaryTextId)) diagnostics.push({ code: "DANGLING_PRIMARY_TEXT_ID", nodeId });
        else data.primaryTextId = metadata.primaryTextId;
    }
}

function projectImageSlots(metadata: CanvasNodeMetadata, nodeId: string, bindings: CanvasCloudMediaBindings, data: ProjectedNodeData, diagnostics: CanvasCloudCompatibilityDiagnostic[]) {
    if (metadata.deletedImageResults !== undefined) {
        if (!Array.isArray(metadata.deletedImageResults) || metadata.deletedImageResults.length > MAX_CANVAS_GENERATION_CARDS * MAX_CANVAS_CLOUD_ITEMS) {
            diagnostics.push({ code: "INVALID_NODE_DATA", nodeId });
            return;
        }
        const seen = new Set<string>();
        data.deletedImageResults = metadata.deletedImageResults.flatMap(entry => {
            if (!entry || !isOpaqueId(entry.taskId) || !Number.isSafeInteger(entry.resultOrdinal) || entry.resultOrdinal < 0) {
                diagnostics.push({ code: "INVALID_NODE_DATA", nodeId }); return [];
            }
            const key = JSON.stringify([entry.taskId, entry.resultOrdinal]);
            if (seen.has(key)) { diagnostics.push({ code: "INVALID_NODE_DATA", nodeId }); return []; }
            seen.add(key);
            return [{ taskId: entry.taskId, resultOrdinal: entry.resultOrdinal }];
        });
    }
    if (metadata.images !== undefined) {
        if (!Array.isArray(metadata.images) || metadata.images.length > MAX_CANVAS_CLOUD_ITEMS) {
            diagnostics.push({ code: Array.isArray(metadata.images) ? "COLLECTION_LIMIT_EXCEEDED" : "INVALID_NODE_DATA", nodeId });
            return;
        }
        const ids = new Set<string>();
        data.images = metadata.images.flatMap((slot) => {
            if (!slot || typeof slot !== "object") {
                diagnostics.push({ code: "INVALID_NODE_DATA", nodeId });
                return [];
            }
            if (!isBoundedId(slot.id)) {
                diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
                return [];
            }
            if (ids.has(slot.id)) {
                diagnostics.push({ code: "DUPLICATE_SLOT_ID", nodeId });
                return [];
            }
            ids.add(slot.id);
            const mediaId = mediaIdFor(slot.storageKey, nodeId, bindings, diagnostics, Boolean(slot.content || slot.storageKey), "image");
            if (slot.generationHistoryRecordId !== undefined && !isBoundedId(slot.generationHistoryRecordId)) {
                diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
                return [];
            }
            return mediaId ? [{ id: slot.id, mediaId, ...(slot.generationHistoryRecordId ? { generationHistoryRecordId: slot.generationHistoryRecordId } : {}) }] : [];
        });
    }
    if (metadata.primaryImageId !== undefined) {
        if (!isBoundedId(metadata.primaryImageId)) diagnostics.push({ code: "INVALID_IDENTIFIER", nodeId });
        else if (data.images?.some((slot) => slot.id === metadata.primaryImageId)) data.primaryImageId = metadata.primaryImageId;
        else if (!Array.isArray(metadata.images) || (metadata.images.length > 0 && !metadata.images.some((slot) => slot.id === metadata.primaryImageId))) diagnostics.push({ code: "DANGLING_PRIMARY_IMAGE_ID", nodeId });
    }
}

function isBoundedId(value: unknown): value is string {
    return typeof value === "string" && Array.from(value).length > 0 && Array.from(value).length <= MAX_CANVAS_CLOUD_IDENTIFIER_CHARACTERS;
}

function isBoundedTitle(value: unknown): value is string {
    return typeof value === "string" && Array.from(value).length <= MAX_CANVAS_CLOUD_TITLE_CHARACTERS;
}

function isBoundedText(value: unknown): value is string {
    return typeof value === "string" && utf8Bytes(value) <= MAX_CANVAS_CLOUD_TEXT_BYTES;
}

function isOpaqueMediaId(value: string) {
    return isBoundedId(value) && !/\s/u.test(value) && !/^(?:https?:|data:|blob:)/iu.test(value);
}

function isOpaqueId(value: unknown): value is string {
    return typeof value === "string" && isOpaqueMediaId(value);
}

function isGenerationCardStatus(value: unknown): value is CanvasCloudGenerationCard["status"] {
    return value === "loading" || value === "success" || value === "error" || value === "paused";
}

function isNonnegativeFinite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function utf8Bytes(value: string) {
    return new TextEncoder().encode(value).byteLength;
}
