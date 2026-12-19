import { fileTypeFromBlob } from "file-type";

export type MediaFileKind = "image" | "audio" | "video";

/** Used at the file-write boundary, never for ordinary canvas edits. */
export async function mediaBlobFingerprint(blob: Blob) {
    const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export type InspectedMediaFile = {
    kind: MediaFileKind;
    mimeType: string;
    width?: number;
    height?: number;
};

export type MediaInspectionOptions = {
    signal?: AbortSignal;
    trustedRawAudioFormat?: "pcm";
};

const TEXT_PROBE_LIMIT = 64 * 1024;
const TYPE_PROBE_TIMEOUT_MS = 5_000;
// Keep this bounded browser preflight aligned with the server's raster envelope
// policy. The server still owns authoritative parsing and full image decoding.
const MAX_PNG_TRAILING_BYTES = 64 * 1024;
const PNG_IEND_CHUNK = [0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];
const DETECTABLE_DECLARED_TYPES = new Set([
    "image/avif",
    "image/bmp",
    "image/gif",
    "image/heic",
    "image/heif",
    "image/jpeg",
    "image/png",
    "image/tiff",
    "image/webp",
    "audio/aac",
    "audio/flac",
    "audio/m4a",
    "audio/mp4",
    "audio/mpeg",
    "audio/ogg",
    "audio/opus",
    "audio/wav",
    "audio/wave",
    "audio/x-wav",
    "video/avi",
    "video/mp4",
    "video/mpeg",
    "video/ogg",
    "video/quicktime",
    "video/webm",
    "video/x-matroska",
    "video/x-msvideo",
]);
const IMAGE_EXTENSIONS = new Set(["avif", "bmp", "gif", "heic", "heif", "ico", "j2c", "jls", "jp2", "jpg", "jxl", "png", "psd", "tif", "webp"]);
const AUDIO_EXTENSIONS = new Set(["aac", "aif", "amr", "ape", "flac", "m4a", "m4b", "mp1", "mp2", "mp3", "mpc", "oga", "ogg", "opus", "qcp", "spx", "wav", "wv"]);
const VIDEO_EXTENSIONS = new Set(["3g2", "3gp", "avi", "f4v", "flv", "m4v", "mkv", "mov", "mp4", "mpg", "mts", "mxf", "ogm", "ogv", "webm"]);

export async function inspectMediaBlob(blob: Blob, expectedKind?: MediaFileKind, options: MediaInspectionOptions = {}): Promise<InspectedMediaFile> {
    if (!blob.size) throw invalidMediaError();
    const prefix = await readBytes(blob, 0, Math.min(blob.size, TEXT_PROBE_LIMIT), options.signal);
    const declaredType = blob.type.split(";", 1)[0].trim().toLowerCase();
    const text = decodeTextPrefix(prefix);

    if (isSvgDocument(text, declaredType)) {
        const dims = parseSvgDimensions(text);
        return accept({ kind: "image", mimeType: "image/svg+xml", ...dims }, expectedKind);
    }
    if (looksLikeTextResponse(text, declaredType)) throw invalidMediaError();
    if (options.trustedRawAudioFormat === "pcm" && expectedKind === "audio" && declaredType === "audio/pcm" && blob.size >= 2) {
        return { kind: "audio", mimeType: "audio/pcm" };
    }
    if (await isObviouslyTruncated(blob, prefix, options.signal)) throw invalidMediaError();

    const detected = await detectMaintainedFileType(blob, options.signal);
    if (detected) {
        const kind = mediaKindFor(detected.mime, detected.ext, declaredType, expectedKind);
        if (!kind) throw invalidMediaError();
        const dims = kind === "image" ? await probeImageHeaderDimensions(blob, prefix, detected.mime, options.signal) : undefined;
        return accept({ kind, mimeType: detected.mime, ...dims }, expectedKind);
    }

    if (DETECTABLE_DECLARED_TYPES.has(declaredType)) throw invalidMediaError();
    const declaredKind = kindFromMime(declaredType);
    if (!declaredKind) throw invalidMediaError();
    const dims = declaredKind === "image" ? await probeImageHeaderDimensions(blob, prefix, declaredType, options.signal) : undefined;
    return accept({ kind: declaredKind, mimeType: declaredType, ...dims }, expectedKind);
}

export function isMediaValidationError(error: unknown) {
    return error instanceof Error && error.name === "MediaValidationError";
}

async function detectMaintainedFileType(blob: Blob, signal?: AbortSignal) {
    throwIfAborted(signal);
    // Keep the existing inspection deadline without requiring newer static
    // AbortSignal APIs. Older embedded browsers can still inspect normal files.
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TYPE_PROBE_TIMEOUT_MS);
    try {
        return await fileTypeFromBlob(blob, { signal: controller.signal });
    } catch (error) {
        throwIfAborted(signal);
        if (timedOut) throw inspectionError("MediaInspectionTimeoutError", error);
        throw inspectionError("MediaInspectionUnavailableError", error);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
    }
}

