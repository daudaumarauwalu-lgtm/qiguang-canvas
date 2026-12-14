import type { CanvasNodeData, CanvasNodeTypeId } from "@/types/canvas";

const NUMBERED_MEDIA_TYPES = new Set<CanvasNodeTypeId>(["image", "video", "audio"]);

export function nextNumberedCanvasNodeTitle(type: CanvasNodeTypeId, baseTitle: string, nodes: readonly CanvasNodeData[]) {
    if (!NUMBERED_MEDIA_TYPES.has(type)) return undefined;
    let highest = 0;
    for (const node of nodes) {
        if (node.type !== type || !node.title.startsWith(baseTitle)) continue;
        const suffix = node.title.slice(baseTitle.length);
        if (!/^\d+$/u.test(suffix)) continue;
        const value = Number(suffix);
        if (Number.isSafeInteger(value) && value > highest) highest = value;
    }
    return `${baseTitle}${highest + 1}`;
}
