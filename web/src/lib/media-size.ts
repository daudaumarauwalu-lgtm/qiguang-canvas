export const mediaScaleOptions = ["1k", "2k", "4k", "auto"] as const;
export const mediaRatioOptions = [
    { value: "1:1", width: 1, height: 1 },
    { value: "2:3", width: 2, height: 3 },
    { value: "3:2", width: 3, height: 2 },
    { value: "4:3", width: 4, height: 3 },
    { value: "3:4", width: 3, height: 4 },
    { value: "16:9", width: 16, height: 9 },
    { value: "9:16", width: 9, height: 16 },
    { value: "21:9", width: 21, height: 9 },
    { value: "9:21", width: 9, height: 21 },
    { value: "auto", width: 0, height: 0 },
] as const;

const SCALE_LONG_SIDE: Record<string, number> = { "1k": 1024, "2k": 2048, "4k": 3840 };

export function parsePixelSize(value: string) {
    const match = String(value || "").match(/^(\d+)x(\d+)$/i);
    if (!match) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
}

export function parseAspectRatio(value: string) {
    const match = String(value || "").match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!width || !height) return null;
    return { width, height };
}

// Presentation/input mapping only. Available ratios still come from model cards.
export function normalizeVideoRatio(value: string) {
    const ratio = value.trim();
    return ratio === "自适应" ? "adaptive" : ratio;
}

export function aspectRatioLabel(value: string) {
    return value === "adaptive" ? "自适应" : value;
}

export const videoRatioOptions = [
    { value: "1:1", width: 1, height: 1 },
    { value: "3:4", width: 3, height: 4 },
    { value: "4:3", width: 4, height: 3 },
    { value: "16:9", width: 16, height: 9 },
    { value: "9:16", width: 9, height: 16 },
    { value: "21:9", width: 21, height: 9 },
    { value: "auto", width: 0, height: 0 },
] as const;

export const VIDEO_SECONDS_MIN = 4;
export const VIDEO_SECONDS_MAX = 30;
export const IMAGE_SIZE_STEP = 16;
export const IMAGE_MIN_PIXELS = 655360;
export const IMAGE_MAX_PIXELS = 8294400;
export const IMAGE_MAX_EDGE = 3840;

export function videoSecondsRangeForModel(modelName?: string): { min: number; max: number } {
    const raw = String(modelName || "").trim().toLowerCase();
    if (raw.includes("happywan") || raw.includes("kling-4.5")) return { min: 4, max: 45 };
    if (raw.includes("muse")) return { min: 4, max: 60 };
    if (raw.includes("pixverse")) return { min: 5, max: 60 };
    if (
        raw.includes("seedance-2.0") ||
        raw.includes("seedance2.0") ||
        raw.includes("minimax-h3") ||
        raw.includes("sora-2.0") ||
        raw.includes("dola-2.")
    ) {
        return { min: 4, max: 15 };
    }
    return { min: VIDEO_SECONDS_MIN, max: VIDEO_SECONDS_MAX };
}

export function normalizeValidImageDimensions(
    width: number,
    height: number,
    options?: { step?: number; minPixels?: number; maxPixels?: number; maxEdge?: number; maxRatio?: number },
): { width: number; height: number } | null {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    const maxRatio = options?.maxRatio ?? 3;
    if (Math.max(width, height) / Math.min(width, height) > maxRatio) return null;

    const step = Math.max(1, Math.floor(options?.step ?? IMAGE_SIZE_STEP));
    const maxEdge = options?.maxEdge ?? IMAGE_MAX_EDGE;
    const minPixels = options?.minPixels ?? IMAGE_MIN_PIXELS;
    const maxPixels = options?.maxPixels ?? IMAGE_MAX_PIXELS;
    const targetRatio = width / height;

    let w = width;
    let h = height;
    if (maxEdge > 0 && Math.max(w, h) > maxEdge) {
        const edgeScale = maxEdge / Math.max(w, h);
        w *= edgeScale;
        h *= edgeScale;
    }

    w = alignNearest(w, step);
    h = alignNearest(h, step);
    if (maxEdge > 0) {
        while (w > maxEdge) w = Math.max(step, w - step);
        while (h > maxEdge) h = Math.max(step, h - step);
    }

    if (maxPixels > 0 && w * h > maxPixels) {
        const shrink = Math.sqrt(maxPixels / (w * h));
        w = alignFloor(w * shrink, step);
        h = alignFloor(h * shrink, step);
        while (w * h > maxPixels && (w > step || h > step)) {
            if (w / h > targetRatio && w > step) w -= step;
            else if (h > step) h -= step;
            else w = Math.max(step, w - step);
        }
    }

    if (minPixels > 0 && w * h < minPixels) {
        const grow = Math.sqrt(minPixels / (w * h));
        w = alignMeasure(w * grow, step);
        h = alignMeasure(h * grow, step);
        while (w * h < minPixels) {
            if (w / h < targetRatio && (!maxEdge || w + step <= maxEdge)) w += step;
            else if (!maxEdge || h + step <= maxEdge) h += step;
            else if (w + step <= maxEdge) w += step;
            else break;
        }
    }

    return { width: w, height: h };
}

export function normalizeMediaScale(value: string | undefined) {
    const scale = String(value || "").trim().toLowerCase();
    if (scale === "2k" || scale === "2048") return "2k";
    if (scale === "4k" || scale === "3840") return "4k";
    if (scale === "auto") return "auto";
    if (mediaScaleOptions.includes(scale as (typeof mediaScaleOptions)[number])) return scale;
    return "1k";
}

