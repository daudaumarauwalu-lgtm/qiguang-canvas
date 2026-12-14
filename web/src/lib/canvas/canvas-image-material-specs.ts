import type { ImageReferenceImageLimit } from '../platform-model-parameters';

export type ImageMaterialFacts = { name?: string; bytes?: number; mimeType?: string };
const format = (value: string) => value.toLowerCase().split(';')[0].replace(/^image\//, '').replace(/^\./, '').replace(/^(jpeg|jpe|pjpeg)$/, 'jpg');
const mb = (value: number) => (value / 1024 / 1024).toFixed(1);

/** Known metadata permits instant feedback; unknown facts are checked on the actual request. */
export function checkImageMaterialSpecs(rule: ImageReferenceImageLimit | undefined, images: ImageMaterialFacts[]) {
    let inspectionRequired = false;
    if (!rule?.enabled) return { inspectionRequired };
    if (rule.maxCount && images.length > rule.maxCount) return { inspectionRequired, message: `当前模型最多支持 ${rule.maxCount} 张参考图` };
    let total = 0;
    for (const [index, image] of images.entries()) {
        const name = image.name || `参考图 ${index + 1}`;
        if (rule.formats?.length) {
            if (!image.mimeType) inspectionRequired = true;
            else if (!rule.formats.map(format).includes(format(image.mimeType))) return { inspectionRequired, message: `图片“${name}”格式不受当前模型支持，请使用 ${rule.formats.join('、')}` };
        }
        const known = Number.isFinite(image.bytes) && image.bytes! > 0;
        if (!known) { if (rule.maxSingleMegabytes || rule.maxTotalMegabytes) inspectionRequired = true; continue; }
        total += image.bytes!;
        if (rule.maxSingleMegabytes && image.bytes! > rule.maxSingleMegabytes * 1024 * 1024) return { inspectionRequired, message: `图片“${name}”大小为 ${mb(image.bytes!)} MB，当前模型单张最大 ${rule.maxSingleMegabytes} MB，请压缩或更换图片` };
    }
    if (rule.maxTotalMegabytes && total > rule.maxTotalMegabytes * 1024 * 1024) return { inspectionRequired, message: `参考图总大小为 ${mb(total)} MB，当前模型最大合计 ${rule.maxTotalMegabytes} MB` };
    return { inspectionRequired };
}

/** imageToDataUrl returns complete base64 files; count decoded bytes without another copy. */
export function imageDataUrlFacts(dataUrl: string, name?: string): ImageMaterialFacts {
    const comma = dataUrl.indexOf(',');
    const header = dataUrl.slice(0, comma);
    if (comma < 0 || !header.endsWith(';base64')) throw new Error('参考图内容尚未准备好，请重试');
    const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0;
    return { name, mimeType: header.slice(5, -7), bytes: (dataUrl.length - comma - 1) * 3 / 4 - padding };
}
