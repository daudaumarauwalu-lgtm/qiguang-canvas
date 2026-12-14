import { getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type CanvasVideoEditDurationLimit = {
    enabled?: boolean;
    minSeconds?: number;
    maxSeconds?: number;
};

export type CanvasVideoEditConnectionCleanupPlan = {
    connections: CanvasConnection[];
    removedSourceNodeIds: string[];
    removedReferenceNodeIds: string[];
    messages: string[];
};

export function planCanvasVideoEditConnectionCleanup({
    nodes,
    connections,
    targetNodeId,
    limit,
}: {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    targetNodeId: string;
    limit: CanvasVideoEditDurationLimit | null | undefined;
}): CanvasVideoEditConnectionCleanupPlan {
    const normalized = normalizeLimit(limit);
    if (!normalized) return { connections, removedSourceNodeIds: [], removedReferenceNodeIds: [], messages: [] };

    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const resourceNodes = (sourceNodeId: string) => {
        const source = nodesById.get(sourceNodeId);
        return source?.type === CanvasNodeType.Group ? getGroupResourceNodes(source.id, nodes) : source ? [source] : [];
    };
    const invalidBySource = new Map<string, { node: CanvasNodeData; seconds: number }>();
    for (const connection of connections) {
        if (connection.toNodeId !== targetNodeId) continue;
        const invalid = resourceNodes(connection.fromNodeId).find((node) => {
            if (node.type !== CanvasNodeType.Video) return false;
            const seconds = Number(node.metadata?.durationMs) / 1000;
            return Number.isFinite(seconds) && seconds > 0 && (seconds < normalized.minSeconds || seconds > normalized.maxSeconds);
        });
        if (invalid) invalidBySource.set(connection.fromNodeId, { node: invalid, seconds: Number(invalid.metadata?.durationMs) / 1000 });
    }
    if (!invalidBySource.size) return { connections, removedSourceNodeIds: [], removedReferenceNodeIds: [], messages: [] };

    const removedSourceNodeIds = [...invalidBySource.keys()];
    const removedSourceSet = new Set(removedSourceNodeIds);
    const nextConnections = connections.filter((connection) => connection.toNodeId !== targetNodeId || !removedSourceSet.has(connection.fromNodeId));
    const stillConnectedReferences = new Set(nextConnections
        .filter((connection) => connection.toNodeId === targetNodeId)
        .flatMap((connection) => resourceNodes(connection.fromNodeId).map((node) => node.id)));
    const removedReferenceNodeIds = removedSourceNodeIds
        .flatMap((sourceNodeId) => resourceNodes(sourceNodeId).map((node) => node.id))
        .filter((nodeId, index, all) => !stillConnectedReferences.has(nodeId) && all.indexOf(nodeId) === index);
    const messages = [...invalidBySource.values()].map(({ node, seconds }) =>
        `视频编辑仅支持 ${formatSeconds(normalized.minSeconds)}-${formatSeconds(normalized.maxSeconds)} 秒的输入视频，已自动断开“${node.title || '未命名视频'}”（当前 ${formatSeconds(seconds)} 秒）。`,
    );
    return { connections: nextConnections, removedSourceNodeIds, removedReferenceNodeIds, messages };
}

function normalizeLimit(limit: CanvasVideoEditDurationLimit | null | undefined) {
    if (limit?.enabled !== true) return null;
    const minSeconds = Number(limit.minSeconds);
    const maxSeconds = Number(limit.maxSeconds);
    if (!Number.isFinite(minSeconds) || !Number.isFinite(maxSeconds) || minSeconds < 0 || maxSeconds <= 0 || minSeconds > maxSeconds) return null;
    return { minSeconds, maxSeconds };
}

function formatSeconds(value: number) {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