export function inferMediaScale(size: string, storedScale?: string) {
    if (storedScale) return normalizeMediaScale(storedScale);
    const trimmed = String(size || "").trim();
    if (/^[124]k$/i.test(trimmed)) return normalizeMediaScale(trimmed);
    if (!trimmed || trimmed === "auto") return "auto";
    if (parseAspectRatio(trimmed)) return "auto";
    const pixels = parsePixelSize(trimmed);
    if (!pixels) return "auto";
    const longSide = Math.max(pixels.width, pixels.height);
    if (longSide >= 2800) return "4k";
    if (longSide >= 1536) return "2k";
    return "1k";
}

export function inferMediaRatio(size: string, fallback = "1:1") {
    if (!size || size === "auto") return "auto";
    if (mediaRatioOptions.some((item) => item.value === size)) return size;
    const pixels = parsePixelSize(size) || parseAspectRatio(size);
    if (!pixels) return fallback;
    const target = pixels.width / pixels.height;
    return mediaRatioOptions
        .filter((item) => item.value !== "auto")
        .reduce((best, item) => {
            const current = item.width / item.height;
            const bestOption = mediaRatioOptions.find((option) => option.value === best);
            const bestRatio = (bestOption?.width || 1) / Math.max(1, bestOption?.height || 1);
            return Math.abs(current - target) < Math.abs(bestRatio - target) ? item.value : best;
        }, fallback);
}

export function computeMediaSize(
    scale: string,
    ratio: string,
    options?: { step?: number; minPixels?: number; maxPixels?: number; maxEdge?: number },
) {
    if (ratio === "auto" || !ratio) return "auto";
    const parsed = parseAspectRatio(ratio);
    if (!parsed) return "auto";
    const normalizedScale = normalizeMediaScale(scale);
    if (normalizedScale === "auto") return ratio;
    const longSide = SCALE_LONG_SIDE[normalizedScale] || SCALE_LONG_SIDE["1k"];
    const landscape = parsed.width >= parsed.height;
    const rawWidth = landscape ? longSide : (longSide * parsed.width) / parsed.height;
    const rawHeight = landscape ? (longSide * parsed.height) / parsed.width : longSide;
    const normalized = normalizeValidImageDimensions(rawWidth, rawHeight, {
        step: options?.step ?? IMAGE_SIZE_STEP,
        minPixels: options?.minPixels ?? IMAGE_MIN_PIXELS,
        maxPixels: options?.maxPixels ?? IMAGE_MAX_PIXELS,
        maxEdge: options?.maxEdge ?? IMAGE_MAX_EDGE,
    });
    if (!normalized) return "auto";
    return `${normalized.width}x${normalized.height}`;
}

export function readMediaDimensions(size: string, scale: string, ratio: string, options?: { step?: number; minPixels?: number }) {
    const pixels = parsePixelSize(size);
    if (pixels) return pixels;
    const computed = computeMediaSize(scale === "auto" ? "1k" : scale, ratio === "auto" ? "1:1" : ratio, options);
    return parsePixelSize(computed) || { width: 0, height: 0 };
}

export function clampVideoSeconds(value: string, maxSeconds = VIDEO_SECONDS_MAX) {
    const seconds = Math.floor(Number(value) || 6);
    return String(Math.max(VIDEO_SECONDS_MIN, Math.min(maxSeconds, seconds)));
}

export function parseVideoResolution(value: string | undefined) {
    const raw = String(value || "").trim().toLowerCase();
    if (raw === "low") return "480";
    if (raw === "auto" || raw === "high" || raw === "medium") return "720";
    if (raw === "4k" || raw === "2160" || raw === "2160p") return "2160";
    const number = raw.replace(/p$/i, "");
    return /^\d+$/.test(number) && Number(number) > 0 ? number : "720";
}

export function inferVideoRatio(size: string) {
    if (!size || size === "auto") return "auto";
    if (videoRatioOptions.some((item) => item.value === size)) return size;
    const pixels = parsePixelSize(size) || parseAspectRatio(size);
    if (!pixels) return "16:9";
    const target = pixels.width / pixels.height;
    return videoRatioOptions
        .filter((item) => item.value !== "auto")
        .reduce((best, item) => {
            const current = item.width / item.height;
            const bestOption = videoRatioOptions.find((option) => option.value === best);
            const bestRatio = (bestOption?.width || 16) / (bestOption?.height || 9);
            return Math.abs(current - target) < Math.abs(bestRatio - target) ? item.value : best;
        }, "16:9");
}

export function computeVideoSize(resolution: string, ratio: string) {
    if (ratio === "auto" || !ratio) return "auto";
    const parsed = parseAspectRatio(ratio);
    if (!parsed) return "auto";
    const p = Math.max(1, Math.floor(Number(parseVideoResolution(resolution)) || 720));
    const landscape = parsed.width >= parsed.height;
    const width = evenRound(landscape ? (p * parsed.width) / parsed.height : p);
    const height = evenRound(landscape ? p : (p * parsed.height) / parsed.width);
    return `${width}x${height}`;
}

export function readVideoDimensions(size: string, resolution: string, ratio: string) {
    const pixels = parsePixelSize(size);
    if (pixels) return pixels;
    const computed = computeVideoSize(resolution, ratio === "auto" ? "16:9" : ratio);
    return parsePixelSize(computed) || { width: 0, height: 0 };
}

function alignMeasure(value: number, step: number) {
    if (step <= 1) return Math.max(1, Math.round(value));
    return Math.max(step, Math.ceil(value / step) * step);
}

function alignNearest(value: number, step: number) {
    if (step <= 1) return Math.max(1, Math.round(value));
    return Math.max(step, Math.round(value / step) * step);
}

function alignFloor(value: number, step: number) {
    if (step <= 1) return Math.max(1, Math.floor(value));
    return Math.max(step, Math.floor(value / step) * step);
}

function evenRound(value: number) {
    return Math.max(2, Math.round(value / 2) * 2);
}
