import { readFileAsDataUrl } from "@/lib/image-utils";
import { imageToFile } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";

const DEFAULT_MAX_EDGE = 2560;
const COMPRESSED_PASSTHROUGH_BYTES = 4 * 1024 * 1024;
const LOSSLESS_PASSTHROUGH_BYTES = Math.round(1.5 * 1024 * 1024);
const STRICT_RELAY_SOFT_TARGET_BYTES = Math.round(9.5 * 1024 * 1024);
const GENTLE_STEP2_MAX_EDGE = 2048;
const GENTLE_STEP2_QUALITY = 0.86;
const MAX_CACHE_ENTRIES = 24;
const MAX_CACHE_BYTES = 24 * 1024 * 1024;
const MIN_REDUCTION_RATIO = 0.95;

/** Determine whether an image is already a lossy/compact format (JPEG/WebP) vs uncompressed/lossless (PNG/BMP/TIFF). */
export function isAlreadyCompressedImageFormat(mimeType?: string, fileName?: string): boolean {
    const mime = String(mimeType || "").split(";")[0].trim().toLowerCase();
    const name = String(fileName || "").trim().toLowerCase();
    return (
        mime === "image/jpeg" ||
        mime === "image/jpg" ||
        mime === "image/webp" ||
        name.endsWith(".jpg") ||
        name.endsWith(".jpeg") ||
        name.endsWith(".webp")
    );
}

/** Resolve format-aware size threshold and baseline quality according to actual image properties. */
export function resolveAdaptiveImagePolicy(mimeType?: string, fileName?: string, longestEdge = 0) {
    const alreadyCompressed = isAlreadyCompressedImageFormat(mimeType, fileName);
    return {
        alreadyCompressed,
        sizeThresholdBytes: alreadyCompressed ? COMPRESSED_PASSTHROUGH_BYTES : LOSSLESS_PASSTHROUGH_BYTES,
        quality: alreadyCompressed ? 0.92 : longestEdge >= 2048 ? 0.93 : 0.94,
    };
}

export type OutboundImageSlimResult = {
    blob: Blob;
    fileName: string;
    mimeType: string;
    slimmed: boolean;
};

type CachedSlimEntry = {
    result: OutboundImageSlimResult;
    bytes: number;
};

const slimCache = new Map<string, CachedSlimEntry>();
let slimCacheBytes = 0;

function readCachedSlim(cacheKey: string): OutboundImageSlimResult | undefined {
    const entry = slimCache.get(cacheKey);
    if (!entry) return undefined;
    // Refresh LRU order on read
    slimCache.delete(cacheKey);
    slimCache.set(cacheKey, entry);
    return entry.result;
}

function writeCachedSlim(cacheKey: string, result: OutboundImageSlimResult): void {
    const bytes = result.blob.size || 0;
    if (bytes > MAX_CACHE_BYTES) return;
    const prev = slimCache.get(cacheKey);
    if (prev) {
        slimCacheBytes -= prev.bytes;
        slimCache.delete(cacheKey);
    }
    while (slimCache.size >= MAX_CACHE_ENTRIES || slimCacheBytes + bytes > MAX_CACHE_BYTES) {
        const oldestKey = slimCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = slimCache.get(oldestKey);
        slimCache.delete(oldestKey);
        if (oldest) slimCacheBytes -= oldest.bytes;
    }
    slimCache.set(cacheKey, { result, bytes });
    slimCacheBytes += bytes;
}

/** Clear cached outbound slimmed image blobs (used by tests or cleanup). */
export function clearOutboundImageSlimCache(): void {
    slimCache.clear();
    slimCacheBytes = 0;
}

function isPngSignature(bytes: Uint8Array): boolean {
    return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    );
}

function hasAnimatedPngHeader(bytes: Uint8Array): boolean {
    if (!isPngSignature(bytes)) return false;
    // Walk PNG chunks until IDAT; APNG places acTL before the first IDAT frame.
    let offset = 8;
    while (offset + 8 <= bytes.length) {
        const length =
            ((bytes[offset] << 24) |
                (bytes[offset + 1] << 16) |
                (bytes[offset + 2] << 8) |
                bytes[offset + 3]) >>>
            0;
        const c0 = bytes[offset + 4];
        const c1 = bytes[offset + 5];
        const c2 = bytes[offset + 6];
        const c3 = bytes[offset + 7];
        // "acTL"
        if (c0 === 0x61 && c1 === 0x63 && c2 === 0x54 && c3 === 0x4c) return true;
        // "IDAT"
        if (c0 === 0x49 && c1 === 0x44 && c2 === 0x41 && c3 === 0x54) return false;
        const step = 12 + length;
        if (step <= 12 || offset + step > bytes.length) break;
        offset += step;
    }
    return false;
}

