import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { getNodeDefinition } from "./node-registry";

type AudioSourcePatch = Pick<NonNullable<CanvasNodeData["metadata"]>, "audioVoiceSourceMode" | "audioVoiceSourceType" | "audioVoiceLibraryEntryId" | "audioCloneSampleAssetId" | "audioCloneConsentConfirmed">;

export const emptyAudioSource: AudioSourcePatch = {
    audioVoiceSourceMode: "library", audioVoiceSourceType: "", audioVoiceLibraryEntryId: "",
    audioCloneSampleAssetId: "", audioCloneConsentConfirmed: "false",
};

export function isAudioSourceSelection(patch: Partial<AudioSourcePatch>) {
    return patch.audioVoiceLibraryEntryId !== undefined || patch.audioCloneSampleAssetId !== undefined;
}

// Event-time inspection only. Include empty/pending audio nodes: a later result
// must not silently reintroduce a second source after a library selection.
function sourceMembers(source: CanvasNodeData, nodes: CanvasNodeData[]) {
    return source.type === CanvasNodeType.Group ? nodes.filter(node => node.metadata?.groupId === source.id) : [source];
}
function sourceKind(node: CanvasNodeData) {
    if ([CanvasNodeType.Audio, CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Text].includes(node.type as CanvasNodeType)) return node.type;
    return getNodeDefinition(node.type)?.resource?.(node)?.kind;
}

export function audioInputConnections(targetId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    return connections.flatMap(connection => {
        if (connection.toNodeId !== targetId) return [];
        const source = byId.get(connection.fromNodeId);
        if (!source) return [];
        const members = sourceMembers(source, nodes);
        if (!members.some(node => sourceKind(node) === "audio")) return [];
        return [{ connection, members, mixed: members.some(node => { const kind = sourceKind(node); return kind && kind !== "audio"; }) }];
    });
}

export function planAudioLibrarySelection(targetId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], patch: Partial<AudioSourcePatch>) {
    const inputs = audioInputConnections(targetId, nodes, connections);
    if (!patch.audioVoiceLibraryEntryId && !patch.audioCloneSampleAssetId) return {
        ok: true as const, connections, removedNodeIds: new Set<string>(),
        patch: { ...patch, ...emptyAudioSource, ...(inputs.length ? { audioVoiceSourceMode: "sample", audioVoiceSourceType: "voice_clone" } : {}) },
    };
    if (inputs.some(input => input.mixed)) return { ok: false as const, message: "当前组连线还包含其他素材，请先断开组连线再选择音色" };
    const removed = new Set(inputs.map(input => input.connection.id));
    const removedNodeIds = new Set(inputs.flatMap(input => [input.connection.fromNodeId, ...input.members.map(node => node.id)]));
    return { ok: true as const, connections: removed.size ? connections.filter(edge => !removed.has(edge.id)) : connections, removedNodeIds, patch };
}

export function audioConnectionSourcePatch(targetId: string, nodes: CanvasNodeData[], previous: CanvasConnection[], next: CanvasConnection[]): AudioSourcePatch | undefined {
    const target = nodes.find(node => node.id === targetId);
    if (target?.type !== CanvasNodeType.Audio || target.metadata?.audioVoiceAction === "voice_design") return;
    const existing = new Set(previous.map(edge => edge.id));
    if (!audioInputConnections(targetId, nodes, next).some(input => !existing.has(input.connection.id))) return;
    return { ...emptyAudioSource, audioVoiceSourceMode: "sample", audioVoiceSourceType: "voice_clone" };
}

// A removed source must not retain its consent or an invisible sample mode.
// Restrict work to destinations of removed edges, retaining other node objects.
export function resetDisconnectedAudioSources(nodes: CanvasNodeData[], previous: CanvasConnection[], next: CanvasConnection[]) {
    const retained = new Set(next.map(edge => edge.id));
    const targets = new Set(previous.filter(edge => !retained.has(edge.id)).map(edge => edge.toNodeId));
    if (!targets.size) return nodes;
    return nodes.map(node => {
        if (!targets.has(node.id) || node.type !== CanvasNodeType.Audio || node.metadata?.audioVoiceAction === "voice_design"
            || node.metadata?.audioVoiceSourceMode !== "sample" || node.metadata.audioCloneSampleAssetId
            || audioInputConnections(node.id, nodes, next).length) return node;
        return { ...node, metadata: { ...node.metadata, ...emptyAudioSource } };
    });
}
