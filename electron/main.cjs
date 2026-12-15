const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } = require("electron");

const { createAgentMcpServerManager } = require("./agent-mcp-server.cjs");
const { scrubModelsManifest } = require("./agent-mcp-tools.cjs");
const { startLocalProxyServer, testChannelConnection } = require("./local-proxy.cjs");
const {
    checkGithubReleaseUpdate,
    ensureDir,
    ensureInitialConfigFiles,
    getBundledResourceDir,
    installAgentSkillFiles,
    readJsonSafe,
    resolveDataDir,
    saveCustomDataDirPointer,
    writeJsonSafe,
} = require("./config-storage.cjs");

const projectRoot = path.resolve(__dirname, "..");
const appVersion = (() => {
    try {
        return fs.readFileSync(path.join(projectRoot, "VERSION"), "utf8").trim() || `v${app.getVersion()}`;
    } catch {
        return `v${app.getVersion()}`;
    }
})();

const appDataDir = app.getPath("appData");
const documentsDir = app.getPath("documents");
const dataDir = resolveDataDir({
    envDataDir: process.env.QIGUANG_DATA_DIR,
    appDataDir,
    documentsDir,
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    projectRoot,
});

// Must be called before app.whenReady() so IndexedDB & localStorage persist inside dataDir
app.setPath("userData", ensureDir(path.join(dataDir, "browser-storage")));

protocol.registerSchemesAsPrivileged([
    {
        scheme: "qiguang",
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
]);

const bundledRoot = getBundledResourceDir(app.isPackaged, process.resourcesPath, projectRoot);
const { configDir, projectsDir, agentExportsDir, channelsFile, updateFile, agentMcpFile } = ensureInitialConfigFiles(dataDir, bundledRoot);
const stdioScriptPath = path.join(bundledRoot, "scripts", "qiguang-mcp-stdio.mjs");
const skillDirPath = path.join(bundledRoot, "skills", "qiguang-canvas");

let proxyInfo = null;
let mainWindow = null;
let agentMcpManager = null;
let rendererBridgeReady = false;
const rendererBridgeWaiters = [];
const pendingAgentRequests = new Map();

function readChannelsConfigSync() {
    const current = readJsonSafe(channelsFile);
    if (current && Array.isArray(current.channels)) return current;
    const fallback = readJsonSafe(path.join(bundledRoot, "config", "default-channels.json"));
    return fallback || { schemaVersion: 1, channels: [] };
}

function getRuntimeSnapshot() {
    return {
        isDesktop: true,
        appName: "栖光画境",
        appVersion,
        proxyBaseUrl: proxyInfo?.proxyBaseUrl || "",
        dataDir,
        configDir,
        projectsDir,
        agentExportsDir,
        configFilePath: channelsFile,
        agentMcpFilePath: agentMcpFile,
        initialChannelsConfig: readChannelsConfigSync(),
        agentMcpStatus: agentMcpManager ? agentMcpManager.getStatus() : null,
    };
}

function guessMimeTypeFromExt(filePath) {
    const ext = path.extname(String(filePath || "")).toLowerCase();
    const map = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".bmp": "image/bmp",
        ".avif": "image/avif",
        ".svg": "image/svg+xml",
        ".mp4": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".mkv": "video/x-matroska",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".ogg": "audio/ogg",
        ".m4a": "audio/mp4",
        ".aac": "audio/aac",
        ".flac": "audio/flac",
    };
    return map[ext] || "application/octet-stream";
}

function extensionFromMimeType(mimeType) {
    const clean = String(mimeType || "").split(";")[0].trim().toLowerCase();
    const map = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/webp": ".webp",
        "image/gif": ".gif",
        "image/bmp": ".bmp",
        "image/avif": ".avif",
        "image/svg+xml": ".svg",
        "video/mp4": ".mp4",
        "video/quicktime": ".mov",
        "video/webm": ".webm",
        "audio/mpeg": ".mp3",
        "audio/mp3": ".mp3",
        "audio/wav": ".wav",
        "audio/ogg": ".ogg",
        "audio/mp4": ".m4a",
        "audio/aac": ".aac",
        "audio/flac": ".flac",
    };
    return map[clean] || ".bin";
}

function markRendererBridgeReady() {
    rendererBridgeReady = true;
    while (rendererBridgeWaiters.length) {
        const resolve = rendererBridgeWaiters.shift();
        try {
            resolve();
        } catch {}
    }
}

