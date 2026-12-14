type NodeSize = {
    width: number;
    height: number;
};

const VIDEO_NODE_BORDER_INSET = 4;

export function getVideoNodeAspectRatio(nodeSize: NodeSize): number {
    const contentWidth = nodeSize.width - VIDEO_NODE_BORDER_INSET;
    const contentHeight = nodeSize.height - VIDEO_NODE_BORDER_INSET;
    return contentWidth > 0 && contentHeight > 0 ? contentWidth / contentHeight : 1;
}

export function resizeVideoNodeSize(nodeSize: NodeSize, aspectRatio: number, constrainedBy: "width" | "height", minimum: NodeSize = { width: 220, height: 160 }): NodeSize {
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return nodeSize;

    const minWidth = Number.isFinite(minimum.width) && minimum.width > 0 ? minimum.width : 220;
    const minHeight = Number.isFinite(minimum.height) && minimum.height > 0 ? minimum.height : 160;
    let width = Math.max(minWidth, Number.isFinite(nodeSize.width) && nodeSize.width > 0 ? nodeSize.width : minWidth);
    let height = Math.max(minHeight, Number.isFinite(nodeSize.height) && nodeSize.height > 0 ? nodeSize.height : minHeight);

    if (constrainedBy === "width") {
        height = (width - VIDEO_NODE_BORDER_INSET) / aspectRatio + VIDEO_NODE_BORDER_INSET;
        if (height < minHeight) {
            height = minHeight;
            width = (height - VIDEO_NODE_BORDER_INSET) * aspectRatio + VIDEO_NODE_BORDER_INSET;
        }
    } else {
        width = (height - VIDEO_NODE_BORDER_INSET) * aspectRatio + VIDEO_NODE_BORDER_INSET;
        if (width < minWidth) {
            width = minWidth;
            height = (width - VIDEO_NODE_BORDER_INSET) / aspectRatio + VIDEO_NODE_BORDER_INSET;
        }
    }

    return { width, height };
}
