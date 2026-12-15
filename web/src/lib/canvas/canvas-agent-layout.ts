import { nanoid } from "nanoid";

import type { CanvasAgentOp, CanvasAgentSnapshot } from "./canvas-agent-ops";
import type { CanvasNodeData, CanvasNodeMetadata, CanvasNodeTypeId } from "@/types/canvas";

export type PositionedRect = {
    id: string;
    position: { x: number; y: number };
    size: { width: number; height: number };
};

export type AgentWorkflowNodeInput = {
    key: string;
    id?: string;
    nodeType?: CanvasNodeTypeId;
    title?: string;
    text?: string;
    prompt?: string;
    aspectRatio?: string;
    size?: string;
    width?: number;
    height?: number;
    model?: string;
    quality?: string;
    count?: number;
    seconds?: string;
    vquality?: string;
    videoMode?: string;
    generateAudio?: boolean;
    watermark?: boolean;
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioInstructions?: string;
    generationMode?: "text" | "image" | "video" | "audio";
    referenceNodeIds?: string[];
    fromKeys?: string[];
    autoRun?: boolean;
    metadata?: Record<string, unknown>;
};

export type AgentWorkflowEdgeInput = {
    from: string;
    to: string;
};

export type AgentWorkflowInput = {
    nodes: AgentWorkflowNodeInput[];
    edges?: AgentWorkflowEdgeInput[];
    gap?: number;
    focusViewport?: boolean;
};

export type AgentWorkflowResult = {
    ops: CanvasAgentOp[];
    createdNodes: Array<{
        key: string;
        id: string;
        nodeType: CanvasNodeTypeId;
        title: string;
        position: { x: number; y: number };
        width: number;
        height: number;
    }>;
    createdConnections: Array<{ fromNodeId: string; toNodeId: string }>;
};

const DEFAULT_GAP = 48;

export function snapshotToPositionedRects(nodes: readonly CanvasNodeData[]): PositionedRect[] {
    return nodes.map((node) => ({
        id: node.id,
        position: { x: node.position?.x || 0, y: node.position?.y || 0 },
        size: { width: Math.max(80, node.width || 340), height: Math.max(60, node.height || 240) },
    }));
}

/** Place a new node inside a target column by shifting downward to avoid overlaps. */
export function placeAgentCanvasNodeInColumn(
    nodes: readonly PositionedRect[],
    origin: { x: number; y: number },
    size: PositionedRect["size"],
    gap = DEFAULT_GAP,
) {
    const safeGap = Math.max(0, Number.isFinite(gap) ? gap : DEFAULT_GAP);
    const x = origin.x;
    let y = origin.y;
    const column = nodes
        .filter((node) => node.position.x < x + size.width + safeGap && node.position.x + node.size.width + safeGap > x)
        .sort((a, b) => a.position.y - b.position.y);
    for (const node of column) {
        if (y + size.height + safeGap <= node.position.y) break;
        if (y < node.position.y + node.size.height + safeGap) {
            y = node.position.y + node.size.height + safeGap;
        }
    }
    return { x, y };
}

/** Place a new node to the right of its upstream sources (or to the right of existing nodes when root). */
export function placeAgentCanvasNode(
    nodes: readonly PositionedRect[],
    sourceIds: readonly string[],
    size: PositionedRect["size"],
    gap = DEFAULT_GAP,
) {
    const safeGap = Math.max(0, Number.isFinite(gap) ? gap : DEFAULT_GAP);
    const sources = [...new Set(sourceIds)]
        .map((id) => nodes.find((candidate) => candidate.id === id))
        .filter((node): node is PositionedRect => Boolean(node));
    const x = sources.length
        ? Math.max(...sources.map((node) => node.position.x + node.size.width)) + safeGap
        : nodes.length
          ? Math.max(...nodes.map((node) => node.position.x + node.size.width)) + safeGap
          : 0;
    const initialY = sources.length ? Math.min(...sources.map((node) => node.position.y)) : 0;
    return placeAgentCanvasNodeInColumn(nodes, { x, y: initialY }, size, safeGap);
}

/** Compute balanced canvas card dimensions from an aspect ratio or node type. */
export function agentCanvasGenerationSize(aspectRatio: unknown, nodeType: CanvasNodeTypeId = "image") {
    if (nodeType === "text") return { width: 340, height: 240 };
    if (nodeType === "audio") return { width: 360, height: 200 };
    const match = typeof aspectRatio === "string" ? aspectRatio.match(/^(\d+(?:\.\d+)?)[x:](\d+(?:\.\d+)?)$/) : null;
    const ratio = match ? Number(match[1]) / Number(match[2]) : 0;
    if (!Number.isFinite(ratio) || ratio < 0.25 || ratio > 4) return { width: 480, height: 320 };
    return ratio >= 1 ? { width: 480, height: Math.round(480 / ratio) } : { width: Math.round(480 * ratio), height: 480 };
}

