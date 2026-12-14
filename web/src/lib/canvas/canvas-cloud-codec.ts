import { validateScenePlan } from "./scene-plan-wire";
// Decodes untrusted cloud-canvas payloads and normalizes supported legacy documents to V2.
import {
    CANVAS_CLOUD_LEGACY_SCHEMA_VERSION,
    CANVAS_CLOUD_SCHEMA_VERSION,
    MAX_CANVAS_CLOUD_DOCUMENT_BYTES,
    MAX_CANVAS_CLOUD_CONTENT_BYTES,
    MAX_CANVAS_SHARED_TEXT_BYTES,
    MAX_CANVAS_CLOUD_EDGES,
    MAX_CANVAS_CLOUD_IDENTIFIER_CHARACTERS,
    MAX_CANVAS_CLOUD_ITEMS,
    MAX_CANVAS_GENERATION_CARDS,
    MAX_CANVAS_CLOUD_NODES,
    MAX_CANVAS_CLOUD_TEXT_BYTES,
    MAX_CANVAS_CLOUD_TITLE_CHARACTERS,
    MAX_CANVAS_RECENT_EDITED_NODE_IDS,
    MAX_CANVAS_CLOUD_PANORAMA_FOV,
    MAX_CANVAS_CLOUD_PANORAMA_LATITUDE,
    MAX_CANVAS_CLOUD_PANORAMA_LONGITUDE,
    MIN_CANVAS_CLOUD_PANORAMA_FOV,
    MIN_CANVAS_CLOUD_PANORAMA_LATITUDE,
    MIN_CANVAS_CLOUD_PANORAMA_LONGITUDE,
    type CanvasCloudDocument,
    type CanvasCloudGroupNodeData,
    type CanvasCloudImageNodeData,
    type CanvasCloudMedia,
    type CanvasCloudMediaNodeData,
    type CanvasCloudVideoNodeData,
    type CanvasCloudNodeType,
    type CanvasCloudPanoramaNodeData,
    type CanvasCloudPanoramaView,
    type CanvasCloudNodeV1,
    type CanvasCloudProject,
    type CanvasCloudProjectSummary,
    type CanvasCloudSafeGenerationData,
    type CanvasCloudCommonNodeData,
    type CanvasCloudGenerationCard,
    type CanvasCloudTextNodeData,
    type CanvasValidationDetails,
} from "@/types/canvas-cloud";
import { isCanvasGroupColor } from "./canvas-group-color";
import {
    isCanvasOptionKey,
    CANVAS_CLOUD_BACKGROUND_MODES,
    CANVAS_CLOUD_GENERATION_MODES,
    CANVAS_CLOUD_GENERATION_TYPES,
    CANVAS_CLOUD_NODE_TYPES,
    CANVAS_CLOUD_REASONING_EFFORTS,
    CANVAS_CLOUD_PROMPT_DOCUMENT_FIELDS,
    CANVAS_CLOUD_SAFE_NUMBER_FIELDS,
    CANVAS_CLOUD_SAFE_STRING_FIELDS,
} from "@/lib/canvas/canvas-cloud-schema";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import { decodeCanvasEditOrder } from "./canvas-edit-order";

const NODE_TYPES = new Set<CanvasCloudNodeType>(CANVAS_CLOUD_NODE_TYPES);
const BACKGROUND_MODES = new Set<string>(CANVAS_CLOUD_BACKGROUND_MODES);
const GENERATION_MODES = new Set<string>(CANVAS_CLOUD_GENERATION_MODES);
const GENERATION_TYPES = new Set<string>(CANVAS_CLOUD_GENERATION_TYPES);
const REASONING_EFFORTS = new Set<string>(CANVAS_CLOUD_REASONING_EFFORTS);
const MEDIA_KINDS = new Set(["image", "video", "audio"]);
const STRING_FIELDS = CANVAS_CLOUD_SAFE_STRING_FIELDS;
const NUMBER_FIELDS = CANVAS_CLOUD_SAFE_NUMBER_FIELDS;
const PROMPT_DOCUMENT_FIELDS = CANVAS_CLOUD_PROMPT_DOCUMENT_FIELDS;
const COMMON_FIELDS = [...STRING_FIELDS, ...NUMBER_FIELDS, ...PROMPT_DOCUMENT_FIELDS, "generationMode", "generationType", "reasoningEffort", "referenceMediaIds", "groupId", "generationHistoryRecordId", "generationCards", "selectedGenerationCardId", "deletedGenerationCardIds"];
const TEXT_FIELDS = [...COMMON_FIELDS, "content", "fontSize", "texts", "primaryTextId"];
const IMAGE_FIELDS = [...COMMON_FIELDS, "mediaId", "retainedMedia", "images", "primaryImageId", "freeResize", "deletedImageResults"];
const MEDIA_FIELDS = [...COMMON_FIELDS, "mediaId", "retainedMedia"];
const VIDEO_FIELDS = [...MEDIA_FIELDS, "sourceMediaId"];
const PANORAMA_FIELDS = [...COMMON_FIELDS, "mediaId", "panoramaView"];
const GENERATION_CARD_KINDS = new Set(["image", "video", "audio"]);
const GENERATION_CARD_STATUSES = new Set(["loading", "success", "error", "paused"]);

