const { execFile, execFileSync, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const STRATEGY_VERSION = "v1";
const MAX_CACHE_FILES = 30;
const MAX_CACHE_BYTES = 800 * 1024 * 1024;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SAFE_CACHE_NAME_RE = /^[a-zA-Z0-9._-]+\.mp4$/;
const PASSTHROUGH_MAX_BYTES = 15 * 1024 * 1024;
const PASSTHROUGH_MAX_BITRATE_KBPS = 6000;
const PROBE_TIMEOUT_MS = 10_000;
const TRANSCODE_TIMEOUT_MS = 5 * 60_000;

let cachedResolvedFfmpegPath = undefined;

function resolveFfmpegBinaryPath() {
    if (cachedResolvedFfmpegPath !== undefined) return cachedResolvedFfmpegPath;

    const envPath = String(process.env.QIGUANG_FFMPEG_PATH || "").trim();
    if (envPath && fs.existsSync(envPath)) {
        cachedResolvedFfmpegPath = envPath;
        return cachedResolvedFfmpegPath;
    }

    try {
        const installer = require("@ffmpeg-installer/ffmpeg");
        const rawInstallerPath = String(installer?.path || "").trim();
        if (rawInstallerPath) {
            const unpacked = rawInstallerPath.replace(/app\.asar([/\\])/i, "app.asar.unpacked$1");
            if (fs.existsSync(unpacked)) {
                cachedResolvedFfmpegPath = unpacked;
                return cachedResolvedFfmpegPath;
            }
            if (fs.existsSync(rawInstallerPath)) {
                cachedResolvedFfmpegPath = rawInstallerPath;
                return cachedResolvedFfmpegPath;
            }
        }
    } catch {
        // Optional dependency may not be available in partial environments
    }

    try {
        execFileSync("ffmpeg", ["-version"], { timeout: 3000, stdio: "ignore", windowsHide: true });
        cachedResolvedFfmpegPath = "ffmpeg";
        return cachedResolvedFfmpegPath;
    } catch {
        cachedResolvedFfmpegPath = null;
        return null;
    }
}

function parseFfmpegProbeStderr(stderrText) {
    const text = String(stderrText || "");
    let durationSec;
    let bitrateKbps;
    let videoCodec;
    let pixelFormat;
    let width;
    let height;
    let fps;
    let hasAudio = false;
    let audioCodec;
    let isHdrOr10Bit = false;

    const durMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i.exec(text);
    if (durMatch) {
        durationSec = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
    }
    const brMatch = /bitrate:\s*(\d+)\s*kb\/s/i.exec(text);
    if (brMatch) {
        bitrateKbps = Number(brMatch[1]);
    }

    const lines = text.split(/\r?\n/);
    for (const line of lines) {
        if (!videoCodec && /Stream\s+#\d+:\d+.*:\s*Video:/i.test(line)) {
            const codecMatch = /Video:\s*([a-z0-9_.-]+)/i.exec(line);
            if (codecMatch) videoCodec = codecMatch[1].toLowerCase();

            const afterVideo = line.split(/Video:/i)[1] || line;
            const dimMatch = /(?:^|[,\s])(\d{2,5})x(\d{2,5})(?:[,\s\[]|$)/.exec(afterVideo);
            if (dimMatch) {
                width = Number(dimMatch[1]);
                height = Number(dimMatch[2]);
            }

            const pixMatch = /,\s*([a-z0-9_]+le|[a-z0-9_]+be|yuv[a-z0-9_]+|rgb[a-z0-9_]+|bgr[a-z0-9_]+|gbr[a-z0-9_]+|nv12|nv21|p010[a-z0-9_]*)(?:\s*\(|,|$)/i.exec(afterVideo);
            if (pixMatch) {
                pixelFormat = pixMatch[1].toLowerCase();
            }

            const fpsMatch = /(\d+(?:\.\d+)?)\s*(?:fps|tbr)/i.exec(afterVideo);
            if (fpsMatch) {
                fps = Number(fpsMatch[1]);
            }

            if (/(?:10le|10be|12le|12be|p010|bt2020|smpte2084|arib-std-b67)/i.test(afterVideo)) {
                isHdrOr10Bit = true;
            }
        } else if (!hasAudio && /Stream\s+#\d+:\d+.*:\s*Audio:/i.test(line)) {
            hasAudio = true;
            const audioMatch = /Audio:\s*([a-z0-9_.-]+)/i.exec(line);
            if (audioMatch) audioCodec = audioMatch[1].toLowerCase();
        }
    }

    return {
        durationSec,
        bitrateKbps,
        videoCodec,
        pixelFormat,
        width,
        height,
        fps,
        hasAudio,
        audioCodec,
        isHdrOr10Bit,
    };
}

function probeVideoWithFfmpeg(ffmpegPath, inputPath) {
    return new Promise((resolve) => {
        execFile(
            ffmpegPath,
            ["-hide_banner", "-i", inputPath],
            { timeout: PROBE_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
            (_error, stdout, stderr) => {
                resolve(parseFfmpegProbeStderr(`${stdout || ""}\n${stderr || ""}`));
            },
        );
    });
}

function isStandardMp4Extension(ext, mimeType) {
    const cleanExt = String(ext || "").trim().toLowerCase();
    const cleanMime = String(mimeType || "").split(";")[0].trim().toLowerCase();
    return cleanExt === ".mp4" || (!cleanExt && cleanMime === "video/mp4");
}

function isStandardCompatibleVideo(probe, ext, mimeType) {
    return (
        isStandardMp4Extension(ext, mimeType)
        && probe?.videoCodec === "h264"
        && !probe?.isHdrOr10Bit
        && (!probe?.fps || probe.fps <= 31)
    );
}

function decideAdaptiveVideoTranscodePlan({ probe, bytes, ext, mimeType }) {
    const longestEdge = probe?.width && probe?.height ? Math.max(probe.width, probe.height) : 0;
    const isCompliantFormat = isStandardCompatibleVideo(probe, ext, mimeType);
    const fitsFastSize = Number(bytes) > 0 && Number(bytes) <= PASSTHROUGH_MAX_BYTES;
    const fitsBitrate = !probe?.bitrateKbps || probe.bitrateKbps <= PASSTHROUGH_MAX_BITRATE_KBPS;

    if (isCompliantFormat && longestEdge > 0 && longestEdge <= 1920 && fitsFastSize && fitsBitrate) {
        return { shouldTranscode: false, reason: "already-compact-compatible" };
    }

    const longHighBitrate = Number(probe?.durationSec) > 25 && Number(bytes) > 30 * 1024 * 1024;
    const maxEdge = longHighBitrate ? 1280 : 1920;
    const targetFps = probe?.fps && probe.fps > 31 ? 30 : null;
    const crf = Number(probe?.durationSec) > 20 ? 22 : 21;
    const alreadyCompliantAtTargetEdge = isCompliantFormat && longestEdge > 0 && longestEdge <= maxEdge;

    return {
        shouldTranscode: true,
        maxEdge,
        targetFps,
        crf,
        hasAudio: probe?.hasAudio !== false,
        alreadyCompliantAtTargetEdge,
    };
}

function buildTranscodeFfmpegArgs(inputPath, outputPath, plan) {
    const scaleFilter =
        `scale='if(gte(iw,ih),min(iw,${plan.maxEdge}),-2)':'if(gte(iw,ih),-2,min(ih,${plan.maxEdge}))':flags=lanczos,`
        + "scale=trunc(iw/2)*2:trunc(ih/2)*2";
    const vf = plan.targetFps ? `${scaleFilter},fps=${plan.targetFps}` : scaleFilter;

    const args = [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        String(plan.crf),
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
    ];
    if (plan.hasAudio) {
        args.push("-c:a", "aac", "-b:a", "128k", "-ac", "2");
    } else {
        args.push("-an");
    }
    args.push(outputPath);
    return args;
}

function replaceWithMp4FileName(fileName) {
    const base = path.basename(String(fileName || "reference.mp4").trim() || "reference.mp4");
    const ext = path.extname(base);
    if (!ext) return `${base}.mp4`;
    return `${base.slice(0, base.length - ext.length)}.mp4`;
}

function resolveOutboundCacheFilePath(cacheDir, cacheFileName) {
    const clean = String(cacheFileName || "").trim();
    if (!SAFE_CACHE_NAME_RE.test(clean)) return null;
    const resolved = path.resolve(cacheDir, clean);
    const root = path.resolve(cacheDir);
    if (!resolved.startsWith(root + path.sep)) return null;
    return resolved;
}

async function pruneOutboundCache(cacheDir) {
    try {
        const entries = await fs.promises.readdir(cacheDir, { withFileTypes: true });
        const now = Date.now();
        const files = [];
        for (const entry of entries) {
            if (!entry.isFile()) continue;
            const fullPath = path.join(cacheDir, entry.name);
            if (entry.name.endsWith(".tmp")) {
                const st = await fs.promises.stat(fullPath).catch(() => null);
                if (st && now - st.mtimeMs > 10 * 60_000) {
                    await fs.promises.unlink(fullPath).catch(() => {});
                }
                continue;
            }
            if (!SAFE_CACHE_NAME_RE.test(entry.name)) continue;
            const st = await fs.promises.stat(fullPath).catch(() => null);
            if (!st) continue;
            if (now - st.mtimeMs > CACHE_TTL_MS) {
                await fs.promises.unlink(fullPath).catch(() => {});
                continue;
            }
            files.push({ fullPath, size: st.size, mtimeMs: st.mtimeMs });
        }
        files.sort((a, b) => b.mtimeMs - a.mtimeMs);
        let totalBytes = 0;
        for (let i = 0; i < files.length; i += 1) {
            const item = files[i];
            if (i >= MAX_CACHE_FILES || totalBytes + item.size > MAX_CACHE_BYTES) {
                await fs.promises.unlink(item.fullPath).catch(() => {});
            } else {
                totalBytes += item.size;
            }
        }
    } catch {
        // Best-effort cache cleanup
    }
}

function createVideoTranscoder({ cacheDir, getMediaRepo }) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const inFlight = new Map();
    const requestToKey = new Map();

    const removeWaiter = (requestId) => {
        if (!requestId) return;
        const key = requestToKey.get(requestId);
        if (!key) return;
        requestToKey.delete(requestId);
        const task = inFlight.get(key);
        if (!task) return;
        task.waiters.delete(requestId);
        if (task.waiters.size === 0 && !task.settled) {
            task.aborted = true;
            if (task.child && !task.child.killed) {
                try {
                    task.child.kill();
                } catch {
                    // Ignore process kill error
                }
            }
        }
    };

    const runTranscodeToCache = (ffmpegPath, inputPath, sourceMeta, cacheFileName, taskState) =>
        new Promise((resolve) => {
            (async () => {
                const probe = await probeVideoWithFfmpeg(ffmpegPath, inputPath);
                if (taskState.aborted) {
                    resolve({ ok: false, canceled: true });
                    return;
                }
                const plan = decideAdaptiveVideoTranscodePlan({
                    probe,
                    bytes: sourceMeta.bytes,
                    ext: sourceMeta.ext,
                    mimeType: sourceMeta.mimeType,
                });
                if (!plan.shouldTranscode) {
                    resolve({ ok: true, slimmed: false, reason: plan.reason });
                    return;
                }

                const outputPath = path.join(cacheDir, cacheFileName);
                const tmpOutputPath = path.join(cacheDir, `.${cacheFileName}.${crypto.randomUUID()}.tmp.mp4`);
                const args = buildTranscodeFfmpegArgs(inputPath, tmpOutputPath, plan);

                const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
                taskState.child = child;
                let stderr = "";
                child.stderr?.on("data", (chunk) => {
                    if (stderr.length < 4096) stderr += chunk.toString("utf8");
                });
                const timeout = setTimeout(() => {
                    if (!taskState.settled && !child.killed) {
                        taskState.timedOut = true;
                        try {
                            child.kill();
                        } catch {}
                    }
                }, TRANSCODE_TIMEOUT_MS);

                child.on("error", async () => {
                    clearTimeout(timeout);
                    await fs.promises.unlink(tmpOutputPath).catch(() => {});
                    resolve({ ok: true, slimmed: false, reason: "ffmpeg-spawn-error" });
                });

                child.on("close", async (code) => {
                    clearTimeout(timeout);
                    taskState.child = null;
                    if (taskState.aborted) {
                        await fs.promises.unlink(tmpOutputPath).catch(() => {});
                        resolve({ ok: false, canceled: true });
                        return;
                    }
                    if (code !== 0 || taskState.timedOut) {
                        await fs.promises.unlink(tmpOutputPath).catch(() => {});
                        resolve({ ok: true, slimmed: false, reason: "transcode-failed" });
                        return;
                    }
                    const outStat = await fs.promises.stat(tmpOutputPath).catch(() => null);
                    if (!outStat || !outStat.size) {
                        await fs.promises.unlink(tmpOutputPath).catch(() => {});
                        resolve({ ok: true, slimmed: false, reason: "empty-output" });
                        return;
                    }
                    if (plan.alreadyCompliantAtTargetEdge && outStat.size >= sourceMeta.bytes * 0.95) {
                        await fs.promises.unlink(tmpOutputPath).catch(() => {});
                        resolve({ ok: true, slimmed: false, reason: "not-smaller" });
                        return;
                    }
                    try {
                        await fs.promises.rename(tmpOutputPath, outputPath);
                    } catch {
                        await fs.promises.copyFile(tmpOutputPath, outputPath).catch(() => {});
                        await fs.promises.unlink(tmpOutputPath).catch(() => {});
                    }
                    void pruneOutboundCache(cacheDir);
                    resolve({
                        ok: true,
                        slimmed: true,
                        cacheFileName,
                        cacheUrl: `qiguang://outbound-cache/${encodeURIComponent(cacheFileName)}`,
                        fileName: replaceWithMp4FileName(sourceMeta.fileName),
                        mimeType: "video/mp4",
                        bytes: outStat.size,
                    });
                });
            })().catch(() => {
                resolve({ ok: true, slimmed: false, reason: "unexpected-error" });
            });
        });

    async function prepareOutboundVideo(payload = {}) {
        const ffmpegPath = resolveFfmpegBinaryPath();
        if (!ffmpegPath) {
            return { ok: true, slimmed: false, reason: "ffmpeg-unavailable" };
        }

        const requestId = String(payload.requestId || "").trim();
        const storageKey = String(payload.storageKey || "").trim();
        const rawBytes = payload.bytes;
        const mimeType = String(payload.mimeType || "video/mp4");
        const rawName = String(payload.fileName || "reference.mp4");

        let sourcePath = "";
        let tempInputPath = "";
        let sourceSize = 0;
        let sourceIdentity = "";
        let sourceMtime = 0;
        let ext = path.extname(rawName).toLowerCase();

        if (storageKey && typeof getMediaRepo === "function") {
            const meta = getMediaRepo()?.statMedia?.(storageKey);
            if (!meta || !meta.exists || !meta.filePath) {
                return { ok: true, slimmed: false, reason: "source-missing" };
            }
            sourcePath = meta.filePath;
            sourceSize = meta.bytes;
            const st = await fs.promises.stat(sourcePath).catch(() => null);
            sourceMtime = st ? Math.round(st.mtimeMs) : 0;
            sourceIdentity = `key:${storageKey}`;
            if (!ext) ext = path.extname(meta.fileName || "").toLowerCase();
        } else if (rawBytes && (Buffer.isBuffer(rawBytes) || ArrayBuffer.isView(rawBytes))) {
            const buf = Buffer.isBuffer(rawBytes)
                ? rawBytes
                : Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
            if (!buf.byteLength) return { ok: true, slimmed: false, reason: "empty-input" };
            const sha = crypto.createHash("sha256").update(buf).digest("hex");
            sourceIdentity = `sha:${sha}`;
            sourceSize = buf.byteLength;
            tempInputPath = path.join(cacheDir, `.in_${sha.slice(0, 16)}_${crypto.randomUUID()}${ext || ".mp4"}`);
            await fs.promises.writeFile(tempInputPath, buf);
            sourcePath = tempInputPath;
        } else {
            return { ok: true, slimmed: false, reason: "no-input" };
        }

        const keyHash = crypto
            .createHash("sha256")
            .update(`${STRATEGY_VERSION}|${sourceIdentity}|${sourceSize}|${sourceMtime}`)
            .digest("hex")
            .slice(0, 24);
        const cacheFileName = `${STRATEGY_VERSION}_${keyHash}.mp4`;
        const cacheFilePath = path.join(cacheDir, cacheFileName);

        try {
            const cachedStat = await fs.promises.stat(cacheFilePath).catch(() => null);
            if (cachedStat && cachedStat.isFile() && cachedStat.size > 0) {
                const nowSec = new Date();
                await fs.promises.utimes(cacheFilePath, nowSec, nowSec).catch(() => {});
                return {
                    ok: true,
                    slimmed: true,
                    cacheFileName,
                    cacheUrl: `qiguang://outbound-cache/${encodeURIComponent(cacheFileName)}`,
                    fileName: replaceWithMp4FileName(rawName),
                    mimeType: "video/mp4",
                    bytes: cachedStat.size,
                };
            }

            let entry = inFlight.get(cacheFileName);
            if (!entry) {
                const taskState = {
                    waiters: new Set(),
                    child: null,
                    aborted: false,
                    timedOut: false,
                    settled: false,
                    promise: Promise.resolve({ ok: true, slimmed: false }),
                };
                taskState.promise = runTranscodeToCache(
                    ffmpegPath,
                    sourcePath,
                    { bytes: sourceSize, ext, mimeType, fileName: rawName },
                    cacheFileName,
                    taskState,
                ).finally(() => {
                    taskState.settled = true;
                    for (const waiterId of taskState.waiters) {
                        if (requestToKey.get(waiterId) === cacheFileName) {
                            requestToKey.delete(waiterId);
                        }
                    }
                    if (inFlight.get(cacheFileName) === taskState) {
                        inFlight.delete(cacheFileName);
                    }
                });
                inFlight.set(cacheFileName, taskState);
                entry = taskState;
            }

            if (requestId) {
                entry.waiters.add(requestId);
                requestToKey.set(requestId, cacheFileName);
            }
            return await entry.promise;
        } finally {
            if (requestId) removeWaiter(requestId);
            if (tempInputPath) {
                await fs.promises.unlink(tempInputPath).catch(() => {});
            }
        }
    }

    function cancelOutboundVideo(requestId) {
        removeWaiter(String(requestId || "").trim());
        return { ok: true };
    }

    return {
        prepareOutboundVideo,
        cancelOutboundVideo,
        resolveOutboundCacheFilePath: (name) => resolveOutboundCacheFilePath(cacheDir, name),
    };
}

module.exports = {
    resolveFfmpegBinaryPath,
    parseFfmpegProbeStderr,
    probeVideoWithFfmpeg,
    decideAdaptiveVideoTranscodePlan,
    buildTranscodeFfmpegArgs,
    createVideoTranscoder,
    resolveOutboundCacheFilePath,
};
