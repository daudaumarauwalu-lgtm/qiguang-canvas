import type { CanvasNodeData } from "@/types/canvas";

// Nodes and reference previews show the selected primary result. A new
// generation may reserve an empty primary slot first, so the previous content
// remains visible until the incoming result has text.
export function getCanvasTextNodeContent(node: CanvasNodeData) {
    const texts = node.metadata?.texts || [];
    const primaryText = node.metadata?.primaryTextId ? texts.find((text) => text.id === node.metadata?.primaryTextId) : undefined;
    if (primaryText?.content) return primaryText.content;
    if (node.metadata?.content) return node.metadata.content;
    return primaryText?.content ?? texts.find((text) => text.content)?.content ?? texts[0]?.content ?? "";
}