export class CanvasCloudCodecError extends Error {
    constructor(readonly details: CanvasValidationDetails = { reason: "INVALID_VALUE" }, readonly code?: "CANVAS_FIELD_UNSUPPORTED") {
        super("Invalid canvas cloud response");
        this.name = "CanvasCloudCodecError";
    }
}

export function decodeCanvasCloudProjectList(value: unknown): CanvasCloudProjectSummary[] {
    const root = record(value);
    exact(root, ["projects"]);
    return arrayValue(root.projects).map(decodeCanvasCloudProjectSummary);
}

export function decodeCanvasCloudTrashList(value: unknown): import("@/types/canvas-cloud").CanvasCloudTrashProject[] {
    const root = record(value);
    exact(root, ["projects"]);
    return arrayValue(root.projects).map((value) => {
        const item = record(value);
        exact(item, ["id", "name", "nodeCount", "edgeCount", "updatedAt", "deletedAt", "expiresAt", "purgeState"]);
        const purgeState = enumValue(item.purgeState, new Set(["trashed", "cleanup_pending", "cleanup_failed"])) as import("@/types/canvas-cloud").CanvasCloudTrashProject["purgeState"];
        return {
            id: httpId(item.id),
            name: projectName(item.name),
            nodeCount: count(item.nodeCount, MAX_CANVAS_CLOUD_NODES),
            edgeCount: count(item.edgeCount, MAX_CANVAS_CLOUD_EDGES),
            updatedAt: timestamp(item.updatedAt),
            deletedAt: timestamp(item.deletedAt),
            expiresAt: timestamp(item.expiresAt),
            purgeState,
        };
    });
}

export function decodeCanvasCloudProjectEnvelope(value: unknown): CanvasCloudProject {
    const root = record(value);
    exact(root, ["project"], ["media"]);
    const project = decodeCanvasCloudProject(root.project);
    if ("media" in root) {
        const media = arrayValue(root.media).map(item => decodeCanvasCloudMedia(item, project.id));
        unique(media.map(item => item.id));
        return { ...project, media };
    }
    return project;
}

export function decodeCanvasCloudProjectSummaryEnvelope(value: unknown): CanvasCloudProjectSummary {
    const root = record(value);
    exact(root, ["project"]);
    return decodeCanvasCloudProjectSummary(root.project);
}

export function decodeCanvasCloudProjectSummary(value: unknown): CanvasCloudProjectSummary {
    const item = record(value);
    exact(item, ["id", "name", "revision", "nodeCount", "edgeCount", "updatedAt"], ["lastOpenedAt"]);
    return {
        id: httpId(item.id),
        name: projectName(item.name),
        revision: revision(item.revision),
        ...(item.lastOpenedAt !== undefined ? { lastOpenedAt: item.lastOpenedAt === null ? null : timestamp(item.lastOpenedAt) } : {}),
        nodeCount: count(item.nodeCount, MAX_CANVAS_CLOUD_NODES),
        edgeCount: count(item.edgeCount, MAX_CANVAS_CLOUD_EDGES),
        updatedAt: timestamp(item.updatedAt),
    };
}

