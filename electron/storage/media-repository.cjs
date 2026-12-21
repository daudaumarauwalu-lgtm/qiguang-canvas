const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
    createUniqueTempPath,
    ensureDir,
    moveTempFileAtomically,
    readJsonSafe,
    writeJsonSafeAsync,
} = require("./fs-json.cjs");

function guessMimeTypeFromExt(filePath) {
    const ext = path.extname(String(filePath || "")).toLowerCase();
    const map = {
        ".html": "text/html; charset=utf-8",
        ".htm": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".cjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".map": "application/json; charset=utf-8",
        ".txt": "text/plain; charset=utf-8",
        ".md": "text/markdown; charset=utf-8",
        ".markdown": "text/markdown; charset=utf-8",
        ".csv": "text/csv; charset=utf-8",
        ".ico": "image/x-icon",
        ".woff": "font/woff",
        ".woff2": "font/woff2",
        ".ttf": "font/ttf",
        ".otf": "font/otf",
        ".wasm": "application/wasm",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".bmp": "image/bmp",
        ".avif": "image/avif",
        ".svg": "image/svg+xml",
        ".tif": "image/tiff",
        ".tiff": "image/tiff",
        ".mp4": "video/mp4",
        ".m4v": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".mkv": "video/x-matroska",
        ".avi": "video/x-msvideo",
        ".ogv": "video/ogg",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".ogg": "audio/ogg",
        ".oga": "audio/ogg",
        ".m4a": "audio/mp4",
        ".aac": "audio/aac",
        ".flac": "audio/flac",
        ".opus": "audio/opus",
        ".pcm": "audio/pcm",
    };
    return map[ext] || "application/octet-stream";
}

function extensionFromMimeType(mimeType) {
    const clean = String(mimeType || "").split(";")[0].trim().toLowerCase();
    const map = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/webp": ".webp",
        "image/gif": ".gif",
        "image/bmp": ".bmp",
        "image/avif": ".avif",
        "image/svg+xml": ".svg",
        "image/tiff": ".tif",
        "video/mp4": ".mp4",
        "video/quicktime": ".mov",
        "video/webm": ".webm",
        "video/x-matroska": ".mkv",
        "video/ogg": ".ogv",
        "audio/mpeg": ".mp3",
        "audio/mp3": ".mp3",
        "audio/wav": ".wav",
        "audio/x-wav": ".wav",
        "audio/ogg": ".ogg",
        "audio/webm": ".webm",
        "audio/mp4": ".m4a",
        "audio/aac": ".aac",
        "audio/flac": ".flac",
        "audio/opus": ".opus",
        "audio/pcm": ".pcm",
    };
    return map[clean] || ".bin";
}

function buildMediaFileStem(storageKey) {
    const cleanKey = String(storageKey || "").trim();
    const hash = crypto.createHash("sha256").update(cleanKey).digest("hex").slice(0, 10);
    const colonIdx = cleanKey.indexOf(":");
    const rawPrefix = (colonIdx > 0 ? cleanKey.slice(0, colonIdx) : "media").replace(/[^a-zA-Z0-9_-]/g, "") || "media";
    const rest = colonIdx >= 0 ? cleanKey.slice(colonIdx + 1) : cleanKey;
    const safeSlug = rest
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 42) || "item";
    return `${rawPrefix}_${safeSlug}_${hash}`;
}

function buildMediaFileName(storageKey, mimeType) {
    return `${buildMediaFileStem(storageKey)}${extensionFromMimeType(mimeType)}`;
}

function computeFileSha256Sync(filePath) {
    const fd = fs.openSync(filePath, "r");
    try {
        const hash = crypto.createHash("sha256");
        const chunk = Buffer.allocUnsafe(256 * 1024);
        let bytesRead = 0;
        while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
            hash.update(chunk.subarray(0, bytesRead));
        }
        return hash.digest("hex");
    } finally {
        fs.closeSync(fd);
    }
}

async function computeFileSha256(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash("sha256");
        const stream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("end", () => resolve(hash.digest("hex")));
        stream.on("error", reject);
    });
}