function mediaKindFor(mimeType: string, extension: string, declaredType: string, expectedKind?: MediaFileKind): MediaFileKind | null {
    const mimeKind = kindFromMime(mimeType);
    if (mimeKind) return mimeKind;
    if (IMAGE_EXTENSIONS.has(extension)) return "image";
    if (AUDIO_EXTENSIONS.has(extension)) return "audio";
    if (VIDEO_EXTENSIONS.has(extension)) return "video";
    if (["ogg", "mp4"].includes(extension)) return expectedKind || kindFromMime(declaredType);
    return null;
}

function kindFromMime(mimeType: string): MediaFileKind | null {
    if (mimeType.startsWith("image/")) return "image";
    if (mimeType.startsWith("audio/")) return "audio";
    if (mimeType.startsWith("video/")) return "video";
    return null;
}

function accept(value: InspectedMediaFile, expectedKind?: MediaFileKind) {
    if (expectedKind && value.kind !== expectedKind) throw invalidMediaError();
    return value;
}

async function isObviouslyTruncated(blob: Blob, prefix: Uint8Array, signal?: AbortSignal) {
    if (matches(prefix, [137, 80, 78, 71, 13, 10, 26, 10])) {
        if (blob.size < 45) return true;
        const finalChunk = await readBytes(blob, blob.size - PNG_IEND_CHUNK.length, blob.size, signal);
        if (matches(finalChunk, PNG_IEND_CHUNK)) return false;
        const probeLength = Math.min(blob.size, MAX_PNG_TRAILING_BYTES + PNG_IEND_CHUNK.length);
        const tail = await readBytes(blob, blob.size - probeLength, blob.size, signal);
        const iendOffset = lastIndexOfSignature(tail, PNG_IEND_CHUNK);
        return iendOffset < 0 || tail.length - iendOffset - PNG_IEND_CHUNK.length > MAX_PNG_TRAILING_BYTES;
    }
    if (matches(prefix, [0xff, 0xd8])) return blob.size < 32 || hasInvalidFirstJpegSegmentLength(prefix);
    if (asciiAt(prefix, "GIF87a") || asciiAt(prefix, "GIF89a")) return blob.size < 14;
    if (asciiAt(prefix, "BM")) return blob.size < 26;
    if (asciiAt(prefix, "RIFF") && asciiAt(prefix, "WAVE", 8)) return blob.size < 44 || readUint32LittleEndian(prefix, 4) < 4;
    if (asciiAt(prefix, "fLaC")) return blob.size < 42;
    if (asciiAt(prefix, "OggS")) return blob.size < 28;
    if (asciiAt(prefix, "RIFF") && asciiAt(prefix, "WEBP", 8)) return blob.size < 30;
    if (asciiAt(prefix, "ftyp", 4)) return blob.size <= 24;
    return false;
}

function hasInvalidFirstJpegSegmentLength(bytes: Uint8Array) {
    if (bytes.length < 6 || bytes[2] !== 0xff) return false;
    const marker = bytes[3];
    const hasNoLength = marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9);
    return !hasNoLength && ((bytes[4] << 8) | bytes[5]) < 2;
}