export function decodeCanvasCloudProject(value: unknown): CanvasCloudProject {
    const item = record(value);
    exact(item, ["id", "name", "revision", "nodeCount", "edgeCount", "updatedAt", "schemaVersion", "document", "canvasBytes", "createdAt"], ["archivedDraftRevision"]);
    const summary = decodeCanvasCloudProjectSummary(pick(item, ["id", "name", "revision", "nodeCount", "edgeCount", "updatedAt"]));
    if (item.schemaVersion !== CANVAS_CLOUD_LEGACY_SCHEMA_VERSION && item.schemaVersion !== CANVAS_CLOUD_SCHEMA_VERSION) fail();
    const rawDocument = record(item.document);
    if (rawDocument.schemaVersion !== item.schemaVersion) fail();
    const document = decodeCanvasCloudDocument(item.document);
    const canvasBytes = safeInteger(item.canvasBytes, 0);
    if (summary.nodeCount !== document.nodes.length || summary.edgeCount !== document.edges.length) fail();
    return { ...summary, schemaVersion: CANVAS_CLOUD_SCHEMA_VERSION, document, canvasBytes, createdAt: timestamp(item.createdAt), ...(item.archivedDraftRevision !== undefined ? { archivedDraftRevision: revision(item.archivedDraftRevision) } : {}) };
}

export function decodeCanvasCloudDocument(value: unknown): CanvasCloudDocument {
    const root = record(value);
    exact(root, ["schemaVersion", "canvas", "nodes", "edges"], ["editOrder", "sharedText"]);
    if (root.schemaVersion !== CANVAS_CLOUD_LEGACY_SCHEMA_VERSION && root.schemaVersion !== CANVAS_CLOUD_SCHEMA_VERSION) fail();
    const canvas = decodeCanvas(root.canvas, root.schemaVersion);
    const nodes = array(root.nodes, MAX_CANVAS_CLOUD_NODES).map(decodeNode);
    if (root.schemaVersion === CANVAS_CLOUD_LEGACY_SCHEMA_VERSION
        && nodes.some(node => node.type === "image" && node.data.deletedImageResults !== undefined)) fail();
    unique(nodes.map((node) => node.id));
    const nodeIds = new Set(nodes.map((node) => node.id));
    canvas.recentEditedNodeIds = canvas.recentEditedNodeIds.filter((id) => nodeIds.has(id));
    const edges = array(root.edges, MAX_CANVAS_CLOUD_EDGES).map((value) => decodeEdge(value, nodeIds));
    unique(edges.map((edge) => edge.id));
    const document: CanvasCloudDocument = { schemaVersion: CANVAS_CLOUD_SCHEMA_VERSION, canvas, nodes, edges };
    if (root.editOrder !== undefined) {
        if (root.schemaVersion !== CANVAS_CLOUD_SCHEMA_VERSION) fail();
        try { document.editOrder = decodeCanvasEditOrder(root.editOrder); } catch { fail(); }
    }
    if (root.sharedText !== undefined) {
        if (root.schemaVersion !== 2) fail();
        const shared = record(root.sharedText);
        exact(shared, ["version", "state"]);
        if (shared.version !== 1 || typeof shared.state !== "string" || !shared.state.length
            || shared.state.length > MAX_CANVAS_SHARED_TEXT_BYTES || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(shared.state)) fail();
        document.sharedText = { version: 1, state: shared.state as string };
    }
    const bytes = utf8Bytes(JSON.stringify(document));
    const contentBytes = document.sharedText ? utf8Bytes(JSON.stringify({ ...document, sharedText: undefined })) : bytes;
    if (bytes > MAX_CANVAS_CLOUD_DOCUMENT_BYTES || contentBytes > MAX_CANVAS_CLOUD_CONTENT_BYTES) fail({ reason: "DOCUMENT_BYTES_EXCEEDED",
        actual: contentBytes > MAX_CANVAS_CLOUD_CONTENT_BYTES ? contentBytes : bytes,
        limit: contentBytes > MAX_CANVAS_CLOUD_CONTENT_BYTES ? MAX_CANVAS_CLOUD_CONTENT_BYTES : MAX_CANVAS_CLOUD_DOCUMENT_BYTES, unit: "bytes" });
    return document;
}

