const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } = require("electron");

const { startLocalProxyServer, testChannelConnection } = require("./local-proxy.cjs");
const {
    checkGithubReleaseUpdate,
    ensureDir,
    ensureInitialConfigFiles,
    getBundledResourceDir,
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
const { configDir, projectsDir, channelsFile, updateFile } = ensureInitialConfigFiles(dataDir, bundledRoot);

let proxyInfo = null;
let mainWindow = null;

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
        configFilePath: channelsFile,
        initialChannelsConfig: readChannelsConfigSync(),
    };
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
        },
    });

    win.once("ready-to-show", () => {
        if (!process.argv.includes("--smoke-test")) {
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
            const report = {
                ...probe,
                dataDir,
                configFileExists: fs.existsSync(channelsFile),
                hasNoLoginBlock: !bodyPreview.includes("暂时无法确认登录状态") && !bodyPreview.includes("暂时无法连接账号服务"),
                proxyBaseUrl: proxyInfo?.proxyBaseUrl || "",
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
    registerIpcHandlers();
    mainWindow = createMainWindow();

    if (process.argv.includes("--smoke-test")) {
        await runSmokeCheck(mainWindow);
    }
});

app.on("window-all-closed", async () => {
    if (proxyInfo) {
        await proxyInfo.close().catch(() => {});
        proxyInfo = null;
    }
    if (process.platform !== "darwin") app.quit();
});
