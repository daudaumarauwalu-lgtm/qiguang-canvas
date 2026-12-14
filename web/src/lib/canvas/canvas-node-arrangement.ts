import type { CanvasNodeData } from "@/types/canvas";
import { normalizeCanvasNodeSpacing } from "./canvas-node-spacing";

export type CanvasNodeArrangement = "horizontal" | "vertical" | "grid";
export type CanvasNodePositionPatch = { id: string; position: { x: number; y: number } };
export type CanvasNodeArrangementPlan = { patches: CanvasNodePositionPatch[]; groupIdsToRewrap: string[] };
export type CanvasGridItem = { id: string; width: number; height: number };
export type CanvasGridPlan = { positions: CanvasNodePositionPatch[]; width: number; height: number };

type ArrangementItem = { node: CanvasNodeData; movedNodes: CanvasNodeData[] };

function visualOrder(first: CanvasNodeData, second: CanvasNodeData) {
    return first.position.y - second.position.y || first.position.x - second.position.x || first.id.localeCompare(second.id);
}

function childNodes(nodes: CanvasNodeData[], groupId: string) {
    return nodes.filter((node) => node.metadata?.groupId === groupId);
}

function groupDescendants(nodes: CanvasNodeData[], groupId: string) {
    const descendants: CanvasNodeData[] = [];
    const pending = [groupId];
    while (pending.length) {
        const parentId = pending.pop();
        if (!parentId) continue;
        for (const node of childNodes(nodes, parentId)) {
            descendants.push(node);
            if (node.type === "group") pending.push(node.id);
        }
    }
    return descendants;
}

/** Keeps grid sizing and spacing identical for manual arrangement and batch import. */
export function planCanvasOrderedGrid(items: CanvasGridItem[], requestedGap: number): CanvasGridPlan {
    if (!items.length) return { positions: [], width: 0, height: 0 };
    const gap = normalizeCanvasNodeSpacing(requestedGap);
    const columnCount = Math.ceil(Math.sqrt(items.length));
    const rowCount = Math.ceil(items.length / columnCount);
    const columnWidths = Array.from({ length: columnCount }, () => 0);
    const rowHeights = Array.from({ length: rowCount }, () => 0);
    items.forEach((item, index) => {
        const column = index % columnCount;
        const row = Math.floor(index / columnCount);
        columnWidths[column] = Math.max(columnWidths[column], item.width);
        rowHeights[row] = Math.max(rowHeights[row], item.height);
    });
    let nextX = 0;
    const columnX = columnWidths.map((width) => {
        const x = nextX;
        nextX += width + gap;
        return x;
    });
    let nextY = 0;
    const rowY = rowHeights.map((height) => {
        const y = nextY;
        nextY += height + gap;
        return y;
    });
    return {
        positions: items.map((item, index) => ({ id: item.id, position: { x: columnX[index % columnCount], y: rowY[Math.floor(index / columnCount)] } })),
        width: columnWidths.reduce((sum, width) => sum + width, 0) + gap * (columnCount - 1),
        height: rowHeights.reduce((sum, height) => sum + height, 0) + gap * (rowCount - 1),
    };
}

function arrangementPatches(items: ArrangementItem[], arrangement: CanvasNodeArrangement, requestedGap: number) {
    const ordered = [...items].sort((first, second) => visualOrder(first.node, second.node));
    if (!ordered.length) return [];
    const gap = normalizeCanvasNodeSpacing(requestedGap);
    const anchorX = Math.min(...ordered.map((item) => item.node.position.x));
    const anchorY = Math.min(...ordered.map((item) => item.node.position.y));
    const positions = new Map<string, { x: number; y: number }>();

    if (arrangement === "horizontal") {
        let x = anchorX;
        for (const item of ordered) {
            positions.set(item.node.id, { x, y: anchorY });
            x += item.node.width + gap;
        }
    } else if (arrangement === "vertical") {
        let y = anchorY;
        for (const item of ordered) {
            positions.set(item.node.id, { x: anchorX, y });
            y += item.node.height + gap;
        }
    } else {
        const grid = planCanvasOrderedGrid(ordered.map((item) => item.node), gap);
        grid.positions.forEach(({ id, position }) => positions.set(id, { x: anchorX + position.x, y: anchorY + position.y }));
    }

    return ordered.flatMap((item) => {
        const position = positions.get(item.node.id);
        if (!position) return [];
        const dx = position.x - item.node.position.x;
        const dy = position.y - item.node.position.y;
        return item.movedNodes.map((node) => ({ id: node.id, position: { x: node.position.x + dx, y: node.position.y + dy } }));
    });
}

export function planCanvasSelectionArrangement(nodes: CanvasNodeData[], selectedIds: ReadonlySet<string>, arrangement: CanvasNodeArrangement, gap: number): CanvasNodeArrangementPlan {
    const selectedGroups = new Set(nodes.filter((node) => selectedIds.has(node.id) && node.type === "group").map((node) => node.id));
    const carriedDescendantIds = new Set([...selectedGroups].flatMap((groupId) => groupDescendants(nodes, groupId).map((node) => node.id)));
    const items = nodes.flatMap((node): ArrangementItem[] => {
        if (!selectedIds.has(node.id) || carriedDescendantIds.has(node.id)) return [];
        if (node.type !== "group") return [{ node, movedNodes: [node] }];
        return [{ node, movedNodes: [node, ...groupDescendants(nodes, node.id)] }];
    });
    return { patches: arrangementPatches(items, arrangement, gap), groupIdsToRewrap: [] };
}

export function planCanvasGroupArrangement(nodes: CanvasNodeData[], groupId: string, arrangement: CanvasNodeArrangement, gap: number): CanvasNodeArrangementPlan {
    const items = childNodes(nodes, groupId).map((node) => ({ node, movedNodes: node.type === "group" ? [node, ...groupDescendants(nodes, node.id)] : [node] }));
    return { patches: arrangementPatches(items, arrangement, gap), groupIdsToRewrap: items.length ? [groupId] : [] };
}