function hasAnimatedWebpHeader(bytes: Uint8Array): boolean {
    if (bytes.length < 21) return false;
    // "RIFF" ... "WEBP"
    const isRiffWebp =
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50;
    if (!isRiffWebp) return false;
    // "VP8X" extended header stores animation flag in bit 1 (0x02) of byte 20
    if (
        bytes[12] === 0x56 &&
        bytes[13] === 0x50 &&
        bytes[14] === 0x38 &&
        bytes[15] === 0x58 &&
        (bytes[20] & 0x02) !== 0
    ) {
        return true;
    }
    const scanLimit = Math.min(bytes.length - 4, 124);
    for (let i = 12; i <= scanLimit; i += 1) {
        // "ANIM" chunk
        if (bytes[i] === 0x41 && bytes[i + 1] === 0x4e && bytes[i + 2] === 0x49 && bytes[i + 3] === 0x4d) {
            return true;
        }
    }
    return false;
}

/** Detect animated (GIF/APNG/animated WebP) or vector (SVG) image bytes/metadata to avoid flattening them. */
export function isAnimatedOrVectorImageHeader(bytes: Uint8Array, mimeType?: string, fileName?: string): boolean {
    const normalizedMime = String(mimeType || "").trim().toLowerCase();
    const normalizedName = String(fileName || "").trim().toLowerCase();
    if (
        normalizedMime === "image/gif" ||
        normalizedMime === "image/svg+xml" ||
        normalizedMime === "image/apng" ||
        normalizedName.endsWith(".gif") ||
        normalizedName.endsWith(".svg") ||
        normalizedName.endsWith(".apng")
    ) {
        return true;
    }
    if (bytes.length >= 4) {
        // GIF87a / GIF89a ("GIF8")
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
    }
    if (hasAnimatedPngHeader(bytes)) return true;
    if (hasAnimatedWebpHeader(bytes)) return true;
    return false;
}

function replaceImageExtension(fileName: string, mimeType: string): string {
    const ext = mimeType === "image/webp" ? ".webp" : mimeType === "image/jpeg" ? ".jpg" : ".png";
    const trimmed = String(fileName || "").trim() || `reference${ext}`;
    const dotIdx = trimmed.lastIndexOf(".");
    if (dotIdx > 0 && trimmed.length - dotIdx <= 6) {
        return `${trimmed.slice(0, dotIdx)}${ext}`;
    }
    return `${trimmed}${ext}`;
}

async function encodeCanvasBlob(
    bitmap: ImageBitmap,
    width: number,
    height: number,
    mimeType: "image/webp" | "image/jpeg",
    quality: number,
): Promise<Blob | null> {
    if (typeof OffscreenCanvas === "function") {
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, width, height);
        if (typeof canvas.convertToBlob === "function") {
            return canvas.convertToBlob({ type: mimeType, quality });
        }
        return null;
    }
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, width, height);
        return new Promise<Blob | null>((resolve) => {
            canvas.toBlob((blob) => resolve(blob), mimeType, quality);
        });
    }
    return null;
}

/**
 * Create a high-fidelity, size-reduced outbound copy for oversized local reference images.
 * Original blobs stored on disk are never mutated.
 */
