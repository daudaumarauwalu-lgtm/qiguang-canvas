export type CanvasNodeContextMenuAction =
    | "info"
    | "saveAsset"
    | "download"
    | "createCopy"
    | "copyNode"
    | "copyImage"
    | "copyImageExternal"
    | "group"
    | "ungroup"
    | "divider"
    | "delete";

type CanvasNodeContextMenuOptions = {
    type: string;
    hasContent?: boolean;
    canGroup?: boolean;
    canUngroup?: boolean;
};

export function buildCanvasNodeContextMenuActions(options: CanvasNodeContextMenuOptions): CanvasNodeContextMenuAction[] {
    const mediaNode = options.type === "image" || options.type === "video" || options.type === "audio";
    const actions: CanvasNodeContextMenuAction[] = [];

    if (mediaNode && options.hasContent) {
        actions.push("saveAsset", "divider");
    }

    actions.push("createCopy", "copyNode");
    if (options.type === "image" && options.hasContent) actions.push("copyImage", "copyImageExternal");
    if (mediaNode && options.hasContent) actions.push("download");
    if (options.canGroup || options.canUngroup) {
        actions.push("divider");
        if (options.canGroup) actions.push("group");
        if (options.canUngroup) actions.push("ungroup");
    }

    if (options.type && options.type !== "text") actions.push("divider", "info");
    actions.push("divider", "delete");
    return actions;
}

export function buildCanvasConnectionContextMenuActions(): CanvasNodeContextMenuAction[] {
    return ["delete"];
}