/** Build batched create/connect/layout/run ops for a multi-node Agent workflow DAG. */
export function buildAgentWorkflowOps(
    snapshot: Pick<CanvasAgentSnapshot, "nodes" | "connections" | "viewport">,
    input: AgentWorkflowInput,
    defaultGap = DEFAULT_GAP,
): AgentWorkflowResult {
    const items = Array.isArray(input.nodes) ? input.nodes : [];
    const safeGap = Math.max(16, Number.isFinite(input.gap) ? Number(input.gap) : defaultGap || DEFAULT_GAP);
    const virtualNodes = snapshotToPositionedRects(snapshot.nodes);
    const usedIds = new Set(virtualNodes.map((n) => n.id));
    const keyToId = new Map<string, string>();
    const itemByKey = new Map<string, AgentWorkflowNodeInput>();

    items.forEach((item, index) => {
        const key = String(item.key || `step_${index + 1}`);
        const requestedId = item.id?.trim();
        const nodeType = item.nodeType || "text";
        const id = requestedId && !usedIds.has(requestedId) ? requestedId : `${nodeType}-${nanoid(8)}`;
        usedIds.add(id);
        keyToId.set(key, id);
        itemByKey.set(key, { ...item, key });
    });

    // Collect normalized key -> upstream key dependencies from both `fromKeys` and `edges`.
    const upstreamKeysByKey = new Map<string, string[]>();
    for (const item of items) {
        const key = String(item.key || "");
        const deps = Array.isArray(item.fromKeys) ? item.fromKeys.filter((k) => itemByKey.has(k) && k !== key) : [];
        upstreamKeysByKey.set(key, [...new Set(deps)]);
    }
    for (const edge of input.edges || []) {
        if (itemByKey.has(edge.from) && itemByKey.has(edge.to) && edge.from !== edge.to) {
            const list = upstreamKeysByKey.get(edge.to) || [];
            if (!list.includes(edge.from)) list.push(edge.from);
            upstreamKeysByKey.set(edge.to, list);
        }
    }

    // Topological order preserving original declaration order when possible.
    const orderedKeys: string[] = [];
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const visit = (key: string) => {
        if (visited.has(key)) return;
        if (visiting.has(key)) return;
        visiting.add(key);
        for (const dep of upstreamKeysByKey.get(key) || []) {
            visit(dep);
        }
        visiting.delete(key);
        visited.add(key);
        orderedKeys.push(key);
    };
    for (const item of items) visit(String(item.key || ""));

    const rootBatchOriginX = virtualNodes.length
        ? Math.max(...virtualNodes.map((node) => node.position.x + node.size.width)) + safeGap
        : 0;

    const ops: CanvasAgentOp[] = [];
    const runOps: CanvasAgentOp[] = [];
    const createdNodes: AgentWorkflowResult["createdNodes"] = [];
    const createdConnections: AgentWorkflowResult["createdConnections"] = [];
    const seenEdges = new Set(snapshot.connections.map((c) => `${c.fromNodeId}=>${c.toNodeId}`));

    for (const key of orderedKeys) {
        const item = itemByKey.get(key)!;
        const nodeId = keyToId.get(key)!;
        const nodeType: CanvasNodeTypeId = item.nodeType || "text";
        const defaultSize = agentCanvasGenerationSize(item.aspectRatio || item.size, nodeType);
        const width = Math.max(120, Math.round(item.width || defaultSize.width));
        const height = Math.max(80, Math.round(item.height || defaultSize.height));

        const resolvedUpstreamIds: string[] = [];
        for (const depKey of upstreamKeysByKey.get(key) || []) {
            const depId = keyToId.get(depKey);
            if (depId) resolvedUpstreamIds.push(depId);
        }
        for (const refId of item.referenceNodeIds || []) {
            if (typeof refId === "string" && refId.trim() && !resolvedUpstreamIds.includes(refId)) {
                resolvedUpstreamIds.push(refId.trim());
            }
        }
        for (const edge of input.edges || []) {
            if (edge.to === key && !itemByKey.has(edge.from) && usedIds.has(edge.from) && !resolvedUpstreamIds.includes(edge.from)) {
                resolvedUpstreamIds.push(edge.from);
            }
        }

        const position = resolvedUpstreamIds.length
            ? placeAgentCanvasNode(virtualNodes, resolvedUpstreamIds, { width, height }, safeGap)
            : placeAgentCanvasNodeInColumn(virtualNodes, { x: rootBatchOriginX, y: 0 }, { width, height }, safeGap);

        virtualNodes.push({ id: nodeId, position, size: { width, height } });

        const rawPrompt = typeof item.prompt === "string" ? item.prompt : typeof item.text === "string" ? item.text : "";
        const mentionedIds = new Set([...rawPrompt.matchAll(/@\[node:([\w-]+)\]/g)].map((m) => m[1]));
        const refTokens = resolvedUpstreamIds.filter((id) => !mentionedIds.has(id)).map((id) => `@[node:${id}]`);
        const promptWithRefs = item.generationMode || item.autoRun
            ? [rawPrompt, ...refTokens].filter((part) => part.trim()).join("\n")
            : rawPrompt;

        const metadata: CanvasNodeMetadata = cleanObject({
            content: typeof item.text === "string" ? item.text : typeof item.prompt === "string" && nodeType === "text" ? item.prompt : "",
            status: "idle",
            fontSize: nodeType === "text" ? 14 : undefined,
            prompt: promptWithRefs || undefined,
            generationMode: item.generationMode,
            model: item.model,
            size: item.size,
            quality: item.quality,
            count: item.count,
            seconds: item.seconds,
            vquality: item.vquality,
            videoMode: item.videoMode,
            generateAudio: item.generateAudio === undefined ? undefined : String(item.generateAudio),
            watermark: item.watermark === undefined ? undefined : String(item.watermark),
            audioVoice: item.audioVoice,
            audioFormat: item.audioFormat,
            audioSpeed: item.audioSpeed,
            audioInstructions: item.audioInstructions,
            ...(item.metadata || {}),
        }) as CanvasNodeMetadata;

        const title = item.title?.trim() || defaultTitleForType(nodeType, item.generationMode);
        ops.push({
            type: "add_node",
            id: nodeId,
            nodeType,
            title,
            position,
            width,
            height,
            metadata,
        });
        createdNodes.push({ key, id: nodeId, nodeType, title, position, width, height });

        for (const fromNodeId of resolvedUpstreamIds) {
            const edgeKey = `${fromNodeId}=>${nodeId}`;
            if (seenEdges.has(edgeKey)) continue;
            seenEdges.add(edgeKey);
            ops.push({ type: "connect_nodes", fromNodeId, toNodeId: nodeId });
            createdConnections.push({ fromNodeId, toNodeId: nodeId });
        }

        if (item.autoRun) {
            const rawMode = String(item.generationMode || nodeType);
            const mode: "text" | "image" | "video" | "audio" =
                rawMode === "text" || rawMode === "video" || rawMode === "audio" ? rawMode : "image";
            runOps.push({
                type: "run_generation",
                nodeId,
                mode,
                prompt: promptWithRefs || rawPrompt,
            });
        }
    }

    // Handle any extra edges pointing between existing/created nodes where `to` was not in `items`
    for (const edge of input.edges || []) {
        const fromNodeId = keyToId.get(edge.from) || edge.from;
        const toNodeId = keyToId.get(edge.to) || edge.to;
        if (!usedIds.has(fromNodeId) || !usedIds.has(toNodeId) || fromNodeId === toNodeId) continue;
        const edgeKey = `${fromNodeId}=>${toNodeId}`;
        if (seenEdges.has(edgeKey)) continue;
        seenEdges.add(edgeKey);
        ops.push({ type: "connect_nodes", fromNodeId, toNodeId });
        createdConnections.push({ fromNodeId, toNodeId });
    }

    if (createdNodes.length) {
        ops.push({ type: "select_nodes", ids: createdNodes.map((n) => n.id) });
    }
    ops.push(...runOps);

    return { ops, createdNodes, createdConnections };
}

