import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import i18n from "@/i18n";
import { selectedCanvasGenerationCardView } from "@/lib/canvas/canvas-generation-cards";
import { getNodeDefinition, isBuiltinNodeType } from "@/lib/canvas/node-registry";
import { getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { imageToDataUrl } from "@/services/image-storage";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type CanvasResourceKind = "image" | "video" | "audio" | "text";

export type CanvasResourceReference = {
    id: string;
    nodeId: string;
    kind: CanvasResourceKind;
    label: string;
    title: string;
    previewUrl?: string;
    storageKey?: string;
    text?: string;
    active: boolean;
    /** Only a direct upstream edge can be replaced without changing a whole group. */
    replaceable?: boolean;
};

export type CanvasMentionReferenceContext = {
    language?: string;
    registryVersion?: number;
};

export type CanvasMentionReferenceGetter = (node: CanvasNodeData) => CanvasResourceReference[];

type MentionNodeSnapshot = {
    id: string;
    type: string;
    title: string;
    metadata: CanvasNodeData["metadata"];
    pluginNode?: CanvasNodeData;
};

type MentionSelectorSnapshot = {
    nodes: MentionNodeSnapshot[];
    connections: CanvasConnection[];
    language: string | undefined;
    registryVersion: number | undefined;
};

type ResourceProjection = {
    kind: CanvasResourceKind;
    previewUrl?: string;
    text?: string;
};

/**
 * Builds one page-level selector whose getter and result arrays survive
 * built-in node geometry updates. Call the selector once per document render,
 * then call the returned getter for individual visible nodes.
 */
export function createCanvasMentionReferenceSelector() {
    let snapshot: MentionSelectorSnapshot | null = null;
    let getter: CanvasMentionReferenceGetter = () => [];

    return (nodes: CanvasNodeData[], connections: CanvasConnection[], context: CanvasMentionReferenceContext = {}): CanvasMentionReferenceGetter => {
        const language = context.language ?? i18n.resolvedLanguage ?? i18n.language;
        if (snapshot && sameMentionSemantics(snapshot, nodes, connections, language, context.registryVersion)) return getter;

        snapshot = {
            nodes: nodes.map(snapshotMentionNode),
            connections: connections.map((connection) => ({ ...connection })),
            language,
            registryVersion: context.registryVersion,
        };
        getter = buildMentionReferenceGetter(nodes, connections);
        return getter;
    };
}

export function buildNodeMentionReferences(node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return buildMentionReferenceGetter(nodes, connections)(node);
}

export function buildCanvasResourceReferences(nodes: CanvasNodeData[]) {
    return labelResourceNodes(nodes, true);
}

export function buildCanvasMentionCandidates(activeReferences: CanvasResourceReference[], canvasReferences: CanvasResourceReference[], nodeId: string) {
    const activeByNodeId = new Map(activeReferences.map((reference) => [reference.nodeId, reference]));
    const counts: Record<CanvasResourceKind, number> = { image: 0, video: 0, audio: 0, text: 0 };
    activeReferences.forEach((reference) => { counts[reference.kind] += 1; });
    const nextLabels: Record<CanvasResourceKind, string> = {
        image: canvasReferenceLabel("image", counts.image),
        video: canvasReferenceLabel("video", counts.video),
        audio: canvasReferenceLabel("audio", counts.audio),
        text: canvasReferenceLabel("text", counts.text),
    };
    const inactive = canvasReferences.flatMap((reference) => {
        if (reference.nodeId === nodeId || activeByNodeId.has(reference.nodeId)) return [];
        return [{ ...reference, label: nextLabels[reference.kind], active: false }];
    });
    return [...activeReferences, ...inactive];
}

export async function resolveCanvasReferenceImages(references: CanvasResourceReference[], nodes: CanvasNodeData[]) {
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    return Promise.all(references.filter((reference) => reference.kind === "image").map(async (reference) => {
        const node = nodesById.get(reference.nodeId);
        if (!node) throw new Error(i18n.t("agent.composer.mentions.resourceMissing", { title: reference.title }));
        if (isCanvasGenerationResultUnavailable(node)) throw new Error("参考节点尚未显示可用结果，请先选择成功记录");
        const metadata = node.metadata;
        const dataUrl = await imageToDataUrl({ storageKey: metadata?.storageKey, url: reference.previewUrl });
        if (!dataUrl.startsWith("data:image/")) throw new Error(i18n.t("agent.composer.mentions.imageReadFailed", { title: reference.title }));
        const meta = metadata?.naturalWidth && metadata.naturalHeight
            ? { width: metadata.naturalWidth, height: metadata.naturalHeight, mimeType: metadata.mimeType || dataUrl.match(/^data:([^;]+)/)?.[1] || "image/png" }
            : await readImageMeta(dataUrl);
        return {
            id: `canvas:${node.id}`,
            name: reference.title,
            type: metadata?.mimeType || meta.mimeType,
            size: metadata?.bytes || getDataUrlByteSize(dataUrl),
            width: meta.width,
            height: meta.height,
            url: reference.previewUrl || dataUrl,
            dataUrl,
        };
    }));
}

export function getMentionResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const ownInputs = expandGroupResourceNodes(getContextInputNodes(nodeId, nodes, connections), nodes);
    if (ownInputs.length) return ownInputs;
    const node = nodes.find((item) => item.id === nodeId);
    return node && isResourceNode(node) ? [node] : [];
}