export function decodeCanvasCloudMedia(value: unknown, expectedProjectId: string): CanvasCloudMedia {
    const item = record(value);
    exact(item, ["id", "projectId", "mediaKind", "contentType", "byteSize", "format", "sha256", "contentPath", "createdAt", "updatedAt"], ["width", "height", "durationSeconds", "fileReference"]);
    const id = opaqueId(item.id);
    const projectId = httpId(item.projectId);
    if (projectId !== expectedProjectId || typeof item.mediaKind !== "string" || !MEDIA_KINDS.has(item.mediaKind)) fail();
    const contentPath = `/api/v1/canvas-projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(id)}`;
    const fileReference = item.fileReference === undefined ? undefined : opaqueId(item.fileReference);
    if (fileReference !== undefined && !/^file:[A-Za-z0-9][A-Za-z0-9._~:-]*$/u.test(fileReference)) fail();
    if (id.startsWith("file:") && fileReference !== id) fail();
    const filePath = fileReference ? `/api/v1/media-files/${encodeURIComponent(fileReference)}/content` : undefined;
    if (item.contentPath !== (filePath || contentPath)) fail();
    const media: CanvasCloudMedia = {
        id,
        projectId,
        mediaKind: item.mediaKind as CanvasCloudMedia["mediaKind"],
        contentType: contentType(item.contentType),
        byteSize: safeInteger(item.byteSize, 1),
        format: nonEmptyBoundedString(item.format),
        sha256: sha256(item.sha256),
        contentPath: item.contentPath as string,
        ...(fileReference ? { fileReference } : {}),
        createdAt: timestamp(item.createdAt),
        updatedAt: timestamp(item.updatedAt),
    };
    if ("width" in item) media.width = safeInteger(item.width, 1);
    if ("height" in item) media.height = safeInteger(item.height, 1);
    if ("durationSeconds" in item) media.durationSeconds = positiveFinite(item.durationSeconds);
    return media;
}

function decodeCanvas(value: unknown, schemaVersion: number): CanvasCloudDocument["canvas"] {
    const canvas = record(value);
    exact(canvas, schemaVersion === CANVAS_CLOUD_LEGACY_SCHEMA_VERSION
        ? ["backgroundMode", "showImageInfo", "viewport"]
        : ["backgroundMode", "showImageInfo", "viewport", "recentEditedNodeIds"]);
    const viewport = record(canvas.viewport);
    exact(viewport, ["x", "y", "k"]);
    if (typeof canvas.backgroundMode !== "string" || !BACKGROUND_MODES.has(canvas.backgroundMode) || typeof canvas.showImageInfo !== "boolean") fail();
    const recentEditedNodeIds = schemaVersion === CANVAS_CLOUD_LEGACY_SCHEMA_VERSION
        ? []
        : array(canvas.recentEditedNodeIds, MAX_CANVAS_RECENT_EDITED_NODE_IDS).map(boundedId);
    unique(recentEditedNodeIds);
    return { backgroundMode: canvas.backgroundMode as CanvasCloudDocument["canvas"]["backgroundMode"], showImageInfo: canvas.showImageInfo, viewport: { x: finite(viewport.x), y: finite(viewport.y), k: finite(viewport.k) }, recentEditedNodeIds };
}

function decodeNode(value: unknown): CanvasCloudNodeV1 {
    const node = record(value);
    exact(node, ["id", "type", "title", "position", "size", "data"]);
    if (typeof node.type !== "string" || !NODE_TYPES.has(node.type as CanvasCloudNodeType)) fail();
    const type = node.type as CanvasCloudNodeType;
    const position = record(node.position);
    const size = record(node.size);
    exact(position, ["x", "y"]);
    exact(size, ["width", "height"]);
    const base = { id: boundedId(node.id), title: title(node.title), position: { x: finite(position.x), y: finite(position.y) }, size: { width: finite(size.width), height: finite(size.height) } };
    if (type === "group") {
        const data = record(node.data);
        exact(data, [], ["groupColor"], "group");
        const output: CanvasCloudGroupNodeData = {};
        if ("groupColor" in data) {
            if (!isCanvasGroupColor(data.groupColor)) fail();
            output.groupColor = data.groupColor;
        }
        return { ...base, type, data: output };
    }
    if (type === "scene-plan") {
        const data = record(node.data);
        exact(data, [], [...MEDIA_FIELDS, "scenePlan", "scenePlanOutputId"], "generation");
        const output = decodeCommon(data);
        return { ...base, type, data: { ...output, ...("scenePlanOutputId" in data ? {scenePlanOutputId: opaqueId(data.scenePlanOutputId)} : {}), ...("mediaId" in data ? {mediaId: opaqueId(data.mediaId)} : {}), ...("scenePlan" in data ? {scenePlan: validateScenePlan(data.scenePlan, output.referenceMediaIds?.length ?? 0)} : {}) } };
    }
    if (type === "text") return { ...base, type, data: decodeTextData(node.data) };
    if (type === "image") return { ...base, type, data: decodeImageData(node.data) };
    if (type === "panorama:viewer") return { ...base, type, data: decodePanoramaData(node.data) };
    if (type === "video") return { ...base, type, data: decodeVideoData(node.data) };
    return { ...base, type: "audio", data: decodeMediaData(node.data) };
}