/**
 * Tidy existing canvas nodes into clean left-to-right columns grouped by connected subgraphs,
 * eliminating overlaps while preserving topological flow direction.
 */
export function buildCanvasAutoLayoutOps(
    snapshot: Pick<CanvasAgentSnapshot, "nodes" | "connections">,
    options?: { nodeIds?: string[]; horizontalGap?: number; verticalGap?: number; originX?: number; originY?: number },
): { ops: CanvasAgentOp[]; movedCount: number; layout: Array<{ id: string; position: { x: number; y: number } }> } {
    const requested = Array.isArray(options?.nodeIds) && options.nodeIds.length ? new Set(options.nodeIds) : null;
    const targets = snapshot.nodes.filter((node) => (!requested || requested.has(node.id)) && node.type !== "group");
    if (!targets.length) return { ops: [], movedCount: 0, layout: [] };

    const hGap = Math.max(24, options?.horizontalGap ?? 72);
    const vGap = Math.max(16, options?.verticalGap ?? 48);
    const targetIds = new Set(targets.map((n) => n.id));
    const nodeById = new Map(targets.map((n) => [n.id, n]));

    const incoming = new Map<string, string[]>();
    const outgoing = new Map<string, string[]>();
    const undirected = new Map<string, string[]>();
    for (const id of targetIds) {
        incoming.set(id, []);
        outgoing.set(id, []);
        undirected.set(id, []);
    }
    for (const conn of snapshot.connections) {
        if (!targetIds.has(conn.fromNodeId) || !targetIds.has(conn.toNodeId) || conn.fromNodeId === conn.toNodeId) continue;
        outgoing.get(conn.fromNodeId)!.push(conn.toNodeId);
        incoming.get(conn.toNodeId)!.push(conn.fromNodeId);
        undirected.get(conn.fromNodeId)!.push(conn.toNodeId);
        undirected.get(conn.toNodeId)!.push(conn.fromNodeId);
    }

    // Partition into weakly connected components sorted by top-left original position.
    const components: string[][] = [];
    const seen = new Set<string>();
    const sortedTargets = [...targets].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
    for (const node of sortedTargets) {
        if (seen.has(node.id)) continue;
        const comp: string[] = [];
        const queue = [node.id];
        seen.add(node.id);
        while (queue.length) {
            const cur = queue.shift()!;
            comp.push(cur);
            for (const neighbor of undirected.get(cur) || []) {
                if (!seen.has(neighbor)) {
                    seen.add(neighbor);
                    queue.push(neighbor);
                }
            }
        }
        components.push(comp);
    }

    const baseX = options?.originX ?? Math.min(...targets.map((n) => n.position.x));
    let cursorY = options?.originY ?? Math.min(...targets.map((n) => n.position.y));
    const nextPos = new Map<string, { x: number; y: number }>();

    for (const comp of components) {
        // Assign column rank using cycle-safe longest-path BFS/DFS.
        const rank = new Map<string, number>();
        const active = new Set<string>();
        const computeRank = (id: string): number => {
            if (rank.has(id)) return rank.get(id)!;
            if (active.has(id)) return 0;
            active.add(id);
            let maxParent = -1;
            for (const parent of incoming.get(id) || []) {
                if (active.has(parent)) continue;
                maxParent = Math.max(maxParent, computeRank(parent));
            }
            active.delete(id);
            const r = maxParent + 1;
            rank.set(id, r);
            return r;
        };
        for (const id of comp) computeRank(id);

        const maxRank = Math.max(0, ...Array.from(rank.values()));
        const columns: string[][] = Array.from({ length: maxRank + 1 }, () => []);
        for (const id of comp) {
            columns[rank.get(id) || 0].push(id);
        }

        // Order column 0 by original y; subsequent columns by average upstream y.
        const plannedY = new Map<string, number>();
        columns[0].sort((a, b) => nodeById.get(a)!.position.y - nodeById.get(b)!.position.y);

        let colX = baseX;
        let componentBottom = cursorY;

        for (let colIdx = 0; colIdx < columns.length; colIdx += 1) {
            const col = columns[colIdx];
            if (!col.length) continue;
            if (colIdx > 0) {
                col.sort((a, b) => {
                    const avg = (id: string) => {
                        const parents = (incoming.get(id) || []).filter((p) => plannedY.has(p));
                        if (!parents.length) return nodeById.get(id)!.position.y;
                        return parents.reduce((sum, p) => sum + plannedY.get(p)!, 0) / parents.length;
                    };
                    return avg(a) - avg(b) || nodeById.get(a)!.position.y - nodeById.get(b)!.position.y;
                });
            }

            let y = cursorY;
            let maxWidth = 0;
            for (const id of col) {
                const node = nodeById.get(id)!;
                const w = Math.max(80, node.width || 340);
                const h = Math.max(60, node.height || 240);
                nextPos.set(id, { x: Math.round(colX), y: Math.round(y) });
                plannedY.set(id, y);
                maxWidth = Math.max(maxWidth, w);
                y += h + vGap;
            }
            componentBottom = Math.max(componentBottom, y - vGap);
            colX += maxWidth + hGap;
        }

        cursorY = componentBottom + Math.round(vGap * 1.5);
    }

    const ops: CanvasAgentOp[] = [];
    const layout: Array<{ id: string; position: { x: number; y: number } }> = [];
    for (const node of targets) {
        const targetPos = nextPos.get(node.id);
        if (!targetPos) continue;
        layout.push({ id: node.id, position: targetPos });
        if (Math.abs((node.position?.x || 0) - targetPos.x) > 0.5 || Math.abs((node.position?.y || 0) - targetPos.y) > 0.5) {
            ops.push({ type: "update_node", id: node.id, patch: { position: targetPos } });
        }
    }

    return { ops, movedCount: ops.length, layout };
}

function defaultTitleForType(nodeType: CanvasNodeTypeId, mode?: string) {
    if (mode === "image" || nodeType === "image") return "图片节点";
    if (mode === "video" || nodeType === "video") return "视频节点";
    if (mode === "audio" || nodeType === "audio") return "音频节点";
    return "文本卡片";
}

function cleanObject<T extends Record<string, unknown>>(obj: T): Partial<T> {
    return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as Partial<T>;
}