export function getGenerationResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return getContextInputNodes(nodeId, nodes, connections);
}

function getContextInputNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return connections
        .filter((connection) => connection.toNodeId === nodeId)
        .map((connection) => nodes.find((node) => node.id === connection.fromNodeId))
        .filter((node): node is CanvasNodeData => Boolean(node && isCanvasReferenceNode(node, nodes)));
}

function snapshotMentionNode(node: CanvasNodeData): MentionNodeSnapshot {
    return {
        id: node.id,
        type: node.type,
        title: node.title,
        metadata: node.metadata,
        ...(isBuiltinNodeType(node.type) ? {} : { pluginNode: node }),
    };
}

function sameMentionSemantics(
    snapshot: MentionSelectorSnapshot,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    language: string | undefined,
    registryVersion: number | undefined,
) {
    if (snapshot.language !== language || snapshot.registryVersion !== registryVersion || snapshot.nodes.length !== nodes.length || snapshot.connections.length !== connections.length) return false;
    for (let index = 0; index < nodes.length; index += 1) {
        const previous = snapshot.nodes[index];
        const current = nodes[index];
        if (previous.id !== current.id || previous.type !== current.type || previous.title !== current.title || previous.metadata !== current.metadata) return false;
        // Plugin resource callbacks receive the complete node, so geometry can
        // affect their output even though built-in references ignore geometry.
        if (previous.pluginNode && previous.pluginNode !== current) return false;
    }
    for (let index = 0; index < connections.length; index += 1) {
        const previous = snapshot.connections[index];
        const current = connections[index];
        if (previous.id !== current.id || previous.fromNodeId !== current.fromNodeId || previous.toNodeId !== current.toNodeId) return false;
    }
    return true;
}

function buildMentionReferenceGetter(nodes: CanvasNodeData[], connections: CanvasConnection[]): CanvasMentionReferenceGetter {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const projectionById = new Map<string, ResourceProjection>();
    const groupResourcesById = new Map<string, CanvasNodeData[]>();

    nodes.forEach((node) => {
        const projection = projectResource(node);
        if (!projection) return;
        projectionById.set(node.id, projection);
        const groupId = node.metadata?.groupId;
        if (!groupId) return;
        const resources = groupResourcesById.get(groupId);
        if (resources) resources.push(node);
        else groupResourcesById.set(groupId, [node]);
    });

    const incomingByNodeId = new Map<string, CanvasNodeData[]>();
    connections.forEach((connection) => {
        const source = nodeById.get(connection.fromNodeId);
        const groupResources = source?.type === CanvasNodeType.Group ? groupResourcesById.get(source.id) : undefined;
        if (!source || (!projectionById.has(source.id) && !groupResources?.length)) return;
        const incoming = incomingByNodeId.get(connection.toNodeId);
        if (incoming) incoming.push(source);
        else incomingByNodeId.set(connection.toNodeId, [source]);
    });

    const referencesByNodeId = new Map<string, CanvasResourceReference[]>();
    return (node) => {
        const cached = referencesByNodeId.get(node.id);
        if (cached) return cached;
        const ownInputs = incomingByNodeId.get(node.id) || [];
        const directlyReplaceable = new Set(ownInputs.filter((input) => input.type !== CanvasNodeType.Group).map((input) => input.id));
        const expanded = ownInputs.flatMap((input) => input.type === CanvasNodeType.Group ? groupResourcesById.get(input.id) || [] : [input]);
        const resources = expanded.length
            ? [...new Map(expanded.map((resource) => [resource.id, resource])).values()]
            : nodeById.get(node.id) && projectionById.has(node.id)
                ? [nodeById.get(node.id)!]
                : [];
        const references = labelResourceNodes(resources, true, projectionById).map((reference) => ({
            ...reference,
            replaceable: directlyReplaceable.has(reference.nodeId),
        }));
        referencesByNodeId.set(node.id, references);
        return references;
    };
}