function createMediaRepository(mediaDir) {
    ensureDir(mediaDir);
    const indexPath = path.join(mediaDir, "media-index.json");
    const loaded = readJsonSafe(indexPath, null);
    const index = {
        schemaVersion: 1,
        items: loaded && typeof loaded === "object" && loaded.items && typeof loaded.items === "object"
            ? { ...loaded.items }
            : {},
    };
    const activeUploads = new Map();
    const ACTIVE_UPLOAD_TTL_MS = 15 * 60 * 1000;
    let diskStemCache = null;

    const persistIndex = () => writeJsonSafeAsync(indexPath, index);

    const reapStaleUploads = () => {
        const now = Date.now();
        for (const [id, upload] of activeUploads.entries()) {
            if (now - upload.createdAt > ACTIVE_UPLOAD_TTL_MS) {
                activeUploads.delete(id);
                void upload.handle.close().catch(() => {});
                void fs.promises.unlink(upload.tmpPath).catch(() => {});
            }
        }
    };

    const ensureDiskStemCache = () => {
        if (diskStemCache) return diskStemCache;
        const map = new Map();
        try {
            const entries = fs.readdirSync(mediaDir, { withFileTypes: true });
            for (const entry of entries) {
                if (!entry.isFile() || entry.name === "media-index.json" || entry.name.endsWith(".tmp")) continue;
                const dotIdx = entry.name.indexOf(".");
                if (dotIdx > 0) {
                    const stem = entry.name.slice(0, dotIdx);
                    if (!map.has(stem)) map.set(stem, entry.name);
                }
            }
        } catch {
            // Ignore directory scan errors
        }
        diskStemCache = map;
        return map;
    };

    const resolveEntry = (storageKey) => {
        const cleanKey = String(storageKey || "").trim();
        if (!cleanKey) return null;
        const existing = index.items[cleanKey];
        if (existing && typeof existing.fileName === "string") {
            const candidate = path.join(mediaDir, existing.fileName);
            if (fs.existsSync(candidate)) {
                try {
                    const stat = fs.statSync(candidate);
                    if (stat.isFile()) {
                        return {
                            storageKey: cleanKey,
                            fileName: existing.fileName,
                            filePath: candidate,
                            mimeType: existing.mimeType || guessMimeTypeFromExt(candidate),
                            bytes: stat.size,
                            createdAt: existing.createdAt,
                            updatedAt: existing.updatedAt,
                        };
                    }
                } catch {
                    // Fall through to self-healing scan
                }
            }
        }

        const stem = buildMediaFileStem(cleanKey);
        const matchedName = ensureDiskStemCache().get(stem);
        if (matchedName) {
            const filePath = path.join(mediaDir, matchedName);
            try {
                const stat = fs.statSync(filePath);
                if (stat.isFile()) {
                    const mimeType = (existing && existing.mimeType) || guessMimeTypeFromExt(matchedName);
                    const now = new Date().toISOString();
                    index.items[cleanKey] = {
                        fileName: matchedName,
                        mimeType,
                        bytes: stat.size,
                        createdAt: existing?.createdAt || now,
                        updatedAt: now,
                    };
                    void persistIndex().catch(() => {});
                    return {
                        storageKey: cleanKey,
                        fileName: matchedName,
                        filePath,
                        mimeType,
                        bytes: stat.size,
                        createdAt: index.items[cleanKey].createdAt,
                        updatedAt: index.items[cleanKey].updatedAt,
                    };
                }
            } catch {
                diskStemCache?.delete(stem);
            }
        }

        if (existing) {
            delete index.items[cleanKey];
            void persistIndex().catch(() => {});
        }
        return null;
    };

    const finalizeEntry = async (storageKey, fileName, mimeType, bytes, sha256) => {
        const previous = index.items[storageKey];
        if (previous && previous.fileName && previous.fileName !== fileName) {
            const prevPath = path.join(mediaDir, previous.fileName);
            try {
                if (fs.existsSync(prevPath)) await fs.promises.unlink(prevPath);
            } catch {
                // Ignore stale file cleanup error
            }
        }
        const now = new Date().toISOString();
        const nextHash = sha256 || previous?.sha256;
        index.items[storageKey] = {
            fileName,
            mimeType,
            bytes,
            ...(nextHash ? { sha256: nextHash } : {}),
            createdAt: previous?.createdAt || now,
            updatedAt: now,
        };
        if (diskStemCache) {
            diskStemCache.set(buildMediaFileStem(storageKey), fileName);
        }
        await persistIndex();
        return {
            ok: true,
            storageKey,
            fileName,
            filePath: path.join(mediaDir, fileName),
            mimeType,
            bytes,
            ...(nextHash ? { sha256: nextHash } : {}),
        };
    };

    return {
        mediaDir,
        async putMedia({ storageKey, bytes, mimeType }) {
            const cleanKey = String(storageKey || "").trim();
            if (!cleanKey) throw new Error("storageKey 不能为空");
            const safeMime = String(mimeType || "").split(";")[0].trim() || "application/octet-stream";
            const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
            const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
            const fileName = buildMediaFileName(cleanKey, safeMime);
            const targetPath = path.join(mediaDir, fileName);
            const tmpPath = createUniqueTempPath(targetPath);
            await fs.promises.mkdir(mediaDir, { recursive: true });
            try {
                await fs.promises.writeFile(tmpPath, buf);
                await moveTempFileAtomically(tmpPath, targetPath);
            } finally {
                try {
                    if (fs.existsSync(tmpPath)) await fs.promises.unlink(tmpPath);
                } catch {}
            }
            return finalizeEntry(cleanKey, fileName, safeMime, buf.byteLength, sha256);
        },
        async importFromDiskFile({ storageKey, sourcePath, mimeType }) {
            const cleanKey = String(storageKey || "").trim();
            if (!cleanKey) throw new Error("storageKey 不能为空");
            const safeMime = String(mimeType || "").split(";")[0].trim() || guessMimeTypeFromExt(sourcePath);
            const fileName = buildMediaFileName(cleanKey, safeMime);
            const targetPath = path.join(mediaDir, fileName);
            const tmpPath = createUniqueTempPath(targetPath);
            await fs.promises.mkdir(mediaDir, { recursive: true });
            try {
                await fs.promises.copyFile(sourcePath, tmpPath);
                const sha256 = await computeFileSha256(tmpPath);
                await moveTempFileAtomically(tmpPath, targetPath);
                const stat = await fs.promises.stat(targetPath);
                return await finalizeEntry(cleanKey, fileName, safeMime, stat.size, sha256);
            } finally {
                try {
                    if (fs.existsSync(tmpPath)) await fs.promises.unlink(tmpPath);
                } catch {}
            }
        },
        async beginWrite({ storageKey, mimeType }) {
            reapStaleUploads();
            const cleanKey = String(storageKey || "").trim();
            if (!cleanKey) throw new Error("storageKey 不能为空");
            const safeMime = String(mimeType || "").split(";")[0].trim() || "application/octet-stream";
            const fileName = buildMediaFileName(cleanKey, safeMime);
            const targetPath = path.join(mediaDir, fileName);
            const tmpPath = createUniqueTempPath(targetPath);
            await fs.promises.mkdir(mediaDir, { recursive: true });
            const handle = await fs.promises.open(tmpPath, "w");
            const uploadId = crypto.randomUUID();
            activeUploads.set(uploadId, {
                storageKey: cleanKey,
                mimeType: safeMime,
                fileName,
                targetPath,
                tmpPath,
                handle,
                hash: crypto.createHash("sha256"),
                writtenBytes: 0,
                createdAt: Date.now(),
            });
            return { ok: true, uploadId };
        },
        async appendChunk({ uploadId, chunk }) {
            const upload = activeUploads.get(uploadId);
            if (!upload) throw new Error("分块写入会话不存在或已结束");
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || []);
            if (buf.byteLength > 0) {
                await upload.handle.write(buf, 0, buf.byteLength, null);
                upload.hash.update(buf);
                upload.writtenBytes += buf.byteLength;
            }
            return { ok: true, writtenBytes: upload.writtenBytes };
        },
        async commitWrite({ uploadId }) {
            const upload = activeUploads.get(uploadId);
            if (!upload) throw new Error("分块写入会话不存在或已结束");
            activeUploads.delete(uploadId);
            try {
                await upload.handle.close();
                await moveTempFileAtomically(upload.tmpPath, upload.targetPath);
                const stat = await fs.promises.stat(upload.targetPath);
                const sha256 = upload.hash.digest("hex");
                return await finalizeEntry(upload.storageKey, upload.fileName, upload.mimeType, stat.size, sha256);
            } finally {
                try {
                    if (fs.existsSync(upload.tmpPath)) await fs.promises.unlink(upload.tmpPath);
                } catch {}
            }
        },
        async abortWrite({ uploadId }) {
            const upload = activeUploads.get(uploadId);
            if (!upload) return { ok: true };
            activeUploads.delete(uploadId);
            try {
                await upload.handle.close();
            } catch {}
            try {
                if (fs.existsSync(upload.tmpPath)) await fs.promises.unlink(upload.tmpPath);
            } catch {}
            return { ok: true };
        },
        async readMedia(storageKey) {
            const entry = resolveEntry(storageKey);
            if (!entry) return { exists: false };
            const data = await fs.promises.readFile(entry.filePath);
            return {
                exists: true,
                storageKey: entry.storageKey,
                fileName: entry.fileName,
                filePath: entry.filePath,
                mimeType: entry.mimeType,
                bytes: data.byteLength,
                data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
            };
        },
        statMedia(storageKey) {
            const entry = resolveEntry(storageKey);
            if (!entry) return { exists: false };
            return {
                exists: true,
                storageKey: entry.storageKey,
                fileName: entry.fileName,
                filePath: entry.filePath,
                mimeType: entry.mimeType,
                bytes: entry.bytes,
            };
        },
        listKeys() {
            const keys = [];
            for (const storageKey of Object.keys(index.items)) {
                if (resolveEntry(storageKey)) keys.push(storageKey);
            }
            return keys;
        },
        async findByContentHash({ sha256, prefix, bytes } = {}) {
            const cleanHash = String(sha256 || "").trim().toLowerCase();
            if (!/^[a-f0-9]{64}$/u.test(cleanHash)) {
                return { found: false };
            }
            const cleanPrefix = String(prefix || "").trim();
            if (cleanPrefix) {
                const directKey = `${cleanPrefix}:sha256:${cleanHash}`;
                const directEntry = resolveEntry(directKey);
                if (directEntry) {
                    return {
                        found: true,
                        storageKey: directEntry.storageKey,
                        bytes: directEntry.bytes,
                        mimeType: directEntry.mimeType,
                    };
                }
            }
            let backfilledHash = false;
            const hasByteFilter = Number.isFinite(Number(bytes)) && Number(bytes) > 0;
            const expectedBytes = hasByteFilter ? Number(bytes) : 0;
            for (const storageKey of Object.keys(index.items)) {
                if (cleanPrefix && !storageKey.startsWith(`${cleanPrefix}:`)) continue;
                const entry = resolveEntry(storageKey);
                if (!entry) continue;
                const itemRecord = index.items[storageKey];
                if (itemRecord?.sha256 === cleanHash) {
                    return {
                        found: true,
                        storageKey: entry.storageKey,
                        bytes: entry.bytes,
                        mimeType: entry.mimeType,
                    };
                }
                if (!itemRecord?.sha256 && (!hasByteFilter || entry.bytes === expectedBytes)) {
                    try {
                        const computed = computeFileSha256Sync(entry.filePath);
                        if (itemRecord) {
                            itemRecord.sha256 = computed;
                            backfilledHash = true;
                        }
                        if (computed === cleanHash) {
                            if (backfilledHash) void persistIndex().catch(() => {});
                            return {
                                found: true,
                                storageKey: entry.storageKey,
                                bytes: entry.bytes,
                                mimeType: entry.mimeType,
                            };
                        }
                    } catch {
                        // Ignore unreadable candidate during lazy hash backfill
                    }
                }
            }
            if (backfilledHash) void persistIndex().catch(() => {});
            return { found: false };
        },
        async deleteMedia(storageKeys) {
            const list = Array.isArray(storageKeys) ? storageKeys : [];
            const deletedKeys = [];
            let dirty = false;
            for (const rawKey of list) {
                const cleanKey = String(rawKey || "").trim();
                if (!cleanKey) continue;
                const entry = resolveEntry(cleanKey);
                if (entry) {
                    try {
                        if (fs.existsSync(entry.filePath)) await fs.promises.unlink(entry.filePath);
                    } catch {}
                    deletedKeys.push(cleanKey);
                }
                if (diskStemCache) {
                    diskStemCache.delete(buildMediaFileStem(cleanKey));
                }
                if (Object.prototype.hasOwnProperty.call(index.items, cleanKey)) {
                    delete index.items[cleanKey];
                    dirty = true;
                }
            }
            if (dirty) await persistIndex();
            return { ok: true, deletedKeys };
        },
    };
}