function decodeCommon(data: Record<string, unknown>): CanvasCloudCommonNodeData {
    const output: CanvasCloudCommonNodeData = {};
    for (const key of Object.keys(data)) if (isCanvasOptionKey(key)) {
        output[key] = typeof data[key] === "string" ? boundedString(data[key]) : finite(data[key]);
    }
    for (const key of STRING_FIELDS) if (key in data) output[key] = boundedString(data[key]);
    for (const key of NUMBER_FIELDS) if (key in data) output[key] = finite(data[key]);
    if ("generationMode" in data) output.generationMode = enumValue(data.generationMode, GENERATION_MODES) as CanvasCloudSafeGenerationData["generationMode"];
    if ("generationType" in data) output.generationType = enumValue(data.generationType, GENERATION_TYPES) as CanvasCloudSafeGenerationData["generationType"];
    if ("reasoningEffort" in data) output.reasoningEffort = enumValue(data.reasoningEffort, REASONING_EFFORTS) as CanvasCloudSafeGenerationData["reasoningEffort"];
    if ("groupId" in data) output.groupId = boundedId(data.groupId);
    if ("generationHistoryRecordId" in data) output.generationHistoryRecordId = boundedId(data.generationHistoryRecordId);
    if ("referenceMediaIds" in data) output.referenceMediaIds = decodeOpaqueIds(data.referenceMediaIds);
    if ("generationCards" in data) {
        output.generationCards = array(data.generationCards, MAX_CANVAS_GENERATION_CARDS).map(decodeGenerationCard);
        unique(output.generationCards.map((card) => card.id));
    }
    if ("selectedGenerationCardId" in data) {
        output.selectedGenerationCardId = opaqueId(data.selectedGenerationCardId);
    }
    if ("deletedGenerationCardIds" in data) {
        output.deletedGenerationCardIds = decodeOpaqueIds(data.deletedGenerationCardIds, MAX_CANVAS_GENERATION_CARDS);
        if (output.deletedGenerationCardIds.some((id) => output.generationCards?.some((card) => card.id === id))) fail();
    }
    if ("composerDocument" in data) {
        output.composerDocument = decodeCanvasPromptDocument(data.composerDocument, "composerDocument");
        output.composerContent = renderCanvasPromptDocument(output.composerDocument);
    }
    if ("promptDocument" in data) {
        output.promptDocument = decodeCanvasPromptDocument(data.promptDocument);
        output.prompt = renderCanvasPromptDocument(output.promptDocument);
    }
    return output;
}

function decodeGenerationCard(value: unknown): CanvasCloudGenerationCard {
    const card = record(value);
    exact(card, ["id", "kind", "status", "startedAt"], ["taskId", "finishedAt", "error", "resultIds", "failureStage"]);
    const output: CanvasCloudGenerationCard = {
        id: opaqueId(card.id),
        kind: enumValue(card.kind, GENERATION_CARD_KINDS) as CanvasCloudGenerationCard["kind"],
        status: enumValue(card.status, GENERATION_CARD_STATUSES) as CanvasCloudGenerationCard["status"],
        startedAt: nonnegativeFinite(card.startedAt),
    };
    if ("taskId" in card) output.taskId = opaqueId(card.taskId);
    if ("failureStage" in card) output.failureStage = enumValue(card.failureStage, new Set(["saving"])) as "saving";
    if ("finishedAt" in card) output.finishedAt = nonnegativeFinite(card.finishedAt);
    if ("error" in card) output.error = boundedString(card.error);
    if ("resultIds" in card) output.resultIds = decodeOpaqueIds(card.resultIds);
    return output;
}

export function decodeCanvasPromptDocument(value: unknown, field: "composerDocument" | "promptDocument" = "promptDocument"): CanvasPromptDocument {
    try {
        return decodePromptDocument(value);
    } catch (error) {
        if (error instanceof CanvasCloudCodecError) throw new CanvasCloudCodecError({ ...error.details, field });
        throw error;
    }
}

