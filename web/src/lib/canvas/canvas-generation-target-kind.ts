/** Result media kind for a generation target; the document retains its node type. */
export function canvasGenerationKind(nodeType: string) {
    if (nodeType === "image" || nodeType === "panorama:viewer") return "image";
    if (nodeType === "video" || nodeType === "audio") return nodeType;
}