function hasGroupResources(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    return node.type === CanvasNodeType.Group && getGroupResourceNodes(node.id, nodes).length > 0;
}

export function isCanvasReferenceNode(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    return isResourceNode(node) || hasGroupResources(node, nodes);
}

function expandGroupResourceNodes(inputNodes: CanvasNodeData[], nodes: CanvasNodeData[]) {
    const resources = inputNodes.flatMap((node) => (node.type === CanvasNodeType.Group ? getGroupResourceNodes(node.id, nodes) : [node]));
    return [...new Map(resources.map((node) => [node.id, node])).values()];
}

export function getGroupResourceNodes(groupId: string, nodes: CanvasNodeData[]) {
    return nodes.filter((node) => node.metadata?.groupId === groupId && isResourceNode(node));
}

function labelResourceNodes(nodes: CanvasNodeData[], active: boolean, projections?: Map<string, ResourceProjection>) {
    const counts: Record<CanvasResourceKind, number> = { image: 0, video: 0, audio: 0, text: 0 };
    return nodes.flatMap((node): CanvasResourceReference[] => {
        const projection = projections?.get(node.id) || projectResource(node);
        if (!projection) return [];
        const kind = projection.kind;
        const index = counts[kind]++;
        const label = canvasReferenceLabel(kind, index);
        return [
            {
                id: node.id,
                nodeId: node.id,
                kind,
                label,
                title: node.title || label,
                previewUrl: projection.previewUrl,
                storageKey: node.metadata?.storageKey,
                text: projection.text,
                active,
            },
        ];
    });
}

export function canvasReferenceLabel(kind: CanvasResourceKind, index: number) {
    if (kind === "image") return imageReferenceLabel(index);
    if (kind === "video") return i18n.t("canvas.references.video") + ` ${index + 1}`;
    if (kind === "audio") return i18n.t("canvas.references.audio") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function isResourceNode(node: CanvasNodeData) {
    return Boolean(resourceKind(node));
}

function resourceText(node: CanvasNodeData, resource = readDeclaredResource(node)): string | undefined {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt;
    return resource?.kind === "text" ? resource.text : undefined;
}

export function isCanvasGenerationResultUnavailable(node: CanvasNodeData) {
    return Boolean(selectedCanvasGenerationCardView(node));
}

function resourceKind(node: CanvasNodeData, resource = readDeclaredResource(node)): CanvasResourceKind | null {
    if (isCanvasGenerationResultUnavailable(node)) return null;
    if (node.type === CanvasNodeType.Image && (node.metadata?.content || node.metadata?.storageKey)) return "image";
    if (node.type === CanvasNodeType.Video && (node.metadata?.content || node.metadata?.storageKey)) return "video";
    if (node.type === CanvasNodeType.Audio && (node.metadata?.content || node.metadata?.storageKey)) return "audio";
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)?.trim()) return "text";
    // Plugin nodes declare their input eligibility through definition.resource.
    return resource?.kind || null;
}

function projectResource(node: CanvasNodeData): ResourceProjection | null {
    const resource = readDeclaredResource(node);
    const kind = resourceKind(node, resource);
    return kind ? { kind, previewUrl: node.metadata?.content || resource?.url, text: resourceText(node, resource) } : null;
}

function readDeclaredResource(node: CanvasNodeData) {
    return getNodeDefinition(node.type)?.resource?.(node) || null;
}
