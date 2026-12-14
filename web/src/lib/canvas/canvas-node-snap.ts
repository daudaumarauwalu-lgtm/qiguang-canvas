import type { CanvasResizeCorner } from "./canvas-node-size";
import type { CanvasNodeData } from "@/types/canvas";
import { CANVAS_NODE_SPACING_MIN } from "./canvas-node-spacing";

export type CanvasSnapRect = { x: number; y: number; width: number; height: number };
export type CanvasSnapTarget = CanvasSnapRect & { id: string };
export type CanvasSnapGuide = { kind: "alignment" | "contact"; targetId: string; x1: number; y1: number; x2: number; y2: number };
export type CanvasSnapLock = { x?: string; y?: string };
export type CanvasSnapResult = { rect: CanvasSnapRect; guides: CanvasSnapGuide[]; lock: CanvasSnapLock };
export type CanvasSnapResizeIntent = { origin: CanvasSnapRect; corner: CanvasResizeCorner; minimum: { width: number; height: number }; aspectRatio?: number; constrainedBy?: "width" | "height" };

const ENTER_PX = 8;
const RELEASE_PX = 14;
const NEARBY_PX = 80;
const MAX_RATIO_COUPLING_PX = 16;
const EDGE_EPSILON = 1e-6;

export function canvasNodeSnapTargets(moving: CanvasNodeData, nodes: readonly CanvasNodeData[]): CanvasSnapTarget[] {
    if (moving.type === "group") return [];
    const groupId = moving.metadata?.groupId ?? null;
    return nodes.flatMap((node) => node.id !== moving.id && node.type !== "group" && (node.metadata?.groupId ?? null) === groupId
        ? [{ id: node.id, x: node.position.x, y: node.position.y, width: node.width, height: node.height }]
        : []);
}

type Axis = "x" | "y";
type Edge = "min" | "max";
type Candidate = {
    axis: Axis;
    key: string;
    kind: "alignment" | "contact";
    target: CanvasSnapTarget;
    targetEdge: Edge;
    movingEdge: Edge;
    delta: number;
};

function limits(rect: CanvasSnapRect, axis: Axis) {
    const min = axis === "x" ? rect.x : rect.y;
    return { min, max: min + (axis === "x" ? rect.width : rect.height) };
}

function intervalGap(first: { min: number; max: number }, second: { min: number; max: number }) {
    return Math.max(0, first.min - second.max, second.min - first.max);
}

function makeCandidate(axis: Axis, movingEdge: Edge, targetEdge: Edge, rect: CanvasSnapRect, target: CanvasSnapTarget): Candidate {
    const kind = movingEdge === targetEdge ? "alignment" : "contact";
    const moving = limits(rect, axis)[movingEdge];
    const fixed = limits(target, axis)[targetEdge];
    const gapDirection = kind === "contact" ? movingEdge === "min" ? 1 : -1 : 0;
    return { axis, key: `${target.id}:${axis}:${kind}:${movingEdge}:${targetEdge}`, kind, target, targetEdge, movingEdge, delta: fixed + gapDirection * CANVAS_NODE_SPACING_MIN - moving };
}

function candidates(rect: CanvasSnapRect, target: CanvasSnapTarget, axis: Axis, activeEdge?: Edge): Candidate[] {
    const movingEdges: Edge[] = activeEdge ? [activeEdge] : ["min", "max"];
    return movingEdges.flatMap((movingEdge) => (["min", "max"] as const).map((targetEdge) => makeCandidate(axis, movingEdge, targetEdge, rect, target)));
}

function choose(rect: CanvasSnapRect, targets: readonly CanvasSnapTarget[], axis: Axis, zoom: number, lockedKey?: string, activeEdge?: Edge) {
    const other: Axis = axis === "x" ? "y" : "x";
    let best: Candidate | undefined;
    let held: Candidate | undefined;
    for (const target of targets) {
        if (intervalGap(limits(rect, other), limits(target, other)) * zoom > NEARBY_PX) continue;
        for (const candidate of candidates(rect, target, axis, activeEdge)) {
            const distance = Math.abs(candidate.delta) * zoom;
            if (candidate.key === lockedKey && distance <= RELEASE_PX) held = candidate;
            if (distance > ENTER_PX) continue;
            if (!best || distance < Math.abs(best.delta) * zoom || distance === Math.abs(best.delta) * zoom && candidate.kind === "alignment" && best.kind === "contact") best = candidate;
        }
    }
    return held || best;
}

function sharedSpan(first: { min: number; max: number }, second: { min: number; max: number }) {
    const overlapStart = Math.max(first.min, second.min);
    const overlapEnd = Math.min(first.max, second.max);
    return overlapStart <= overlapEnd
        ? { start: overlapStart, end: overlapEnd }
        : { start: Math.min(first.max, second.max), end: Math.max(first.min, second.min) };
}