async function waitForRendererBridge(timeoutMs = 20000) {
    if (rendererBridgeReady && mainWindow && !mainWindow.isDestroyed()) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!mainWindow || mainWindow.isDestroyed()) return false;
        if (rendererBridgeReady) return true;
        if (!mainWindow.webContents.isLoadingMainFrame()) {
            try {
                const mounted = await mainWindow.webContents.executeJavaScript("Boolean(window.__qiguangAgentBridgeMounted)", true);
                if (mounted) {
                    markRendererBridgeReady();
                    return true;
                }
            } catch {}
        }
        await new Promise((r) => setTimeout(r, 150));
    }
    return Boolean(rendererBridgeReady && mainWindow && !mainWindow.isDestroyed());
}

async function dispatchAgentToolToRenderer(name, args, { settings }) {
    if (name === "list_models") {
        return scrubModelsManifest(readChannelsConfigSync());
    }

    const ready = await waitForRendererBridge(10000);
    if (!ready || !mainWindow || mainWindow.isDestroyed()) {
        throw new Error("栖光画境画布界面尚未就绪，请稍后再试");
    }

    const requestId = crypto.randomUUID();
    const waitSeconds = args?.waitForCompletion ? Math.min(600, Math.max(10, Number(args.timeoutSeconds) || 120)) : 45;
    const timeoutMs = (waitSeconds + 15) * 1000;

    return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pendingAgentRequests.delete(requestId);
            reject(new Error(`画布执行工具「${name}」超时（>${waitSeconds} 秒）`));
        }, timeoutMs);

        pendingAgentRequests.set(requestId, {
            resolve: (result) => {
                clearTimeout(timer);
                resolve(result);
            },
            reject: (err) => {
                clearTimeout(timer);
                reject(err);
            },
        });

        mainWindow.webContents.send("qiguang:agent-tool-request", {
            requestId,
            name,
            args: args || {},
            executionMode: settings?.executionMode || "auto",
        });
    });
}

function resolveWebAssetPath(requestUrl) {
    const packagedDist = path.join(process.resourcesPath || "", "web-dist");
    const distRoot = app.isPackaged && fs.existsSync(packagedDist) ? packagedDist : path.join(projectRoot, "web", "dist");
    const parsed = new URL(requestUrl);
    let pathname = decodeURIComponent(parsed.pathname || "/");
    if (pathname === "/") pathname = "/index.html";
    const candidate = path.resolve(distRoot, `.${pathname}`);
    if (candidate.toLowerCase().startsWith(distRoot.toLowerCase()) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
    }
    return path.join(distRoot, "index.html");
}

function createMainWindow() {
    Menu.setApplicationMenu(null);
    const win = new BrowserWindow({
        width: 1440,
        height: 920,
        minWidth: 1024,
        minHeight: 680,
        title: "栖光画境",
        show: false,
        backgroundColor: "#141414",
        webPreferences: {
            preload: path.join(__dirname, "preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            spellcheck: false,
            backgroundThrottling: false,
        },
    });

    rendererBridgeReady = false;
    win.webContents.on("did-start-loading", () => {
        rendererBridgeReady = false;
    });

    win.once("ready-to-show", () => {
        if (!process.argv.includes("--smoke-test") && process.env.QIGUANG_HIDE_WINDOW !== "1") {
            win.show();
        }
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) {
            void shell.openExternal(url);
        }
        return { action: "deny" };
    });

    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) {
        void win.loadURL(devServerUrl);
    } else {
        void win.loadURL("qiguang://app/canvas");
    }
    return win;
}

