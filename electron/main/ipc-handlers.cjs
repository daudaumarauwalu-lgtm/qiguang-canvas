const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { clipboard, dialog, ipcMain, nativeImage, net, shell } = require("electron");
const { testChannelConnection } = require("../local-proxy.cjs");
const {
    checkGithubReleaseUpdate,
    computeFileSha256,
    ensureDir,
    extensionFromMimeType,
    extractClipboardMediaFiles,
    guessMimeTypeFromExt,
    installAgentSkillFiles,
    listAssistantStates,
    parseWindowsDropFilesBuffer,
    parseWindowsFileNameWBuffer,
    readAssistantState,
    readJsonSafe,
    readSavedProjectsFromDir,
    readStateJson,
    saveCustomDataDirPointer,
    writeAssistantState,
    writeJsonSafe,
    writeJsonSafeAsync,
    writeStateJson,
} = require("../config-storage.cjs");

const AGENT_ALLOWED_READ_EXTS = new Set([
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".avif",
    ".mp4", ".mov", ".webm", ".mkv", ".m4v",
    ".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac",
    ".txt", ".md", ".markdown", ".json", ".csv",
]);
const AGENT_BLOCKED_EXPORT_EXTS = new Set([
    ".exe", ".bat", ".cmd", ".ps1", ".vbs", ".js", ".mjs", ".cjs", ".scr", ".dll", ".msi", ".com", ".lnk", ".pif", ".hta",
]);