function decodePromptDocument(value: unknown): CanvasPromptDocument {
    const document = record(value);
    exact(document, ["version", "parts"]);
    if (document.version !== 1) fail();
    // A mention is prose, not another uploaded file. Bound structure by the
    // existing document byte budget, including empty parts and snippet originals.
    const bytes = utf8Bytes(JSON.stringify(document));
    if (bytes > MAX_CANVAS_CLOUD_CONTENT_BYTES) fail({ reason: "DOCUMENT_BYTES_EXCEEDED", actual: bytes, limit: MAX_CANVAS_CLOUD_CONTENT_BYTES, unit: "bytes" });
    const parts = arrayValue(document.parts).map((value) => {
        const part = record(value);
        if (part.type === "text") {
            exact(part, ["type", "text"], ["literal"]);
            if ("literal" in part && part.literal !== true) fail();
            return { type: "text" as const, text: boundedString(part.text), ...(part.literal === true ? { literal: true as const } : {}) };
        }
        if (part.type === "reference") {
            exact(part, ["type", "nodeId", "label"]);
            return { type: "reference" as const, nodeId: boundedId(part.nodeId), label: boundedString(part.label) };
        }
        if (part.type === "snippet") {
            exact(part, ["type", "id", "title", "text", "originalText"]);
            return { type: "snippet" as const, id: boundedId(part.id), title: title(part.title), text: boundedString(part.text), originalText: boundedString(part.originalText) };
        }
        fail();
    });
    const snippets = parts.filter((part) => part.type === "snippet");
    if (new Set(snippets.map((part) => part.id)).size !== snippets.length) fail({ reason: "DUPLICATE_ID" });
    const output: CanvasPromptDocument = { version: 1, parts };
    boundedString(renderCanvasPromptDocument(output));
    return output;
}

export function renderCanvasPromptDocument(document: CanvasPromptDocument): string {
    return document.parts.map((part) => (part.type === "reference" ? part.label : part.text)).join("");
}

function decodeTextData(value: unknown): CanvasCloudTextNodeData {
    const data = record(value);
    exact(data, [], TEXT_FIELDS, "generation");
    const output: CanvasCloudTextNodeData = decodeCommon(data);
    if ("content" in data) output.content = boundedString(data.content);
    if ("fontSize" in data) output.fontSize = finite(data.fontSize);
    if ("texts" in data) {
        output.texts = array(data.texts, MAX_CANVAS_CLOUD_ITEMS).map((value) => {
            const slot = record(value);
            exact(slot, ["id", "content"], ["generationHistoryRecordId"]);
            return { id: boundedId(slot.id), content: boundedString(slot.content), ...("generationHistoryRecordId" in slot ? { generationHistoryRecordId: boundedId(slot.generationHistoryRecordId) } : {}) };
        });
        unique(output.texts.map((slot) => slot.id));
    }
    if ("primaryTextId" in data) {
        output.primaryTextId = boundedId(data.primaryTextId);
        if (!output.texts?.some((slot) => slot.id === output.primaryTextId)) fail();
    }
    return output;
}

function decodeImageData(value: unknown): CanvasCloudImageNodeData {
    const data = record(value);
    exact(data, [], IMAGE_FIELDS, "generation");
    const output: CanvasCloudImageNodeData = decodeCommon(data);
    if ("deletedImageResults" in data) {
        output.deletedImageResults = array(data.deletedImageResults, MAX_CANVAS_GENERATION_CARDS * MAX_CANVAS_CLOUD_ITEMS).map(value => {
            const entry = record(value);
            exact(entry, ["taskId", "resultOrdinal"]);
            if (!Number.isSafeInteger(entry.resultOrdinal) || (entry.resultOrdinal as number) < 0) fail();
            return { taskId: opaqueId(entry.taskId), resultOrdinal: entry.resultOrdinal as number };
        });
        unique(output.deletedImageResults.map(entry => JSON.stringify([entry.taskId, entry.resultOrdinal])));
    }
    if ("mediaId" in data) output.mediaId = opaqueId(data.mediaId);
    if ("images" in data) {
        output.images = array(data.images, MAX_CANVAS_CLOUD_ITEMS).map((value) => {
            const slot = record(value);
            exact(slot, ["id", "mediaId"], ["generationHistoryRecordId"]);
            return { id: boundedId(slot.id), mediaId: opaqueId(slot.mediaId), ...("generationHistoryRecordId" in slot ? { generationHistoryRecordId: boundedId(slot.generationHistoryRecordId) } : {}) };
        });
        unique(output.images.map((slot) => slot.id));
    }
    if ("primaryImageId" in data) {
        output.primaryImageId = boundedId(data.primaryImageId);
        if (!output.images?.some((slot) => slot.id === output.primaryImageId)) fail();
    }
    if ("freeResize" in data) output.freeResize = bool(data.freeResize);
    if ("retainedMedia" in data) output.retainedMedia = decodeRetainedMedia(data.retainedMedia);
    return output;
}