export async function slimOutboundReferenceImageBlob(
    blob: Blob,
    fileName = "reference.png",
    options?: {
        storageKey?: string;
        signal?: AbortSignal;
        maxEdge?: number;
        sizeThresholdBytes?: number;
        quality?: number;
    },
): Promise<OutboundImageSlimResult> {
    options?.signal?.throwIfAborted();
    const originalMime = blob.type || "image/png";
    const passthrough = (): OutboundImageSlimResult => ({
        blob,
        fileName: fileName || "reference.png",
        mimeType: originalMime,
        slimmed: false,
    });

    const maxEdge = options?.maxEdge ?? DEFAULT_MAX_EDGE;
    const basePolicy = resolveAdaptiveImagePolicy(originalMime, fileName);
    const sizeThresholdBytes = options?.sizeThresholdBytes ?? basePolicy.sizeThresholdBytes;
    const cacheKey = options?.storageKey?.trim()
        ? `${options.storageKey.trim()}::${blob.size}::${maxEdge}::${options?.quality ?? "auto"}`
        : "";
    if (cacheKey) {
        const hit = readCachedSlim(cacheKey);
        if (hit) return hit;
    }

    const headerSlice = blob.slice(0, 4096);
    const headerBytes = new Uint8Array(await headerSlice.arrayBuffer());
    options?.signal?.throwIfAborted();
    if (isAnimatedOrVectorImageHeader(headerBytes, originalMime, fileName)) {
        return passthrough();
    }

    if (
        typeof createImageBitmap !== "function" ||
        (typeof OffscreenCanvas !== "function" && typeof document === "undefined")
    ) {
        return passthrough();
    }

    let bitmap: ImageBitmap | null = null;
    try {
        bitmap = await createImageBitmap(blob);
        options?.signal?.throwIfAborted();
        const width = bitmap.width;
        const height = bitmap.height;
        if (!width || !height) return passthrough();

        const longest = Math.max(width, height);
        if (blob.size <= sizeThresholdBytes && longest <= maxEdge) {
            return passthrough();
        }

        const adaptiveQuality = options?.quality ?? resolveAdaptiveImagePolicy(originalMime, fileName, longest).quality;
        const encodeWithBounds = async (edgeLimit: number, q: number) => {
            const scale = longest > edgeLimit ? edgeLimit / longest : 1;
            const targetW = Math.max(1, Math.round(width * scale));
            const targetH = Math.max(1, Math.round(height * scale));
            const resized = targetW !== width || targetH !== height;
            let out = await encodeCanvasBlob(bitmap!, targetW, targetH, "image/webp", q);
            options?.signal?.throwIfAborted();
            let mime: "image/webp" | "image/jpeg" = "image/webp";
            if (!out || (out.type && out.type !== "image/webp")) {
                out = await encodeCanvasBlob(bitmap!, targetW, targetH, "image/jpeg", q);
                options?.signal?.throwIfAborted();
                mime = "image/jpeg";
            }
            return { encoded: out, mime, resized };
        };

        let attempt = await encodeWithBounds(maxEdge, adaptiveQuality);
        // If still above ~9.5MB under automatic settings, try one gentle step (2048px / 0.86) without over-degrading.
        if (
            options?.maxEdge === undefined
            && options?.quality === undefined
            && attempt.encoded
            && attempt.encoded.size > STRICT_RELAY_SOFT_TARGET_BYTES
        ) {
            const gentler = await encodeWithBounds(GENTLE_STEP2_MAX_EDGE, GENTLE_STEP2_QUALITY);
            if (gentler.encoded && gentler.encoded.size > 0 && gentler.encoded.size < attempt.encoded.size) {
                attempt = gentler;
            }
        }

        const { encoded, mime: targetMime, resized } = attempt;
        if (!encoded || !encoded.size) {
            return passthrough();
        }
        if (!resized && encoded.size >= blob.size * MIN_REDUCTION_RATIO) {
            return passthrough();
        }

        const result: OutboundImageSlimResult = {
            blob: encoded,
            fileName: replaceImageExtension(fileName, encoded.type || targetMime),
            mimeType: encoded.type || targetMime,
            slimmed: true,
        };
        if (cacheKey) writeCachedSlim(cacheKey, result);
        return result;
    } catch (error) {
        if (options?.signal?.aborted) throw error;
        return passthrough();
    } finally {
        bitmap?.close?.();
    }
}

/** Read a ReferenceImage as an outbound File, applying temporary high-detail WebP slimming when oversized. */
export async function outboundReferenceImageToFile(
    image: ReferenceImage,
    options?: { signal?: AbortSignal },
): Promise<File> {
    const rawFile = await imageToFile(image, options);
    options?.signal?.throwIfAborted();
    const result = await slimOutboundReferenceImageBlob(rawFile, rawFile.name || image.name || "reference.png", {
        storageKey: image.storageKey,
        signal: options?.signal,
    });
    if (!result.slimmed) return rawFile;
    return new File([result.blob], result.fileName, { type: result.mimeType });
}

/** Read a ReferenceImage as a data URL (or existing public URL), using the slimmed outbound File copy when local. */
export async function outboundReferenceImageToDataUrl(
    image: ReferenceImage,
    options?: { signal?: AbortSignal },
): Promise<string> {
    options?.signal?.throwIfAborted();
    const existing = String(image.dataUrl || image.url || "").trim();
    if (/^https?:\/\//i.test(existing)) {
        try {
            const host = new URL(existing).hostname.toLowerCase();
            if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1" && !host.endsWith(".local")) {
                return existing;
            }
        } catch {
            // Fall through to local read
        }
    }
    const file = await outboundReferenceImageToFile(image, options);
    return readFileAsDataUrl(file, options);
}
