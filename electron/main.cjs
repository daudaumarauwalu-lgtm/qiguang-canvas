const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, dialog, Menu, nativeImage, net, protocol, shell } = require("electron");

const { createAgentMcpServerManager } = require("./agent-mcp-server.cjs");
const { scrubModelsManifest } = require("./agent-mcp-tools.cjs");
const { createChromiumFetch } = require("./chromium-fetch.cjs");
const { startLocalProxyServer } = require("./local-proxy.cjs");
const { createVideoTranscoder } = require("./media/video-transcoder.cjs");
const {
    createMediaRepository,
    detectLegacyPortableMigration,
    ensureDir,
    ensureInitialConfigFiles,
    getBundledResourceDir,
    guessMimeTypeFromExt,
    handleMediaProtocolRequest,
    serveLocalFileProtocolRequest,
    readJsonSafe,
    readPendingDataDirMigration,
    resolveDataDir,
} = require("./config-storage.cjs");
const { runStartupMigrationWithSplash } = require("./main/migration-splash.cjs");
const { registerIpcHandlers } = require("./main/ipc-handlers.cjs");
const {
    runBatchImportZips,
    runSmokeCheck,
    runStorageSmokeVerify,
    runStorageSmokeWrite,
} = require("./main/automation-runners.cjs");

