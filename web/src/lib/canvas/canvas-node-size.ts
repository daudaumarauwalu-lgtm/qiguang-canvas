export type CanvasNodeSize = { width: number; height: number };
export type CanvasResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

/** Fit a new visual result without changing its longest edge or canvas centre. */
export function fitCanvasNodeToMedia<T extends CanvasNodeSize & { position: { x: number; y: number } }>(node: T, width?: number, height?: number): T {
    if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return node;
    const edge = Math.max(node.width, node.height);
    const ratio = width / height;
    const size = { width: ratio >= 1 ? edge : edge * ratio, height: ratio >= 1 ? edge / ratio : edge };
    if (Math.abs(node.width - size.width) < 0.001 && Math.abs(node.height - size.height) < 0.001) return node;
    return { ...node, ...size, position: { x: node.position.x + (node.width - size.width) / 2, y: node.position.y + (node.height - size.height) / 2 } };
}

function positiveSize(value: number, fallback: number) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function getCanvasNodeResizeMinimum(start: CanvasNodeSize, defaultSize: CanvasNodeSize): CanvasNodeSize {
    const defaultWidth = positiveSize(defaultSize.width, 1);
    const defaultHeight = positiveSize(defaultSize.height, 1);
    return {
        width: Math.min(positiveSize(start.width, defaultWidth), defaultWidth),
        height: Math.min(positiveSize(start.height, defaultHeight), defaultHeight),
    };
}

export function fitCanvasNodeSizeToAspectRatio(defaultSize: CanvasNodeSize, aspectRatio: number): CanvasNodeSize {
    const width = positiveSize(defaultSize.width, 1);
    const height = positiveSize(defaultSize.height, 1);
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return { width, height };
    return aspectRatio >= width / height
        ? { width, height: width / aspectRatio }
        : { width: height * aspectRatio, height };
}

export function resizeCanvasNodeSize(
    proposed: CanvasNodeSize,
    options: { minimum: CanvasNodeSize; aspectRatio?: number; constrainedBy?: "width" | "height" },
): CanvasNodeSize {
    const minimum = {
        width: positiveSize(options.minimum.width, 1),
        height: positiveSize(options.minimum.height, 1),
    };
    let width = Math.max(positiveSize(proposed.width, minimum.width), minimum.width);
    let height = Math.max(positiveSize(proposed.height, minimum.height), minimum.height);
    const ratio = options.aspectRatio;
    if (!Number.isFinite(ratio) || ratio! <= 0) return { width, height };

    if (options.constrainedBy === "height") {
        width = height * ratio!;
        if (width < minimum.width) {
            width = minimum.width;
            height = width / ratio!;
        }
    } else {
        height = width / ratio!;
        if (height < minimum.height) {
            height = minimum.height;
            width = height * ratio!;
        }
    }
    return { width, height };
}

export function anchorCanvasNodeResize(
    start: { position: { x: number; y: number }; size: CanvasNodeSize },
    nextSize: CanvasNodeSize,
    corner: CanvasResizeCorner,
) {
    const startRight = start.position.x + start.size.width;
    const startBottom = start.position.y + start.size.height;
    return {
        x: corner.includes("left") ? startRight - nextSize.width : start.position.x,
        y: corner.includes("top") ? startBottom - nextSize.height : start.position.y,
    };
}

export function fitNodeSize(width: number, height: number, maxWidth = 640, maxHeight = 640) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const scale = Math.min(1, maxWidth / w, maxHeight / h);
    return { width: w * scale, height: h * scale };
}

export function nodeSizeFromRatio(size: string, baseWidth: number, baseHeight: number) {
    const match = size?.match(/^(\d+)(?:x|:)(\d+)/);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    const ratio = width / Math.max(1, height);
    if (ratio < 0.25 || ratio > 4) return { width: baseWidth, height: baseHeight };
    return ratio >= baseWidth / baseHeight ? { width: baseWidth, height: baseWidth / ratio } : { width: baseHeight * ratio, height: baseHeight };
}