function registerIpcHandlers(ctx) {
    const {
        appVersion,
        appDataDir,
        dataDir,
        configDir,
        projectsDir,
        stateDir,
        assistantDir,
        agentExportsDir,
        channelsFile,
        updateFile,
        userPreferencesFile,
        skillDirPath,
        getMainWindow,
        getMediaRepo,
        getVideoTranscoder,
        getAgentMcpManager,
        getRuntimeSnapshot,
        readChannelsConfigSync,
        readUpdateConfigSync,
        markRendererBridgeReady,
        setRendererCloseHandlerReady,
        pendingAgentRequests,
        pendingCloseRequests,
    } = ctx;

    ipcMain.on("qiguang:get-runtime-sync", (event) => {
        event.returnValue = getRuntimeSnapshot();
    });

    ipcMain.handle("qiguang:read-channels-config", () => readChannelsConfigSync());

    ipcMain.handle("qiguang:write-channels-config", (_event, manifest) => {
        if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.channels)) {
            throw new Error("无效的配置单数据");
        }
        writeJsonSafe(channelsFile, manifest);
        return { ok: true, configFilePath: channelsFile };
    });

    ipcMain.handle("qiguang:import-config-dialog", async () => {
        const result = await dialog.showOpenDialog(getMainWindow(), {
            title: "选择模型与渠道配置单（JSON）",
            properties: ["openFile"],
            filters: [{ name: "配置单文件 (*.json)", extensions: ["json", "jsonc", "txt"] }],
        });
        if (result.canceled || !result.filePaths.length) {
            return { canceled: true };
        }
        const filePath = result.filePaths[0];
        const content = fs.readFileSync(filePath, "utf8");
        return { canceled: false, filePath, fileName: path.basename(filePath), content };
    });

    ipcMain.handle("qiguang:export-config-dialog", async (_event, payload) => {
        const result = await dialog.showSaveDialog(getMainWindow(), {
            title: "导出脱敏配置单（已自动清空 API Key）",
            defaultPath: payload?.defaultFileName || "栖光画境-渠道配置单（不含密钥）.json",
            filters: [{ name: "JSON 配置单 (*.json)", extensions: ["json"] }],
        });
        if (result.canceled || !result.filePath) {
            return { canceled: true };
        }
        fs.writeFileSync(result.filePath, String(payload?.jsonContent || "{}"), "utf8");
        return { canceled: false, filePath: result.filePath };
    });

    ipcMain.handle("qiguang:test-channel", (_event, channel) =>
        testChannelConnection(channel, { fetchImpl: (url, init) => net.fetch(url, init) }),
    );

    ipcMain.handle("qiguang:save-project-json", async (_event, project) => {
        if (!project || typeof project.id !== "string" || !project.id.trim()) return { ok: false };
        const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, "_");
        const target = path.join(projectsDir, `${safeId}.json`);
        await writeJsonSafeAsync(target, project);
        return { ok: true, filePath: target };
    });

    ipcMain.handle("qiguang:list-backup-projects", () => {
        return readSavedProjectsFromDir(projectsDir);
    });

    ipcMain.handle("qiguang:delete-project-json", (_event, projectId) => {
        if (typeof projectId !== "string" || !projectId.trim()) return { ok: false };
        const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, "_");
        const target = path.join(projectsDir, `${safeId}.json`);
        if (fs.existsSync(target)) fs.unlinkSync(target);
        return { ok: true };
    });

    ipcMain.handle("qiguang:media-write", (_event, payload) => getMediaRepo().putMedia(payload || {}));
    ipcMain.handle("qiguang:media-write-begin", (_event, payload) => getMediaRepo().beginWrite(payload || {}));
    ipcMain.handle("qiguang:media-write-chunk", (_event, payload) => getMediaRepo().appendChunk(payload || {}));
    ipcMain.handle("qiguang:media-write-commit", (_event, payload) => getMediaRepo().commitWrite(payload || {}));
    ipcMain.handle("qiguang:media-write-abort", (_event, payload) => getMediaRepo().abortWrite(payload || {}));
    ipcMain.handle("qiguang:media-read", (_event, storageKey) => getMediaRepo().readMedia(storageKey));
    ipcMain.handle("qiguang:media-has", (_event, storageKey) => getMediaRepo().statMedia(storageKey));
    ipcMain.handle("qiguang:media-find-by-hash", (_event, payload) => getMediaRepo().findByContentHash(payload || {}));
    ipcMain.handle("qiguang:media-list-keys", () => getMediaRepo().listKeys());
    ipcMain.handle("qiguang:media-delete", (_event, storageKeys) => getMediaRepo().deleteMedia(storageKeys));

    ipcMain.handle("qiguang:prepare-outbound-video", (_event, payload) => {
        const transcoder = typeof getVideoTranscoder === "function" ? getVideoTranscoder() : null;
        if (!transcoder) return { ok: true, slimmed: false, reason: "transcoder-unavailable" };
        return transcoder.prepareOutboundVideo(payload || {});
    });
    ipcMain.handle("qiguang:cancel-outbound-video", (_event, requestId) => {
        const transcoder = typeof getVideoTranscoder === "function" ? getVideoTranscoder() : null;
        if (!transcoder) return { ok: true };
        return transcoder.cancelOutboundVideo(requestId);
    });
    ipcMain.handle("qiguang:read-outbound-cache-file", async (_event, cacheFileName) => {
        const transcoder = typeof getVideoTranscoder === "function" ? getVideoTranscoder() : null;
        const targetPath = transcoder?.resolveOutboundCacheFilePath?.(cacheFileName);
        if (!targetPath || !fs.existsSync(targetPath)) return { exists: false };
        const data = await fs.promises.readFile(targetPath);
        return {
            exists: true,
            bytes: data.byteLength,
            mimeType: "video/mp4",
            data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        };
    });

    let lastCopiedClipboardOrigin = null;
    ipcMain.handle("qiguang:clipboard-write-text", (_event, text) => {
        lastCopiedClipboardOrigin = null;
        clipboard.writeText(String(text ?? ""));
        return { ok: true };
    });
    ipcMain.handle("qiguang:clipboard-write-image", (_event, payload) => {
        const raw = payload?.bytes;
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || []);
        if (!buf.length) return { ok: false };
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) return { ok: false };
        clipboard.writeImage(img);
        const originKey = typeof payload?.storageKey === "string" ? payload.storageKey.trim() : "";
        if (originKey) {
            try {
                const writtenImg = clipboard.readImage();
                const pngBuf = writtenImg && !writtenImg.isEmpty() ? writtenImg.toPNG() : buf;
                lastCopiedClipboardOrigin = {
                    storageKey: originKey,
                    pngSha256: crypto.createHash("sha256").update(pngBuf).digest("hex"),
                };
            } catch {
                lastCopiedClipboardOrigin = null;
            }
        } else {
            lastCopiedClipboardOrigin = null;
        }
        return { ok: true };
    });
    ipcMain.handle("qiguang:clipboard-match-image-origin", () => {
        if (!lastCopiedClipboardOrigin?.storageKey || !lastCopiedClipboardOrigin?.pngSha256) {
            return { matched: false };
        }
        try {
            const dropFiles = parseWindowsDropFilesBuffer(clipboard.readBuffer("CF_HDROP"));
            const dropName = parseWindowsFileNameWBuffer(clipboard.readBuffer("FileNameW"));
            if ((dropFiles && dropFiles.length) || dropName) {
                return { matched: false };
            }
        } catch {
            // Ignore clipboard format check errors
        }
        const meta = getMediaRepo().statMedia(lastCopiedClipboardOrigin.storageKey);
        if (!meta || !meta.exists) {
            lastCopiedClipboardOrigin = null;
            return { matched: false };
        }
        try {
            const curImg = clipboard.readImage();
            if (!curImg || curImg.isEmpty()) return { matched: false };
            const curHash = crypto.createHash("sha256").update(curImg.toPNG()).digest("hex");
            if (curHash !== lastCopiedClipboardOrigin.pngSha256) {
                lastCopiedClipboardOrigin = null;
                return { matched: false };
            }
            return {
                matched: true,
                storageKey: meta.storageKey,
                mimeType: meta.mimeType,
                bytes: meta.bytes,
            };
        } catch {
            return { matched: false };
        }
    });
    ipcMain.handle("qiguang:clipboard-read-files", async () => {
        return extractClipboardMediaFiles({
            readBuffer: (fmt) => {
                try {
                    return clipboard.readBuffer(fmt);
                } catch {
                    return Buffer.alloc(0);
                }
            },
            readText: (fmt) => {
                try {
                    return clipboard.read(fmt);
                } catch {
                    return "";
                }
            },
            readImage: () => {
                try {
                    return clipboard.readImage();
                } catch {
                    return null;
                }
            },
        });
    });

    ipcMain.handle("qiguang:state-read", (_event, name) => readStateJson(stateDir, name));
    ipcMain.handle("qiguang:state-write", (_event, payload) => writeStateJson(stateDir, payload?.name, payload?.data));

    ipcMain.handle("qiguang:assistant-read", (_event, key) => readAssistantState(assistantDir, key));
    ipcMain.handle("qiguang:assistant-write", (_event, payload) => writeAssistantState(assistantDir, payload?.key, payload?.value));
    ipcMain.handle("qiguang:assistant-list", () => listAssistantStates(assistantDir));

    ipcMain.handle("qiguang:preferences-read", () => {
        const savedPrefs = readJsonSafe(userPreferencesFile, null);
        return savedPrefs && typeof savedPrefs === "object" && savedPrefs.items && typeof savedPrefs.items === "object"
            ? savedPrefs.items
            : {};
    });
    ipcMain.handle("qiguang:preferences-write", async (_event, items) => {
        await writeJsonSafeAsync(userPreferencesFile, {
            schemaVersion: 1,
            updatedAt: new Date().toISOString(),
            items: items && typeof items === "object" ? items : {},
        });
        return { ok: true, filePath: userPreferencesFile };
    });

    ipcMain.handle("qiguang:check-update", async (_event, overrideSettings) => {
        const updateConfig = typeof readUpdateConfigSync === "function" ? readUpdateConfigSync() : readJsonSafe(updateFile, {});
        const channelsConfig = readChannelsConfigSync();
        const mergedChannels = overrideSettings
            ? { ...channelsConfig, updateSettings: { ...(channelsConfig?.updateSettings || {}), ...overrideSettings } }
            : channelsConfig;
        return checkGithubReleaseUpdate({
            currentVersion: appVersion,
            updateConfig,
            channelsConfig: mergedChannels,
        });
    });

    ipcMain.handle("qiguang:open-data-dir", async () => {
        ensureDir(dataDir);
        const err = await shell.openPath(dataDir);
        return { ok: !err, error: err || "" };
    });

    ipcMain.handle("qiguang:open-config-dir", async () => {
        ensureDir(configDir);
        shell.showItemInFolder(channelsFile);
        return { ok: true };
    });

    ipcMain.handle("qiguang:choose-data-dir", async () => {
        const result = await dialog.showOpenDialog(getMainWindow(), {
            title: "选择新的本地数据保存文件夹（更改后需重启软件生效）",
            defaultPath: dataDir,
            properties: ["openDirectory", "createDirectory"],
        });
        if (result.canceled || !result.filePaths.length) return { canceled: true };
        const nextDir = result.filePaths[0];
        saveCustomDataDirPointer(appDataDir, nextDir, dataDir);
        return { canceled: false, dataDir: nextDir, restartRequired: true };
    });

    ipcMain.on("qiguang:close-handler-ready", (_event, ready) => {
        setRendererCloseHandlerReady(Boolean(ready));
    });

    ipcMain.on("qiguang:window-close-ready", (_event, payload) => {
        const requestId = payload?.requestId;
        if (!requestId) return;
        const resolve = pendingCloseRequests.get(requestId);
        if (!resolve) return;
        pendingCloseRequests.delete(requestId);
        resolve(payload);
    });

    ipcMain.handle("qiguang:open-external-url", async (_event, rawUrl) => {
        const value = String(rawUrl || "").trim();
        if (!/^https?:\/\//i.test(value)) return { ok: false };
        await shell.openExternal(value);
        return { ok: true };
    });

    ipcMain.on("qiguang:agent-bridge-ready", () => {
        markRendererBridgeReady();
    });

    ipcMain.on("qiguang:agent-tool-response", (_event, payload) => {
        if (!payload || !payload.requestId) return;
        const pending = pendingAgentRequests.get(payload.requestId);
        if (!pending) return;
        pendingAgentRequests.delete(payload.requestId);
        if (payload.error) {
            pending.reject(new Error(String(payload.error)));
        } else {
            pending.resolve(payload.result);
        }
    });

    ipcMain.handle("qiguang:get-agent-mcp-status", () => {
        const mgr = getAgentMcpManager();
        return mgr ? mgr.getStatus() : null;
    });

    ipcMain.handle("qiguang:update-agent-mcp-settings", async (_event, patch) => {
        const mgr = getAgentMcpManager();
        if (!mgr) return null;
        return await mgr.updateSettings(patch);
    });

    ipcMain.handle("qiguang:install-agent-skill", async (_event, targetRootDirs) => {
        const installedPaths = installAgentSkillFiles({
            sourceSkillDir: skillDirPath,
            homeDir: os.homedir(),
            targetRootDirs: Array.isArray(targetRootDirs) ? targetRootDirs : undefined,
        });
        return { ok: true, installedPaths };
    });

    ipcMain.handle("qiguang:open-agent-skill-dir", async () => {
        if (!fs.existsSync(skillDirPath)) return { ok: false, error: "未找到技能目录" };
        const err = await shell.openPath(skillDirPath);
        return { ok: !err, error: err || "" };
    });

    ipcMain.handle("qiguang:agent-read-local-file", async (_event, rawPath) => {
        const filePath = path.resolve(String(rawPath || "").trim());
        if (!filePath || !fs.existsSync(filePath)) {
            throw new Error(`找不到本地文件：${rawPath}`);
        }
        const ext = path.extname(filePath).toLowerCase();
        if (!AGENT_ALLOWED_READ_EXTS.has(ext)) {
            throw new Error(`出于安全限制，不允许读取此类型本地文件（${ext || "无扩展名"}），仅允许常见图片、视频、音频和文本文件`);
        }
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
            throw new Error(`目标路径不是有效文件：${rawPath}`);
        }
        if (stat.size > 200 * 1024 * 1024) {
            throw new Error("单个文件超过 200MB 上限");
        }
        const buf = await fs.promises.readFile(filePath);
        return {
            ok: true,
            filePath,
            fileName: path.basename(filePath),
            mimeType: guessMimeTypeFromExt(filePath),
            bytes: buf.length,
            bufferBase64: buf.toString("base64"),
        };
    });

    ipcMain.handle("qiguang:agent-import-local-media", async (_event, payload) => {
        const rawPath = typeof payload === "string" ? payload : payload?.filePath;
        const filePath = path.resolve(String(rawPath || "").trim());
        if (!filePath || !fs.existsSync(filePath)) {
            throw new Error(`找不到本地文件：${rawPath}`);
        }
        const mimeType = guessMimeTypeFromExt(filePath);
        if (!/^(image|video|audio)\//i.test(mimeType)) {
            throw new Error(`仅支持导入图片、视频或音频文件：${path.basename(filePath)}`);
        }
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
            throw new Error(`目标路径不是有效文件：${rawPath}`);
        }
        if (stat.size <= 0 || stat.size > 200 * 1024 * 1024) {
            throw new Error("媒体文件为空或超过 200MB 上限");
        }
        const kind = mimeType.startsWith("video/") ? "video" : mimeType.startsWith("audio/") ? "audio" : "image";
        const repo = getMediaRepo();
        const sha256 = await computeFileSha256(filePath);
        const existing = await repo.findByContentHash({ sha256, prefix: kind, bytes: stat.size });
        const stored = existing?.found
            ? { storageKey: existing.storageKey, mimeType: existing.mimeType || mimeType, bytes: existing.bytes }
            : await repo.importFromDiskFile({ storageKey: `${kind}:sha256:${sha256}`, sourcePath: filePath, mimeType });
        return {
            ok: true,
            kind,
            storageKey: stored.storageKey,
            fileName: path.basename(filePath),
            mimeType: stored.mimeType,
            bytes: stored.bytes,
        };
    });

    ipcMain.handle("qiguang:agent-export-media-file", async (_event, payload) => {
        const storageKey = typeof payload?.storageKey === "string" ? payload.storageKey.trim() : "";
        const mediaMeta = storageKey ? getMediaRepo().statMedia(storageKey) : null;
        const bytesBase64 = String(payload?.bytesBase64 || "");
        if (!bytesBase64 && (!mediaMeta || !mediaMeta.exists)) {
            throw new Error("媒体内容为空");
        }
        const mimeType = String(payload?.mimeType || mediaMeta?.mimeType || "application/octet-stream");
        let ext = extensionFromMimeType(mimeType);
        if (AGENT_BLOCKED_EXPORT_EXTS.has(String(ext || "").toLowerCase())) {
            ext = ".bin";
        }
        const requestedDir = typeof payload?.outputDir === "string" && payload.outputDir.trim()
            ? path.resolve(payload.outputDir.trim())
            : agentExportsDir;
        ensureDir(requestedDir);
        const rawStem = String(payload?.suggestedName || `qiguang-${Date.now()}`)
            .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
            .replace(/\.[a-z0-9]{1,8}$/i, "")
            .slice(0, 80) || "export";
        let targetFile = path.join(requestedDir, `${rawStem}${ext}`);
        let counter = 1;
        while (fs.existsSync(targetFile)) {
            targetFile = path.join(requestedDir, `${rawStem}-${counter}${ext}`);
            counter += 1;
        }
        let exportedBytes = 0;
        if (mediaMeta && mediaMeta.exists) {
            await fs.promises.copyFile(mediaMeta.filePath, targetFile);
            exportedBytes = mediaMeta.bytes;
        } else {
            const buf = Buffer.from(bytesBase64, "base64");
            await fs.promises.writeFile(targetFile, buf);
            exportedBytes = buf.length;
        }
        return {
            ok: true,
            localFilePath: targetFile,
            bytes: exportedBytes,
            mimeType,
        };
    });
}

module.exports = {
    registerIpcHandlers,
};
