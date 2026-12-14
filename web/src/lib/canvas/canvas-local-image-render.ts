import { composeAnnotation } from "./image-annotation";
import { encodeAnnotation } from "./image-annotation-encoding";
import type { LocalImageTransform } from "./canvas-local-image-result";

export function localImageDimensions(width: number, height: number, transform: LocalImageTransform, maxSide = Infinity) {
    let sx = 0, sy = 0, sw = width, sh = height;
    if (transform.kind === "crop") {
        const crop = transform.crop;
        if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) || crop.width <= 0 || crop.height <= 0) throw new Error("裁剪范围无效，请重新选择");
        sx = Math.max(0, Math.min(width - 1, Math.floor(crop.x * width)));
        sy = Math.max(0, Math.min(height - 1, Math.floor(crop.y * height)));
        sw = Math.max(1, Math.min(width - sx, transform.split ? Math.floor((crop.x + crop.width) * width) - sx : Math.ceil(crop.width * width)));
        sh = Math.max(1, Math.min(height - sy, transform.split ? Math.floor((crop.y + crop.height) * height) - sy : Math.ceil(crop.height * height)));
    }
    const edge = transform.kind === "upscale" ? Math.min(4096, Math.max(1, Math.round(transform.params.targetLongEdge))) : Math.max(sw, sh);
    const scale = Math.min(edge, maxSide) / Math.max(sw, sh);
    return { sx, sy, sw, sh, width: Math.max(1, Math.round(sw * scale)), height: Math.max(1, Math.round(sh * scale)) };
}

function canvas(width: number, height: number) {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
    const value = document.createElement("canvas"); value.width = width; value.height = height; return value;
}
function encode(value: OffscreenCanvas | HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> {
    return "convertToBlob" in value ? value.convertToBlob({ type, quality }) : new Promise((resolve, reject) => value.toBlob(blob => blob ? resolve(blob) : reject(new Error("图片导出失败，请重试")), type, quality));
}

/** Shared by the small immediate preview and the original worker export. */
export async function renderLocalImage(image: CanvasImageSource, width: number, height: number, transform: LocalImageTransform, maxSide = Infinity, original?: Blob) {
    const size = localImageDimensions(width, height, transform, maxSide);
    const output = canvas(size.width, size.height);
    let overlay: ReturnType<typeof canvas> | undefined;
    const steps: ReturnType<typeof canvas>[] = [];
    try {
        const context = output.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (!context) throw new Error("浏览器无法处理图片，请重试");
        if (transform.kind === "annotate") {
            overlay = canvas(size.width, size.height);
            const paint = overlay.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
            if (!paint) throw new Error("浏览器无法处理标注，请重试");
            composeAnnotation(context, paint, image, transform.document, transform.coordinates);
        } else {
            context.imageSmoothingEnabled = transform.kind !== "upscale" || transform.params.algorithm !== "nearest";
            context.imageSmoothingQuality = transform.kind === "upscale" && transform.params.algorithm === "bilinear" ? "medium" : "high";
            let source = image, sourceWidth = size.sw, sourceHeight = size.sh;
            // Preserve the existing high-quality two-times stepping algorithm.
            if (transform.kind === "upscale" && transform.params.algorithm === "high") {
                while (sourceWidth * 2 < size.width && sourceHeight * 2 < size.height) {
                    const next = canvas(sourceWidth * 2, sourceHeight * 2);
                    steps.push(next);
                    const nextContext = next.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
                    if (!nextContext) throw new Error("浏览器无法处理图片，请重试");
                    nextContext.imageSmoothingEnabled = true; nextContext.imageSmoothingQuality = "high";
                    nextContext.drawImage(source, 0, 0, next.width, next.height);
                    source = next; sourceWidth = next.width; sourceHeight = next.height;
                }
            }
            context.drawImage(source, size.sx, size.sy, sourceWidth, sourceHeight, 0, 0, size.width, size.height);
        }
        const blob = transform.kind === "annotate" && !Number.isFinite(maxSide)
            ? await encodeAnnotation(original, (type, quality) => encode(output, type, quality), () => {})
            : await encode(output);
        return { blob, width: size.width, height: size.height };
    } finally { output.width = output.height = 0; if (overlay) overlay.width = overlay.height = 0; steps.forEach(step => { step.width = step.height = 0; }); }
}

export async function decodeLocalImage(blob: Blob, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (typeof createImageBitmap !== "undefined") {
        const bitmap = await createImageBitmap(blob);
        if (signal?.aborted) { bitmap.close(); signal.throwIfAborted(); }
        return { image: bitmap as CanvasImageSource, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    }
    const url = URL.createObjectURL(blob), image = new Image();
    try {
        image.src = url; await image.decode(); signal?.throwIfAborted();
        return { image: image as CanvasImageSource, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
    } catch (error) { URL.revokeObjectURL(url); throw error; }
}