function createNodeReadableWebStream(filePath, streamOpts) {
    let nodeStream = null;
    let closed = false;
    return new ReadableStream({
        start(controller) {
            nodeStream = fs.createReadStream(filePath, {
                ...streamOpts,
                highWaterMark: 256 * 1024,
            });
            nodeStream.on("data", (chunk) => {
                if (closed) return;
                try {
                    controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
                    if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                        nodeStream.pause();
                    }
                } catch {
                    closed = true;
                    nodeStream.destroy();
                }
            });
            nodeStream.on("end", () => {
                if (!closed) {
                    closed = true;
                    try {
                        controller.close();
                    } catch {}
                }
            });
            nodeStream.on("error", (err) => {
                if (!closed) {
                    closed = true;
                    try {
                        controller.error(err);
                    } catch {}
                }
            });
        },
        pull() {
            if (nodeStream && !closed) {
                nodeStream.resume();
            }
        },
        cancel() {
            closed = true;
            if (nodeStream) {
                nodeStream.destroy();
                nodeStream = null;
            }
        },
    });
}

function parseByteRangeHeader(rangeHeader, totalBytes) {
    if (!rangeHeader || typeof rangeHeader !== "string") return null;
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) return { invalid: true };
    const [, rawStart, rawEnd] = match;
    if (!rawStart && !rawEnd) return { invalid: true };
    if (totalBytes <= 0) return { invalid: true };

    let start;
    let end;
    if (!rawStart) {
        const suffixLen = Number(rawEnd);
        if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return { invalid: true };
        start = Math.max(0, totalBytes - suffixLen);
        end = totalBytes - 1;
    } else if (!rawEnd) {
        start = Number(rawStart);
        end = totalBytes - 1;
    } else {
        start = Number(rawStart);
        end = Math.min(Number(rawEnd), totalBytes - 1);
    }

    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= totalBytes) {
        return { invalid: true };
    }
    return { invalid: false, start, end };
}