const isSmokeTest = process.argv.includes("--smoke-test");
const isStorageSmokeWrite = process.argv.includes("--smoke-storage-write");
const isStorageSmokeVerify = process.argv.includes("--smoke-storage-verify");
const importZipsArg = process.argv.find((arg) => arg.startsWith("--import-zips="));
const importZipsTarget = importZipsArg
    ? importZipsArg.slice("--import-zips=".length).replace(/^["']|["']$/g, "").trim()
    : "";
const isAutomationRun = isSmokeTest || isStorageSmokeWrite || isStorageSmokeVerify || Boolean(importZipsTarget);
if (!isAutomationRun) {
    const gotSingleInstanceLock = app.requestSingleInstanceLock();
    if (!gotSingleInstanceLock) {
        app.quit();
        return;
    }
}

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
    envPortable: process.env.QIGUANG_PORTABLE,
    appDataDir,
    documentsDir,
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    projectRoot,
    deferMigration: true,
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
const {
    configDir,
    projectsDir,
    mediaDir,
    stateDir,
    agentExportsDir,
    channelsFile,
    updateFile,
    agentMcpFile,
    userPreferencesFile,
} = ensureInitialConfigFiles(dataDir, bundledRoot);
let mediaRepo = createMediaRepository(mediaDir);
const outboundCacheDir = ensureDir(path.join(dataDir, "cache", "outbound-media"));
const videoTranscoder = createVideoTranscoder({
    cacheDir: outboundCacheDir,
    getMediaRepo: () => mediaRepo,
});
const stdioScriptPath = path.join(bundledRoot, "scripts", "qiguang-mcp-stdio.mjs");
const skillDirPath = path.join(bundledRoot, "skills", "qiguang-canvas");

let proxyInfo = null;
let mainWindow = null;
let migrationSplashWindow = null;
let agentMcpManager = null;
let rendererBridgeReady = false;
let rendererCloseHandlerReady = false;
let allowWindowClose = false;
let closeFlushPending = false;
const rendererBridgeWaiters = [];
const pendingAgentRequests = new Map();
const pendingCloseRequests = new Map();

if (!isAutomationRun) {
    app.on("second-instance", () => {
        const targetWin = mainWindow && !mainWindow.isDestroyed()
            ? mainWindow
            : migrationSplashWindow && !migrationSplashWindow.isDestroyed()
                ? migrationSplashWindow
                : null;
        if (!targetWin) return;
        if (targetWin.isMinimized()) targetWin.restore();
        targetWin.show();
        targetWin.focus();
    });
}

function readChannelsConfigSync() {
    const current = readJsonSafe(channelsFile);
    if (current && Array.isArray(current.channels)) return current;
    const fallback = readJsonSafe(path.join(bundledRoot, "config", "default-channels.json"));
    return fallback || { schemaVersion: 1, channels: [] };
}

function readUpdateConfigSync() {
    const current = readJsonSafe(updateFile, {});
    const defaults = readJsonSafe(path.join(bundledRoot, "config", "app-update.json"), {});
    const curObj = current && typeof current === "object" ? current : {};
    const defObj = defaults && typeof defaults === "object" ? defaults : {};
    const pickText = (a, b) => (String(a || "").trim() ? String(a).trim() : String(b || "").trim());
    return {
        ...defObj,
        ...curObj,
        githubRepo: pickText(curObj.githubRepo, defObj.githubRepo),
        fallbackDownloadUrl: pickText(curObj.fallbackDownloadUrl, defObj.fallbackDownloadUrl),
        fallbackNotice: pickText(curObj.fallbackNotice, defObj.fallbackNotice),
    };
}

function getRuntimeSnapshot() {
    const savedPrefs = readJsonSafe(userPreferencesFile, null);
    const initialPreferences = savedPrefs && typeof savedPrefs === "object" && savedPrefs.items && typeof savedPrefs.items === "object"
        ? savedPrefs.items
        : {};
    return {
        isDesktop: true,
        appName: "栖光画境",
        appVersion,
        platform: process.platform,
        arch: process.arch,
        proxyBaseUrl: proxyInfo?.proxyBaseUrl || "",
        dataDir,
        configDir,
        projectsDir,
        mediaDir,
        stateDir,
        agentExportsDir,
        configFilePath: channelsFile,
        agentMcpFilePath: agentMcpFile,
        mediaUrlPrefix: "qiguang://media/",
        initialPreferences,
        isAutomationRun,
        initialChannelsConfig: readChannelsConfigSync(),
        defaultUpdateConfig: readUpdateConfigSync(),
        agentMcpStatus: agentMcpManager ? agentMcpManager.getStatus() : null,
    };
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
    const distRootLower = distRoot.toLowerCase();
    const candidateLower = candidate.toLowerCase();
    const withinDistRoot = candidateLower === distRootLower || candidateLower.startsWith(`${distRootLower}${path.sep}`);
    if (withinDistRoot && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
    }
    return path.join(distRoot, "index.html");
}

function resolveAppWindowIcon() {
    const iconPath = path.join(__dirname, "assets", "icon.png");
    if (!fs.existsSync(iconPath)) return undefined;
    const image = nativeImage.createFromPath(iconPath);
    return image.isEmpty() ? undefined : image;
}

function buildMacApplicationMenu() {
    return Menu.buildFromTemplate([
        {
            label: "栖光画境",
            submenu: [
                { role: "about", label: "关于栖光画境" },
                { type: "separator" },
                { role: "hide", label: "隐藏栖光画境" },
                { role: "hideOthers", label: "隐藏其他" },
                { role: "unhide", label: "全部显示" },
                { type: "separator" },
                { role: "quit", label: "退出栖光画境" },
            ],
        },
        {
            label: "编辑",
            submenu: [
                { role: "undo", label: "撤销" },
                { role: "redo", label: "重做" },
                { type: "separator" },
                { role: "cut", label: "剪切" },
                { role: "copy", label: "复制" },
                { role: "paste", label: "粘贴" },
                { role: "selectAll", label: "全选" },
            ],
        },
        {
            label: "视图",
            submenu: [
                { role: "reload", label: "重新加载" },
                { role: "forceReload", label: "强制重新加载" },
                { type: "separator" },
                { role: "togglefullscreen", label: "切换全屏" },
            ],
        },
        {
            label: "窗口",
            submenu: [
                { role: "minimize", label: "最小化" },
                { role: "zoom", label: "缩放" },
                { role: "close", label: "关闭窗口" },
            ],
        },
    ]);
}

function createMainWindow() {
    Menu.setApplicationMenu(process.platform === "darwin" ? buildMacApplicationMenu() : null);
    const win = new BrowserWindow({
        width: 1440,
        height: 920,
        minWidth: 1024,
        minHeight: 680,
        title: "栖光画境",
        icon: resolveAppWindowIcon(),
        show: false,
        backgroundColor: "#141414",
        webPreferences: {
            preload: path.join(__dirname, "preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            spellcheck: false,
            backgroundThrottling: false,
            zoomFactor: 1.0,
        },
    });

    const lockWindowZoom = () => {
        if (win.isDestroyed()) return;
        win.webContents.setZoomFactor(1);
        void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
    };
    lockWindowZoom();
    win.webContents.on("did-finish-load", lockWindowZoom);
    win.webContents.on("zoom-changed", lockWindowZoom);

    rendererBridgeReady = false;
    rendererCloseHandlerReady = false;
    allowWindowClose = false;
    closeFlushPending = false;
    const rejectPendingAgentRequests = (reason) => {
        for (const [reqId, pending] of pendingAgentRequests.entries()) {
            pendingAgentRequests.delete(reqId);
            pending.reject(new Error(reason));
        }
    };
    win.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
        if (!isMainFrame || isInPlace) return;
        rendererBridgeReady = false;
        rendererCloseHandlerReady = false;
        rejectPendingAgentRequests("画布主页面正在重新加载，请稍后重试");
    });
    win.on("closed", () => {
        rendererBridgeReady = false;
        rendererCloseHandlerReady = false;
        rejectPendingAgentRequests("画布窗口已关闭");
    });

    win.on("close", (event) => {
        if (
            allowWindowClose
            || isAutomationRun
            || !rendererCloseHandlerReady
            || win.webContents.isDestroyed()
            || win.webContents.isLoadingMainFrame()
        ) {
            return;
        }
        event.preventDefault();
        if (closeFlushPending) return;
        closeFlushPending = true;
        const requestId = crypto.randomUUID();
        const finishClose = async (payload) => {
            closeFlushPending = false;
            if (win.isDestroyed()) return;
            if (payload && payload.ok === false) {
                const res = await dialog.showMessageBox(win, {
                    type: "warning",
                    buttons: ["仍然关闭", "留在本页处理"],
                    defaultId: 1,
                    cancelId: 1,
                    title: "本地保存未完成",
                    message: "画布最后一次修改尚未成功写入本地磁盘",
                    detail: String(payload.error || "直接关闭可能会丢失刚才修改的内容，建议留在本页重试保存或导出备份。"),
                });
                if (res.response === 0 && !win.isDestroyed()) {
                    allowWindowClose = true;
                    win.close();
                }
                return;
            }
            allowWindowClose = true;
            win.close();
        };
        const timer = setTimeout(() => {
            if (pendingCloseRequests.delete(requestId)) {
                void finishClose({
                    ok: false,
                    timedOut: true,
                    error: "本地保存等待超时（超过 6 秒），直接关闭可能会丢失刚修改的内容，建议留在本页确认保存状态。",
                });
            }
        }, 6000);
        pendingCloseRequests.set(requestId, (payload) => {
            clearTimeout(timer);
            void finishClose(payload);
        });
        try {
            win.webContents.send("qiguang:prepare-window-close", { requestId });
        } catch {
            clearTimeout(timer);
            pendingCloseRequests.delete(requestId);
            closeFlushPending = false;
            allowWindowClose = true;
            win.close();
        }
    });

    win.webContents.on("will-prevent-unload", (event) => {
        if (allowWindowClose || isAutomationRun) {
            event.preventDefault();
            return;
        }
        const choice = dialog.showMessageBoxSync(win, {
            type: "question",
            buttons: ["仍然刷新", "留在当前画布"],
            defaultId: 1,
            cancelId: 1,
            title: "正在保存画布",
            message: "当前画布还有正在写入本地的修改，确定要立即刷新页面吗？",
        });
        if (choice === 0) {
            event.preventDefault();
        }
    });

    win.once("ready-to-show", () => {
        if (!isAutomationRun && process.env.QIGUANG_HIDE_WINDOW !== "1") {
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

app.whenReady().then(async () => {
    const pendingMigration = !process.env.QIGUANG_DATA_DIR
        ? (readPendingDataDirMigration(appDataDir)
            || detectLegacyPortableMigration({
                appDataDir,
                dataDir,
                execPath: process.execPath,
                isPackaged: app.isPackaged,
                envDataDir: process.env.QIGUANG_DATA_DIR,
                envPortable: process.env.QIGUANG_PORTABLE,
            }))
        : null;
    if (pendingMigration) {
        await runStartupMigrationWithSplash(pendingMigration, {
            isAutomationRun,
            appDataDir,
            dataDir,
            bundledRoot,
            resolveAppWindowIcon,
            setMigrationSplashWindow: (win) => {
                migrationSplashWindow = win;
            },
        });
        mediaRepo = createMediaRepository(mediaDir);
    }

    protocol.handle("qiguang", (request) => {
        try {
            const parsed = new URL(request.url);
            const host = parsed.hostname.toLowerCase();
            if (host === "media") {
                const rawKey = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
                return handleMediaProtocolRequest(request, mediaRepo, rawKey);
            }
            if (host === "outbound-cache") {
                const cacheName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
                const targetPath = videoTranscoder.resolveOutboundCacheFilePath(cacheName);
                const st = targetPath ? fs.statSync(targetPath, { throwIfNoEntry: false }) : null;
                if (!st || !st.isFile()) {
                    return serveLocalFileProtocolRequest(request, null);
                }
                return serveLocalFileProtocolRequest(request, {
                    filePath: targetPath,
                    mimeType: "video/mp4",
                    bytes: st.size,
                });
            }
            if (host === "app" && parsed.pathname.startsWith("/__media__/")) {
                const rawKey = decodeURIComponent(parsed.pathname.slice("/__media__/".length));
                return handleMediaProtocolRequest(request, mediaRepo, rawKey);
            }
        } catch {
            // Fall back to static asset serving
        }
        const filePath = resolveWebAssetPath(request.url);
        const assetStat = filePath ? fs.statSync(filePath, { throwIfNoEntry: false }) : null;
        if (!assetStat || !assetStat.isFile()) {
            return serveLocalFileProtocolRequest(request, null);
        }
        return serveLocalFileProtocolRequest(request, {
            filePath,
            mimeType: guessMimeTypeFromExt(filePath),
            bytes: assetStat.size,
        });
    });

    const chromiumFetch = createChromiumFetch(net);
    proxyInfo = await startLocalProxyServer({
        fetchImpl: chromiumFetch,
    });
    agentMcpManager = createAgentMcpServerManager({
        agentMcpFile,
        dispatchTool: dispatchAgentToolToRenderer,
        stdioScriptPath,
        skillDirPath,
    });
    await agentMcpManager.start();
    registerIpcHandlers({
        appVersion,
        appDataDir,
        dataDir,
        configDir,
        projectsDir,
        stateDir,
        agentExportsDir,
        channelsFile,
        updateFile,
        userPreferencesFile,
        skillDirPath,
        chromiumFetch,
        getMainWindow: () => mainWindow,
        getMediaRepo: () => mediaRepo,
        getVideoTranscoder: () => videoTranscoder,
        getAgentMcpManager: () => agentMcpManager,
        getRuntimeSnapshot,
        readChannelsConfigSync,
        readUpdateConfigSync,
        markRendererBridgeReady,
        setRendererCloseHandlerReady: (val) => {
            rendererCloseHandlerReady = val;
        },
        pendingAgentRequests,
        pendingCloseRequests,
    });
    mainWindow = createMainWindow();

    if (importZipsTarget) {
        await runBatchImportZips(mainWindow, importZipsTarget, { dataDir });
    } else if (isStorageSmokeWrite) {
        await runStorageSmokeWrite(mainWindow);
    } else if (isStorageSmokeVerify) {
        await runStorageSmokeVerify(mainWindow);
    } else if (isSmokeTest) {
        await runSmokeCheck(mainWindow, {
            dataDir,
            channelsFile,
            getProxyInfo: () => proxyInfo,
            getAgentMcpManager: () => agentMcpManager,
        });
    }
});

let cleanupPromise = null;

function cleanupBackgroundServices() {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
        if (agentMcpManager) {
            const mgr = agentMcpManager;
            agentMcpManager = null;
            await mgr.stop().catch(() => {});
        }
        if (proxyInfo) {
            const proxy = proxyInfo;
            proxyInfo = null;
            await proxy.close().catch(() => {});
        }
    })();
    return cleanupPromise;
}

app.on("activate", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
        mainWindow = createMainWindow();
    }
});

app.on("before-quit", () => {
    void cleanupBackgroundServices();
});

app.on("window-all-closed", async () => {
    if (process.platform !== "darwin") {
        await cleanupBackgroundServices();
        app.quit();
    }
});