function guideAt(candidate: Candidate, rect: CanvasSnapRect, position: number): CanvasSnapGuide {
    const { axis, target, kind } = candidate;
    const other: Axis = axis === "x" ? "y" : "x";
    const span = sharedSpan(limits(rect, other), limits(target, other));
    return axis === "x"
        ? { kind, targetId: target.id, x1: position, y1: span.start, x2: position, y2: span.end }
        : { kind, targetId: target.id, x1: span.start, y1: position, x2: span.end, y2: position };
}

function guides(candidate: Candidate, rect: CanvasSnapRect) {
    if (candidate.kind === "contact") return [guideAt(candidate, rect, limits(candidate.target, candidate.axis)[candidate.targetEdge])];
    const moving = limits(rect, candidate.axis);
    const target = limits(candidate.target, candidate.axis);
    return (["min", "max"] as const).flatMap((edge) => Math.abs(moving[edge] - target[edge]) <= EDGE_EPSILON ? [guideAt(candidate, rect, target[edge])] : []);
}

function dedupeGuides(values: CanvasSnapGuide[]) {
    const seen = new Set<string>();
    return values.filter((value) => {
        const key = `${value.kind}:${value.x1.toFixed(6)}:${value.y1.toFixed(6)}:${value.x2.toFixed(6)}:${value.y2.toFixed(6)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function result(rect: CanvasSnapRect, x?: Candidate, y?: Candidate): CanvasSnapResult {
    return { rect, guides: dedupeGuides([x, y].flatMap((candidate) => candidate ? guides(candidate, rect) : [])), lock: { x: x?.key, y: y?.key } };
}

function safeZoom(zoom: number) {
    return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

export function snapCanvasNodeMove(rect: CanvasSnapRect, targets: readonly CanvasSnapTarget[], zoom: number, previous: CanvasSnapLock = {}): CanvasSnapResult {
    const scale = safeZoom(zoom);
    const x = choose(rect, targets, "x", scale, previous.x);
    const y = choose(rect, targets, "y", scale, previous.y);
    return result({ ...rect, x: rect.x + (x?.delta || 0), y: rect.y + (y?.delta || 0) }, x, y);
}

function anchoredRect(origin: CanvasSnapRect, corner: CanvasResizeCorner, width: number, height: number): CanvasSnapRect {
    return {
        x: corner.includes("left") ? origin.x + origin.width - width : origin.x,
        y: corner.includes("top") ? origin.y + origin.height - height : origin.y,
        width,
        height,
    };
}

function resizedSize(rect: CanvasSnapRect, candidate: Candidate, aspectRatio?: number) {
    const change = candidate.delta * (candidate.movingEdge === "min" ? -1 : 1);
    const width = candidate.axis === "x" ? rect.width + change : aspectRatio ? (rect.height + change) * aspectRatio : rect.width;
    const height = candidate.axis === "y" ? rect.height + change : aspectRatio ? (rect.width + change) / aspectRatio : rect.height;
    return { width, height };
}

export function snapCanvasNodeResize(
    proposed: CanvasSnapRect,
    origin: CanvasSnapRect,
    corner: CanvasResizeCorner,
    options: Pick<CanvasSnapResizeIntent, "minimum" | "aspectRatio" | "constrainedBy">,
    targets: readonly CanvasSnapTarget[],
    zoom: number,
    previous: CanvasSnapLock = {},
): CanvasSnapResult {
    const scale = safeZoom(zoom);
    const x = choose(proposed, targets, "x", scale, previous.x, corner.includes("left") ? "min" : "max");
    const y = choose(proposed, targets, "y", scale, previous.y, corner.includes("top") ? "min" : "max");
    const ratio = options.aspectRatio && Number.isFinite(options.aspectRatio) && options.aspectRatio > 0 ? options.aspectRatio : undefined;
    let width = proposed.width;
    let height = proposed.height;
    let acceptedX: Candidate | undefined;
    let acceptedY: Candidate | undefined;
    const canUse = (candidate: Candidate) => {
        const next = resizedSize(proposed, candidate, ratio);
        if (next.width < options.minimum.width || next.height < options.minimum.height) return false;
        if (ratio && Math.abs(candidate.axis === "x" ? next.height - proposed.height : next.width - proposed.width) * scale > MAX_RATIO_COUPLING_PX) return false;
        if (ratio || candidate.axis === "x") width = next.width;
        if (ratio || candidate.axis === "y") height = next.height;
        return true;
    };
    if (ratio) {
        const primary = options.constrainedBy === "height" ? y : x;
        const secondary = options.constrainedBy === "height" ? x : y;
        const chosen = primary && canUse(primary) ? primary : secondary && canUse(secondary) ? secondary : undefined;
        if (chosen?.axis === "x") acceptedX = chosen;
        if (chosen?.axis === "y") acceptedY = chosen;
    } else {
        if (x && canUse(x)) acceptedX = x;
        if (y && canUse(y)) acceptedY = y;
    }
    return result(anchoredRect(origin, corner, width, height), acceptedX, acceptedY);
}