function serveLocalFileProtocolRequest(request, meta) {
    const baseHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, Content-Type",
        "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type",
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=3600",
    };

    const method = String(request?.method || "GET").toUpperCase();
    if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: baseHeaders });
    }

    if (!meta || !meta.filePath || !Number.isFinite(meta.bytes)) {
        return new Response("Not Found", { status: 404, headers: baseHeaders });
    }

    const rangeHeader = typeof request?.headers?.get === "function"
        ? request.headers.get("range") || request.headers.get("Range")
        : "";
    const parsedRange = parseByteRangeHeader(rangeHeader, meta.bytes);
    if (parsedRange?.invalid) {
        return new Response(null, {
            status: 416,
            headers: {
                ...baseHeaders,
                "Content-Range": `bytes */${meta.bytes}`,
            },
        });
    }

    if (parsedRange) {
        const { start, end } = parsedRange;
        const length = end - start + 1;
        const headers = {
            ...baseHeaders,
            "Content-Type": meta.mimeType,
            "Content-Length": String(length),
            "Content-Range": `bytes ${start}-${end}/${meta.bytes}`,
        };
        if (method === "HEAD") {
            return new Response(null, { status: 206, headers });
        }
        return new Response(createNodeReadableWebStream(meta.filePath, { start, end }), {
            status: 206,
            headers,
        });
    }

    const headers = {
        ...baseHeaders,
        "Content-Type": meta.mimeType,
        "Content-Length": String(meta.bytes),
    };
    if (method === "HEAD") {
        return new Response(null, { status: 200, headers });
    }
    return new Response(createNodeReadableWebStream(meta.filePath, {}), {
        status: 200,
        headers,
    });
}

function handleMediaProtocolRequest(request, mediaRepo, rawStorageKey) {
    const storageKey = String(rawStorageKey || "").trim();
    const meta = mediaRepo.statMedia(storageKey);
    if (!meta || !meta.exists) {
        return serveLocalFileProtocolRequest(request, null);
    }
    return serveLocalFileProtocolRequest(request, meta);
}

module.exports = {
    guessMimeTypeFromExt,
    extensionFromMimeType,
    createMediaRepository,
    handleMediaProtocolRequest,
    serveLocalFileProtocolRequest,
    computeFileSha256,
};