function registerIpcHandlers() {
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
        const result = await dialog.showOpenDialog(mainWindow, {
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
        const result = await dialog.showSaveDialog(mainWindow, {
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

    ipcMain.handle("qiguang:test-channel", (_event, channel) => testChannelConnection(channel));

    ipcMain.handle("qiguang:save-project-json", (_event, project) => {
        if (!project || typeof project.id !== "string" || !project.id.trim()) return { ok: false };
        const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, "_");
        const target = path.join(projectsDir, `${safeId}.json`);
        writeJsonSafe(target, project);
        return { ok: true, filePath: target };
    });

    ipcMain.handle("qiguang:delete-project-json", (_event, projectId) => {
        if (typeof projectId !== "string" || !projectId.trim()) return { ok: false };
        const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, "_");
        const target = path.join(projectsDir, `${safeId}.json`);
        if (fs.existsSync(target)) fs.unlinkSync(target);
        return { ok: true };
    });

    ipcMain.handle("qiguang:check-update", async (_event, overrideSettings) => {
        const updateConfig = readJsonSafe(updateFile, {});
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
        const result = await dialog.showOpenDialog(mainWindow, {
            title: "选择新的本地数据保存文件夹（更改后需重启软件生效）",
            defaultPath: dataDir,
            properties: ["openDirectory", "createDirectory"],
        });
        if (result.canceled || !result.filePaths.length) return { canceled: true };
        const nextDir = result.filePaths[0];
        saveCustomDataDirPointer(appDataDir, nextDir);
        return { canceled: false, dataDir: nextDir, restartRequired: true };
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
        return agentMcpManager ? agentMcpManager.getStatus() : null;
    });

    ipcMain.handle("qiguang:update-agent-mcp-settings", async (_event, patch) => {
        if (!agentMcpManager) return null;
        return await agentMcpManager.updateSettings(patch);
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
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) {
            throw new Error(`目标路径不是有效文件：${rawPath}`);
        }
        if (stat.size > 200 * 1024 * 1024) {
            throw new Error("单个文件超过 200MB 上限");
        }
        const buf = fs.readFileSync(filePath);
        return {
            ok: true,
            filePath,
            fileName: path.basename(filePath),
            mimeType: guessMimeTypeFromExt(filePath),
            bytes: buf.length,
            bufferBase64: buf.toString("base64"),
        };
    });

    ipcMain.handle("qiguang:agent-export-media-file", async (_event, payload) => {
        const bytesBase64 = String(payload?.bytesBase64 || "");
        if (!bytesBase64) throw new Error("媒体内容为空");
        const buf = Buffer.from(bytesBase64, "base64");
        const mimeType = String(payload?.mimeType || "application/octet-stream");
        const ext = extensionFromMimeType(mimeType);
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
        fs.writeFileSync(targetFile, buf);
        return {
            ok: true,
            localFilePath: targetFile,
            bytes: buf.length,
            mimeType,
        };
    });
}

async function runSmokeCheck(win) {
    win.webContents.once("did-finish-load", async () => {
        try {
            let probe = null;
            for (let i = 0; i < 30; i += 1) {
                await new Promise((r) => setTimeout(r, 300));
                probe = await win.webContents.executeJavaScript(`(() => ({
                    href: location.href,
                    title: document.title,
                    hasDesktopApi: Boolean(window.desktopApi && window.desktopApi.isDesktop),
                    bodyLength: (document.body.innerText || "").trim().length,
                    bodyPreview: (document.body.innerText || "").trim().slice(0, 160)
                }))()`);
                if (probe && probe.bodyLength > 0) break;
            }
            const bodyPreview = String(probe?.bodyPreview || "");
            const mcpStatus = agentMcpManager ? agentMcpManager.getStatus() : null;
            const report = {
                ...probe,
                dataDir,
                configFileExists: fs.existsSync(channelsFile),
                hasNoLoginBlock: !bodyPreview.includes("暂时无法确认登录状态") && !bodyPreview.includes("暂时无法连接账号服务"),
                proxyBaseUrl: proxyInfo?.proxyBaseUrl || "",
                agentMcpUrl: mcpStatus?.mcpUrl || "",
                agentMcpRunning: Boolean(mcpStatus?.running),
            };
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify(report, null, 2), "utf8");
            }
            console.log("SMOKE_TEST_RESULT=" + JSON.stringify(report));
            app.exit(report.hasDesktopApi && report.bodyLength > 0 && report.configFileExists && report.hasNoLoginBlock ? 0 : 1);
        } catch (error) {
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify({ error: String(error) }), "utf8");
            }
            console.error("SMOKE_TEST_FAILED", error);
            app.exit(1);
        }
    });
}

app.whenReady().then(async () => {
    protocol.handle("qiguang", (request) => {
        const filePath = resolveWebAssetPath(request.url);
        return net.fetch(pathToFileURL(filePath).toString());
    });

    proxyInfo = await startLocalProxyServer();
    agentMcpManager = createAgentMcpServerManager({
        agentMcpFile,
        dispatchTool: dispatchAgentToolToRenderer,
        stdioScriptPath,
        skillDirPath,
    });
    await agentMcpManager.start();
    registerIpcHandlers();
    mainWindow = createMainWindow();

    if (process.argv.includes("--smoke-test")) {
        await runSmokeCheck(mainWindow);
    }
});

app.on("window-all-closed", async () => {
    if (agentMcpManager) {
        await agentMcpManager.stop().catch(() => {});
        agentMcpManager = null;
    }
    if (proxyInfo) {
        await proxyInfo.close().catch(() => {});
        proxyInfo = null;
    }
    if (process.platform !== "darwin") app.quit();
});
