const fs = require("node:fs");
const path = require("node:path");
const { guessMimeTypeFromExt } = require("./media-repository.cjs");

function parseWindowsDropFilesBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length <= 20) return [];
    const offset = buf.readUInt32LE(0);
    const fWide = buf.readUInt32LE(16) !== 0;
    if (offset < 20 || offset >= buf.length) return [];
    const slice = buf.subarray(offset);
    if (fWide) {
        const evenLen = slice.length - (slice.length % 2);
        if (evenLen <= 0) return [];
        const decoded = slice.subarray(0, evenLen).toString("utf16le");
        const paths = [];
        for (const entry of decoded.split("\0")) {
            if (!entry) break;
            paths.push(entry);
        }
        return paths;
    }
    const decoded = slice.toString("utf8");
    const paths = [];
    for (const entry of decoded.split("\0")) {
        if (!entry) break;
        paths.push(entry);
    }
    return paths;
}

function parseWindowsFileNameWBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 2) return "";
    const evenLen = buf.length - (buf.length % 2);
    if (evenLen <= 0) return "";
    const decoded = buf.subarray(0, evenLen).toString("utf16le");
    const nullIdx = decoded.indexOf("\0");
    return (nullIdx >= 0 ? decoded.slice(0, nullIdx) : decoded).trim();
}

function parseMacFilenamesPlist(xmlText) {
    if (!xmlText || typeof xmlText !== "string") return [];
    const results = [];
    const regex = /<string>([\s\S]*?)<\/string>/gi;
    let match;
    while ((match = regex.exec(xmlText)) !== null) {
        const value = match[1]
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .trim();
        if (value) results.push(value);
    }
    return results;
}

async function extractClipboardMediaFiles({
    readBuffer,
    readText,
    readImage,
    maxFileBytes = 200 * 1024 * 1024,
} = {}) {
    const candidates = [];
    const seen = new Set();
    const addCandidate = (rawPath) => {
        const value = String(rawPath || "").trim();
        if (!value || seen.has(value)) return;
        seen.add(value);
        candidates.push(value);
    };

    if (typeof readBuffer === "function") {
        for (const p of parseWindowsDropFilesBuffer(readBuffer("CF_HDROP"))) addCandidate(p);
        const fileNameW = parseWindowsFileNameWBuffer(readBuffer("FileNameW"));
        if (fileNameW) addCandidate(fileNameW);
    }
    if (typeof readText === "function") {
        for (const p of parseMacFilenamesPlist(readText("NSFilenamesPboardType"))) addCandidate(p);
    }

    const files = [];
    for (const rawPath of candidates) {
        try {
            const resolved = path.resolve(rawPath);
            if (!fs.existsSync(resolved)) continue;
            const stat = await fs.promises.stat(resolved);
            if (!stat.isFile() || stat.size <= 0 || stat.size > maxFileBytes) continue;
            const mimeType = guessMimeTypeFromExt(resolved);
            if (!/^(image|video|audio)\//i.test(mimeType)) continue;
            const buf = await fs.promises.readFile(resolved);
            files.push({
                fileName: path.basename(resolved),
                mimeType,
                bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
            });
        } catch {
            // Skip unreadable or vanished clipboard file paths
        }
    }
    if (files.length > 0) return files;

    if (typeof readImage === "function") {
        try {
            const img = readImage();
            if (img && typeof img.isEmpty === "function" && !img.isEmpty() && typeof img.toPNG === "function") {
                const png = img.toPNG();
                if (png && png.length > 0) {
                    return [{
                        fileName: "clipboard-image.png",
                        mimeType: "image/png",
                        bytes: new Uint8Array(png.buffer, png.byteOffset, png.byteLength),
                    }];
                }
            }
        } catch {
            // Ignore image fallback errors
        }
    }
    return [];
}

module.exports = {
    parseWindowsDropFilesBuffer,
    parseWindowsFileNameWBuffer,
    parseMacFilenamesPlist,
    extractClipboardMediaFiles,
};