function decodeMediaData(value: unknown): CanvasCloudMediaNodeData {
    const data = record(value);
    exact(data, [], MEDIA_FIELDS, "generation");
    const output: CanvasCloudMediaNodeData = decodeCommon(data);
    if ("mediaId" in data) output.mediaId = opaqueId(data.mediaId);
    if ("retainedMedia" in data) output.retainedMedia = decodeRetainedMedia(data.retainedMedia);
    return output;
}

function decodeVideoData(value: unknown): CanvasCloudVideoNodeData {
    const data = record(value);
    exact(data, [], VIDEO_FIELDS, "generation");
    const output: CanvasCloudVideoNodeData = decodeCommon(data);
    if ("mediaId" in data) output.mediaId = opaqueId(data.mediaId);
    if ("sourceMediaId" in data) output.sourceMediaId = opaqueId(data.sourceMediaId);
    if ("retainedMedia" in data) output.retainedMedia = decodeRetainedMedia(data.retainedMedia);
    return output;
}

function decodePanoramaData(value: unknown): CanvasCloudPanoramaNodeData {
    const data = record(value);
    exact(data, [], PANORAMA_FIELDS, "generation");
    const output: CanvasCloudPanoramaNodeData = decodeCommon(data);
    if ("mediaId" in data) output.mediaId = opaqueId(data.mediaId);
    if ("panoramaView" in data) output.panoramaView = decodePanoramaView(data.panoramaView);
    return output;
}

function decodePanoramaView(value: unknown): CanvasCloudPanoramaView {
    const view = record(value);
    exact(view, ["longitude", "latitude", "fov"]);
    return {
        longitude: finiteInRange(view.longitude, MIN_CANVAS_CLOUD_PANORAMA_LONGITUDE, MAX_CANVAS_CLOUD_PANORAMA_LONGITUDE),
        latitude: finiteInRange(view.latitude, MIN_CANVAS_CLOUD_PANORAMA_LATITUDE, MAX_CANVAS_CLOUD_PANORAMA_LATITUDE),
        fov: finiteInRange(view.fov, MIN_CANVAS_CLOUD_PANORAMA_FOV, MAX_CANVAS_CLOUD_PANORAMA_FOV),
    };
}

function decodeEdge(value: unknown, nodes: Set<string>) {
    const edge = record(value);
    exact(edge, ["id", "fromNodeId", "toNodeId"]);
    const output = { id: boundedId(edge.id), fromNodeId: boundedId(edge.fromNodeId), toNodeId: boundedId(edge.toNodeId) };
    if (output.fromNodeId === output.toNodeId || !nodes.has(output.fromNodeId) || !nodes.has(output.toNodeId)) fail();
    return output;
}

function decodeOpaqueIds(value: unknown, maximum = MAX_CANVAS_CLOUD_ITEMS): string[] {
    const ids = array(value, maximum).map(opaqueId);
    unique(ids);
    return ids;
}

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.prototype.toString.call(value) !== "[object Object]") fail({ reason: "INVALID_TYPE" });
    return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = [], nodeData?: "group" | "generation"): void {
    const allowed = new Set([...required, ...optional]);
    if (Object.keys(value).some(key => !allowed.has(key) && !(nodeData === "generation" && isCanvasOptionKey(key)))) {
        throw new CanvasCloudCodecError({ reason: "UNKNOWN_FIELD" }, nodeData ? "CANVAS_FIELD_UNSUPPORTED" : undefined);
    }
    if (required.some((key) => !(key in value))) fail();
}

