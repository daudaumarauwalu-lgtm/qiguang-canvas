import type { CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";

export const canvasSaveContent = (value: CanvasCloudLocalSnapshot) =>
    JSON.stringify(
        {
            title: value.title,
            backgroundMode: value.backgroundMode,
            showImageInfo: value.showImageInfo,
            nodes: value.nodes,
            connections: value.connections,
            ...(value.editOrder ? { editOrder: value.editOrder } : {}),
        },
        (_key, item) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) return item;
            return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
        },
    );

export function sameCanvasProjectSaveContent(left: CanvasCloudLocalSnapshot | null | undefined, right: CanvasCloudLocalSnapshot | null | undefined) {
    if (left === right) return true;
    if (!left || !right) return false;
    return canvasSaveContent(left) === canvasSaveContent(right);
}

export async function canvasSaveContentFingerprint(content: string) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