function readUint32LittleEndian(bytes: Uint8Array, offset: number) {
    if (bytes.length < offset + 4) return 0;
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function decodeTextPrefix(bytes: Uint8Array) {
    return new TextDecoder("utf-8", { fatal: false })
        .decode(bytes)
        .replace(/^\uFEFF/, "")
        .trimStart();
}

function isSvgDocument(text: string, declaredType: string) {
    if (declaredType && declaredType !== "image/svg+xml") return false;
    const svgStart = text.search(/<svg(?:\s|>)/i);
    if (svgStart < 0 || svgStart > 16 * 1024) return false;
    const preamble = text
        .slice(0, svgStart)
        .replace(/<\?xml[\s\S]*?\?>/gi, "")
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<!doctype\s+svg[\s\S]*?>/gi, "");
    return !preamble.trim();
}

function looksLikeTextResponse(text: string, declaredType: string) {
    if (declaredType.startsWith("text/") || declaredType.includes("json") || declaredType.includes("xml") || declaredType.includes("html")) return true;
    const prefix = text.slice(0, 512).toLowerCase();
    if (/^(?:<!doctype\s+html|<html|<head|<body|<title|\{|\[)/.test(prefix)) return true;
    const sample = text.slice(0, 256);
    const printable = [...sample].filter((character) => character === "\r" || character === "\n" || character === "\t" || (character >= " " && character <= "~")).length;
    return sample.length >= 8 && printable / sample.length > 0.95 && /(?:error|bad gateway|upstream|unauthorized|forbidden|not found|internal server)/i.test(sample);
}

async function readBytes(blob: Blob, start: number, end: number, signal?: AbortSignal) {
    throwIfAborted(signal);
    const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    throwIfAborted(signal);
    return bytes;
}

function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

function invalidMediaError() {
    const error = new Error("媒体文件无效、明显损坏或格式不受支持");
    error.name = "MediaValidationError";
    return error;
}

function inspectionError(name: "MediaInspectionUnavailableError" | "MediaInspectionTimeoutError", cause: unknown) {
    const error = new Error("媒体文件检查暂时不可用，请重试", { cause });
    error.name = name;
    return error;
}

function matches(bytes: Uint8Array, signature: number[]) {
    return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

function lastIndexOfSignature(bytes: Uint8Array, signature: number[]) {
    for (let offset = bytes.length - signature.length; offset >= 0; offset--) {
        if (matches(bytes.subarray(offset), signature)) return offset;
    }
    return -1;
}

function asciiAt(bytes: Uint8Array, value: string, offset = 0) {
    return offset >= 0 && offset + value.length <= bytes.length && [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

function readUint16BigEndian(bytes: Uint8Array, offset: number) {
    return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LittleEndian(bytes: Uint8Array, offset: number) {
    return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BigEndian(bytes: Uint8Array, offset: number) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function validDimensionPair(width: number, height: number) {
    return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 && width <= 100_000 && height <= 100_000
        ? { width, height }
        : undefined;
}

function parseSvgDimensions(text: string): { width: number; height: number } | undefined {
    const svgMatch = /<svg\b([^>]*)>/i.exec(text);
    if (!svgMatch) return undefined;
    const attrs = svgMatch[1];
    const viewBoxMatch = /viewBox\s*=\s*["']\s*[+-]?\d+(?:\.\d+)?[\s,]+[+-]?\d+(?:\.\d+)?[\s,]+([+-]?\d+(?:\.\d+)?)[\s,]+([+-]?\d+(?:\.\d+)?)/i.exec(attrs);
    if (viewBoxMatch) {
        const w = Math.round(Number(viewBoxMatch[1]));
        const h = Math.round(Number(viewBoxMatch[2]));
        if (w > 0 && h > 0) return { width: w, height: h };
    }
    const widthMatch = /\bwidth\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(attrs);
    const heightMatch = /\bheight\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(attrs);
    if (widthMatch && heightMatch) {
        const w = Math.round(Number(widthMatch[1]));
        const h = Math.round(Number(heightMatch[1]));
        if (w > 0 && h > 0) return { width: w, height: h };
    }
    return undefined;
}

function readExifOrientation(bytes: Uint8Array, app1Start: number, segmentLength: number): number {
    const tiffStart = app1Start + 6;
    if (tiffStart + 8 > app1Start + segmentLength || tiffStart + 8 > bytes.length) return 1;
    if (asciiAt(bytes, "Exif\0\0", app1Start) === false) return 1;
    const endian = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49 ? "le"
        : bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d ? "be" : null;
    if (!endian) return 1;
    const u16 = (off: number) => endian === "le" ? readUint16LittleEndian(bytes, off) : readUint16BigEndian(bytes, off);
    const u32 = (off: number) => endian === "le" ? readUint32LittleEndian(bytes, off) : readUint32BigEndian(bytes, off);
    if (u16(tiffStart + 2) !== 42) return 1;
    const ifd0Offset = u32(tiffStart + 4);
    const ifd0 = tiffStart + ifd0Offset;
    if (ifd0 + 2 > bytes.length) return 1;
    const count = u16(ifd0);
    for (let i = 0; i < count; i++) {
        const entry = ifd0 + 2 + i * 12;
        if (entry + 12 > bytes.length) break;
        if (u16(entry) === 0x0112) {
            return u16(entry + 8);
        }
    }
    return 1;
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
    let offset = 2;
    let orientation = 1;
    while (offset + 4 <= bytes.length) {
        if (bytes[offset] !== 0xff) {
            offset += 1;
            continue;
        }
        while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
        if (offset >= bytes.length) break;
        const marker = bytes[offset++];
        if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
        if (offset + 2 > bytes.length) break;
        const segLen = readUint16BigEndian(bytes, offset);
        if (segLen < 2 || offset + segLen > bytes.length) break;
        if (marker === 0xe1 && segLen > 14) {
            orientation = readExifOrientation(bytes, offset + 2, segLen - 2);
        } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && segLen >= 7) {
            const height = readUint16BigEndian(bytes, offset + 3);
            const width = readUint16BigEndian(bytes, offset + 5);
            const dims = validDimensionPair(width, height);
            if (!dims) return undefined;
            return orientation >= 5 && orientation <= 8 ? { width: dims.height, height: dims.width } : dims;
        }
        offset += segLen;
    }
    return undefined;
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
    if (bytes.length < 30 || !asciiAt(bytes, "RIFF", 0) || !asciiAt(bytes, "WEBP", 8)) return undefined;
    if (asciiAt(bytes, "VP8X", 12) && bytes.length >= 30) {
        const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
        const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
        return validDimensionPair(w, h);
    }
    if (asciiAt(bytes, "VP8 ", 12) && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
        const w = readUint16LittleEndian(bytes, 26) & 0x3fff;
        const h = readUint16LittleEndian(bytes, 28) & 0x3fff;
        return validDimensionPair(w, h);
    }
    if (asciiAt(bytes, "VP8L", 12) && bytes.length >= 25 && bytes[20] === 0x2f) {
        const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24];
        const w = 1 + (b0 | ((b1 & 0x3f) << 8));
        const h = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
        return validDimensionPair(w, h);
    }
    return undefined;
}

async function probeImageHeaderDimensions(
    blob: Blob,
    prefix: Uint8Array,
    mimeType: string,
    signal?: AbortSignal,
): Promise<{ width: number; height: number } | undefined> {
    if (mimeType === "image/png" && prefix.length >= 24 && matches(prefix, [137, 80, 78, 71, 13, 10, 26, 10])) {
        return validDimensionPair(readUint32BigEndian(prefix, 16), readUint32BigEndian(prefix, 20));
    }
    if (mimeType === "image/gif" && prefix.length >= 10 && (asciiAt(prefix, "GIF87a") || asciiAt(prefix, "GIF89a"))) {
        return validDimensionPair(readUint16LittleEndian(prefix, 6), readUint16LittleEndian(prefix, 8));
    }
    if (mimeType === "image/bmp" && prefix.length >= 26 && asciiAt(prefix, "BM")) {
        const w = readUint32LittleEndian(prefix, 18) | 0;
        const h = Math.abs(readUint32LittleEndian(prefix, 22) | 0);
        return validDimensionPair(w, h);
    }
    if (mimeType === "image/webp") {
        return parseWebpDimensions(prefix);
    }
    if (mimeType === "image/jpeg") {
        const fromPrefix = parseJpegDimensions(prefix);
        if (fromPrefix || blob.size <= prefix.length) return fromPrefix;
        try {
            const extended = await readBytes(blob, 0, Math.min(blob.size, 256 * 1024), signal);
            return parseJpegDimensions(extended);
        } catch {
            return undefined;
        }
    }
    return undefined;
}
