import type { SceneDocument, SceneView } from "./types";

export const VIEW_KEYS = ["width", "height", "background", "paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY", "elements"] as const;
export function sceneView(doc: SceneDocument): SceneView {
    return Object.fromEntries([["id", doc.activeViewId ?? "original"], ...VIEW_KEYS.filter((k) => doc[k] !== undefined).map((k) => [k, doc[k]])]) as SceneView;
}
/** Swap visible content atomically. Hidden content never enters the renderer. */
export function switchSceneView(doc: SceneDocument, id: string, initial?: SceneView): SceneDocument {
    if ((doc.activeViewId ?? "original") === id) return doc;
    const target = doc.inactiveViews?.find((v) => v.id === id) ?? initial;
    if (!target || target.id !== id) throw new Error("找不到底图场景");
    const next = { ...doc };
    for (const key of VIEW_KEYS) delete (next as unknown as Record<string, unknown>)[key];
    const { id: _id, ...content } = target;
    return { ...next, ...content, activeViewId: id, inactiveViews: [...(doc.inactiveViews ?? []).filter((v) => v.id !== id), sceneView(doc)] };
}
export function allSceneElements(doc: SceneDocument) {
    return [doc, ...(doc.inactiveViews ?? [])].flatMap((view) => view.elements);
}
export function createBackgroundView(id: string, name: string, imageSrc: string, width: number, height: number): SceneView {
    const scale = Math.max(1, 100 / Math.min(width, height));
    width *= scale;
    height *= scale;
    return {
        id,
        width,
        height,
        background: "#ffffff",
        elements: [
            {
                id,
                kind: "image",
                name,
                imageSrc,
                x: width / 2,
                y: height / 2,
                width,
                height,
                rotation: 0,
                stroke: "none",
                fill: "none",
                opacity: 1,
                locked: true,
                visible: true,
                label: "",
            },
        ],
    };
}

export function isSceneBackground(doc: SceneDocument, element: { id: string }) {
    return doc.activeViewId !== undefined && doc.activeViewId !== "original" && element.id === doc.activeViewId;
}