function pick(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

function array(value: unknown, maximum: number): unknown[] {
    const values = arrayValue(value);
    if (values.length > maximum) fail({ reason: "COLLECTION_LIMIT_EXCEEDED", actual: values.length, limit: maximum, unit: "items" });
    return values;
}

function arrayValue(value: unknown): unknown[] {
    if (!Array.isArray(value)) fail({ reason: "INVALID_TYPE" });
    return value;
}

function boundedId(value: unknown): string {
    if (typeof value !== "string" || countCharacters(value) < 1 || countCharacters(value) > MAX_CANVAS_CLOUD_IDENTIFIER_CHARACTERS) fail();
    return value;
}

function httpId(value: unknown): string {
    const id = boundedId(value);
    if (/\s/u.test(id)) fail();
    return id;
}

function opaqueId(value: unknown): string {
    const id = boundedId(value);
    if (/\s/u.test(id) || /^(?:https?:|data:|blob:)/iu.test(id)) fail();
    return id;
}

function title(value: unknown): string {
    if (typeof value !== "string" || countCharacters(value) > MAX_CANVAS_CLOUD_TITLE_CHARACTERS) fail();
    return value;
}

function projectName(value: unknown): string {
    if (typeof value !== "string" || value.trim() !== value || countCharacters(value) < 1 || countCharacters(value) > MAX_CANVAS_CLOUD_TITLE_CHARACTERS) fail();
    return value;
}

function boundedString(value: unknown): string {
    if (typeof value !== "string") fail({ reason: "INVALID_TYPE" });
    // UTF-8 uses at most three bytes per UTF-16 code unit, including lone surrogates.
    if (value.length * 3 <= MAX_CANVAS_CLOUD_TEXT_BYTES) return value;
    const actual = utf8Bytes(value);
    if (actual > MAX_CANVAS_CLOUD_TEXT_BYTES) fail({ reason: "TEXT_BYTES_EXCEEDED", actual, limit: MAX_CANVAS_CLOUD_TEXT_BYTES, unit: "bytes" });
    return value;
}

function nonEmptyBoundedString(value: unknown): string {
    const text = boundedString(value);
    if (!text.trim()) fail();
    return text;
}

function contentType(value: unknown): string {
    const text = nonEmptyBoundedString(value);
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(text)) fail();
    return text;
}

function finite(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) fail();
    return value;
}

function nonnegativeFinite(value: unknown): number {
    const number = finite(value);
    if (number < 0) fail();
    return number;
}

function finiteInRange(value: unknown, minimum: number, maximum: number): number {
    const number = finite(value);
    if (number < minimum || number > maximum) fail();
    return number;
}

function positiveFinite(value: unknown): number {
    const number = finite(value);
    if (number <= 0) fail();
    return number;
}

function safeInteger(value: unknown, minimum: number): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) fail();
    return value;
}

function count(value: unknown, maximum: number): number {
    const number = safeInteger(value, 0);
    if (number > maximum) fail();
    return number;
}

function bool(value: unknown): boolean {
    if (typeof value !== "boolean") fail();
    return value;
}

function enumValue(value: unknown, choices: Set<string>): string {
    if (typeof value !== "string" || !choices.has(value)) fail();
    return value;
}

function revision(value: unknown): string {
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) fail();
    return value;
}

function sha256(value: unknown): string {
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) fail();
    return value;
}

function timestamp(value: unknown): string {
    if (typeof value !== "string") fail();
    const parsed = new Date(value);
    if (Number.isNaN(parsed.valueOf()) || parsed.toISOString() !== value) fail();
    return value;
}

function unique(values: string[]): void {
    if (new Set(values).size !== values.length) fail();
}

function countCharacters(value: string): number {
    return Array.from(value).length;
}

function utf8Bytes(value: string): number {
    return new TextEncoder().encode(value).byteLength;
}

function fail(details?: CanvasValidationDetails): never {
    throw new CanvasCloudCodecError(details);
}

function decodeRetainedMedia(value: unknown) {
    const slots = array(value, MAX_CANVAS_GENERATION_CARDS * MAX_CANVAS_CLOUD_ITEMS).map(value => {
        const slot = record(value);
        exact(slot, ["id", "mediaId"], ["generationHistoryRecordId"]);
        return { id: boundedId(slot.id), mediaId: opaqueId(slot.mediaId), ...("generationHistoryRecordId" in slot ? { generationHistoryRecordId: boundedId(slot.generationHistoryRecordId) } : {}) };
    });
    unique(slots.map(slot => slot.id));
    return slots;
}
