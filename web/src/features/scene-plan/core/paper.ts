import type { SceneDocument } from "./types";

/** Paper is independent of object coordinates. Older scenes retain their original frame. */
export function paperBounds(doc: Pick<SceneDocument, "width" | "height" | "paperScale" | "paperScaleX" | "paperScaleY" | "paperOffsetX" | "paperOffsetY">) {
    for (const scale of [doc.paperScale, doc.paperScaleX, doc.paperScaleY]) {
        if (scale !== undefined && !(Number.isFinite(scale) && scale > 0)) throw new Error("图纸缩放必须为有效的正百分比");
    }
    const scaleX = (doc.paperScaleX ?? doc.paperScale ?? 100) / 100;
    const scaleY = (doc.paperScaleY ?? doc.paperScale ?? 100) / 100;
    const width = doc.width * scaleX,
        height = doc.height * scaleY;
    const x = (doc.width - width) / 2 + (doc.paperOffsetX ?? 0),
        y = (doc.height - height) / 2 + (doc.paperOffsetY ?? 0);
    if (!(width > 0 && height > 0) || ![width, height, x, y, x + width, y + height].every(Number.isFinite)) throw new Error("图纸数值超出可计算范围，请输入有效的正百分比和位置");
    return { x, y, width, height };
}
