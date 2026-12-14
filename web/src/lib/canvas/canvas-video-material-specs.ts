import type { VideoCard } from "@/lib/platform-model-parameters";

export type VideoMaterialMetadata = {
    kind: "image" | "video" | "audio";
    name?: string;
    format?: string;
    sizeBytes?: number;
    width?: number;
    height?: number;
    frameRate?: number;
    durationSeconds?: number;
};

/** Fast feedback from known original metadata. Missing facts remain pending server inspection. */
export function checkVideoMaterialSpecs(card: VideoCard, materials: VideoMaterialMetadata[]): { message?: string; inspectionRequired: boolean } {
    let inspectionRequired = false;
    const failed = (message: string) => ({ message, inspectionRequired });
    for (const kind of ["image", "video", "audio"] as const) {
        const items = materials.filter((item) => item.kind === kind);
        if (!items.length) continue;
        const label = kind === "image" ? "图片" : kind === "video" ? "视频" : "音频";
        const rule = card.referenceMediaLimit?.[kind];
        const duration = kind === "video" ? card.videoDurationLimit : kind === "audio" ? card.audioDurationLimit : undefined;
        const single = kind === "image" ? rule?.maxSingleMegabytes : rule?.maxMegabytes;
        const total = kind === "image" ? rule?.maxMegabytes : undefined;
        let totalBytes = 0, totalSeconds = 0;
        for (const [index, item] of items.entries()) {
            const name = `${label}${index + 1}`;
            if (rule?.formats?.length) {
                const format = normalizeFormat(item.format);
                if (!format) inspectionRequired = true;
                else if (!rule.formats.some((allowed) => normalizeFormat(allowed) === format)) return failed(`${name}格式不受支持，该版本支持 ${rule.formats.join("、")}`);
            }
            if (single || total) {
                if (!positive(item.sizeBytes)) inspectionRequired = true;
                else {
                    if (single && item.sizeBytes! > single * 1024 * 1024) return failed(`${name}大小为 ${mb(item.sizeBytes!)} MB，该版本${kind === "image" ? "单张" : "单个"}上限为 ${single} MB`);
                    totalBytes += item.sizeBytes!;
                }
            }
            const maxSide = resolutionLongSide(rule?.maxResolution);
            if (maxSide) {
                if (!positive(item.width) || !positive(item.height)) inspectionRequired = true;
                else if (Math.max(item.width!, item.height!) > maxSide) return failed(`${name}分辨率超过该版本的 ${rule!.maxResolution} 上限`);
            }
            if (kind === 'video' && rule) {
                if ([rule.minDimension, rule.maxDimension, rule.minPixels, rule.maxPixels, rule.minAspectRatio, rule.maxAspectRatio].some(positive)) {
                    if (!positive(item.width) || !positive(item.height)) inspectionRequired = true;
                    else {
                        const width = item.width!, height = item.height!;
                        const checks = [
                            [Math.min(width, height), rule.minDimension, 'min', '最小边长（像素）'],
                            [Math.max(width, height), rule.maxDimension, 'max', '最大边长（像素）'],
                            [width * height, rule.minPixels, 'min', '最小总像素数'],
                            [width * height, rule.maxPixels, 'max', '最大总像素数'],
                            [width / height, rule.minAspectRatio, 'min', '最小宽高比'],
                            [width / height, rule.maxAspectRatio, 'max', '最大宽高比'],
                        ] as const;
                        for (const [actual, limit, direction, label] of checks) {
                            if (positive(limit) && (direction === 'min' ? actual < limit! : actual > limit!))
                                return failed(`${name}尺寸为 ${width}×${height}，不符合${label} ${limit} 的要求`);
                        }
                    }
                }
                if (rule.minFrameRate) {
                    if (!positive(item.frameRate)) inspectionRequired = true;
                    else if (item.frameRate! < rule.minFrameRate) return failed(`${name}帧率低于该版本的 ${rule.minFrameRate} fps 下限`);
                }
            }
            if (rule?.maxFrameRate) {
                if (!positive(item.frameRate)) inspectionRequired = true;
                else if (item.frameRate! > rule.maxFrameRate) return failed(`${name}帧率超过该版本的 ${rule.maxFrameRate} fps 上限`);
            }
            if (duration?.enabled) {
                if (!positive(item.durationSeconds)) inspectionRequired = true;
                else {
                    const seconds = item.durationSeconds!;
                    if (duration.minSeconds && seconds < duration.minSeconds) return failed(`${name}时长不足，该版本最少要求 ${duration.minSeconds} 秒`);
                    if (duration.maxSeconds && seconds > duration.maxSeconds) return failed(`${name}时长超限，该版本最多支持 ${duration.maxSeconds} 秒`);
                    totalSeconds += seconds;
                }
            }
        }
        if (total && totalBytes > total * 1024 * 1024) return failed(`图片总大小为 ${mb(totalBytes)} MB，该版本总大小上限为 ${total} MB`);
        if (duration?.enabled && duration.totalMaxSeconds && totalSeconds > duration.totalMaxSeconds) return failed(`${label}总时长超过该版本的 ${duration.totalMaxSeconds} 秒上限`);
    }
    return { inspectionRequired };
}

function positive(value: number | undefined) { return typeof value === "number" && Number.isFinite(value) && value > 0; }
function mb(bytes: number) { return Math.round(bytes / 1024 / 1024 * 100) / 100; }
function resolutionLongSide(value?: string) { return /^[2-8]K$/.test(value || "") ? Number(value![0]) * 1024 : undefined; }
function normalizeFormat(value?: string) {
    const raw = (value || "").trim().toLowerCase().replace(/^\./, "").split(";")[0];
    // MIME subtypes are not always file extensions (audio/mp4 is M4A, video/mpeg is MPEG).
    const mimeAliases: Record<string, string> = {
        "audio/mp4": "m4a", "audio/mpeg": "mp3", "video/mp2t": "ts",
        "video/quicktime": "mov", "video/x-msvideo": "avi", "video/x-matroska": "mkv",
    };
    const format = mimeAliases[raw] || (raw.includes("/") ? raw.split("/")[1] : raw);
    return ({ jpeg: "jpg", jpe: "jpg", pjpeg: "jpg", "x-png": "png", heif: "heic", tif: "tiff", "x-ms-bmp": "bmp",
        "x-wav": "wav", wave: "wav", "x-m4a": "m4a", "x-flac": "flac", oga: "ogg", "x-ms-wma": "wma",
        aif: "aiff", aifc: "aiff", "x-aiff": "aiff", "x-caf": "caf", "x-m4v": "m4v", mpg: "mpeg", mpe: "mpeg",
        "3gpp": "3gp", "x-flv": "flv", "x-ms-wmv": "wmv", mpegts: "ts" } as Record<string, string>)[format] || format;
}
