const fs = require("node:fs");
const path = require("node:path");

function ensureDir(dirPath) {
    fs.mkdirSync(dirPath, { recursive: true });
    return dirPath;
}

function readJsonSafe(filePath, fallback = null) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        const raw = fs.readFileSync(filePath, "utf8");
        return JSON.parse(raw);
    } catch {
        return fallback;
    }
}

function writeJsonSafe(filePath, data) {
    ensureDir(path.dirname(filePath));
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, filePath);
}

function isPortableInstall(execPath) {
    const normalized = String(execPath || "").toLowerCase();
    if (!normalized || normalized.includes("node_modules\\electron")) return false;
    if (normalized.includes("\\program files\\") || normalized.includes("\\program files (x86)\\")) return false;
    if (normalized.includes("\\appdata\\local\\programs\\")) return false;
    return true;
}

function resolveDataDir({ envDataDir, appDataDir, documentsDir, execPath, isPackaged, projectRoot }) {
    if (envDataDir && String(envDataDir).trim()) {
        return ensureDir(path.resolve(String(envDataDir).trim()));
    }

    const pointerPath = path.join(appDataDir, "qiguang-huajing-desktop", "storage-location.json");
    const pointer = readJsonSafe(pointerPath);
    if (pointer && typeof pointer.customDataDir === "string" && pointer.customDataDir.trim()) {
        try {
            return ensureDir(path.resolve(pointer.customDataDir.trim()));
        } catch {
            // Fall back if previous custom drive is disconnected
        }
    }

    if (isPackaged && isPortableInstall(execPath)) {
        try {
            return ensureDir(path.join(path.dirname(execPath), "data"));
        } catch {
            // Fall back if directory is read-only
        }
    }

    if (!isPackaged && projectRoot) {
        return ensureDir(path.join(projectRoot, ".local-dev-data"));
    }

    try {
        return ensureDir(path.join(documentsDir, "栖光画境数据"));
    } catch {
        return ensureDir(path.join(appDataDir, "qiguang-huajing-desktop", "data"));
    }
}

function saveCustomDataDirPointer(appDataDir, customDataDir) {
    const pointerPath = path.join(appDataDir, "qiguang-huajing-desktop", "storage-location.json");
    if (!customDataDir) {
        if (fs.existsSync(pointerPath)) fs.unlinkSync(pointerPath);
        return;
    }
    writeJsonSafe(pointerPath, { customDataDir: path.resolve(customDataDir), updatedAt: new Date().toISOString() });
}

function getBundledResourceDir(isPackaged, resourcesPath, projectRoot) {
    if (isPackaged && resourcesPath && fs.existsSync(path.join(resourcesPath, "config"))) {
        return resourcesPath;
    }
    return projectRoot;
}

function ensureInitialConfigFiles(dataDir, bundledRoot) {
    const configDir = ensureDir(path.join(dataDir, "config"));
    const projectsDir = ensureDir(path.join(dataDir, "projects"));
    const agentExportsDir = ensureDir(path.join(dataDir, "agent-exports"));

    const channelsFile = path.join(configDir, "channels-config.json");
    const defaultChannelsSource = path.join(bundledRoot, "config", "default-channels.json");
    if (!fs.existsSync(channelsFile) && fs.existsSync(defaultChannelsSource)) {
        fs.copyFileSync(defaultChannelsSource, channelsFile);
    }

    const updateFile = path.join(configDir, "app-update.json");
    const defaultUpdateSource = path.join(bundledRoot, "config", "app-update.json");
    if (!fs.existsSync(updateFile) && fs.existsSync(defaultUpdateSource)) {
        fs.copyFileSync(defaultUpdateSource, updateFile);
    }

    const agentMcpFile = path.join(configDir, "agent-mcp.json");

    return { configDir, projectsDir, agentExportsDir, channelsFile, updateFile, agentMcpFile };
}

function copyDirRecursive(srcDir, destDir) {
    ensureDir(destDir);
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
        const srcPath = path.join(srcDir, entry.name);
        const destPath = path.join(destDir, entry.name);
        if (entry.isDirectory()) {
            copyDirRecursive(srcPath, destPath);
        } else if (entry.isFile()) {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

function installAgentSkillFiles({ sourceSkillDir, homeDir, targetRootDirs }) {
    if (!sourceSkillDir || !fs.existsSync(sourceSkillDir)) {
        throw new Error("未找到内置画布技能模板目录");
    }
    const destinations = [];
    if (Array.isArray(targetRootDirs) && targetRootDirs.length) {
        for (const rootDir of targetRootDirs) {
            destinations.push(path.join(rootDir, "qiguang-canvas"));
        }
    } else if (homeDir) {
        destinations.push(path.join(homeDir, ".agents", "skills", "qiguang-canvas"));
        for (const agentRoot of [".codex", ".claude"]) {
            const parent = path.join(homeDir, agentRoot);
            if (fs.existsSync(parent)) {
                destinations.push(path.join(parent, "skills", "qiguang-canvas"));
            }
        }
    }
    const installedPaths = [];
    for (const dest of destinations) {
        copyDirRecursive(sourceSkillDir, dest);
        installedPaths.push(dest);
    }
    return installedPaths;
}

function parseSemverParts(version) {
    const match = String(version || "").trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isNewerVersion(latest, current) {
    const a = parseSemverParts(latest);
    const b = parseSemverParts(current);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i += 1) {
        if (a[i] > b[i]) return true;
        if (a[i] < b[i]) return false;
    }
    return false;
}

async function checkGithubReleaseUpdate({ currentVersion, updateConfig, channelsConfig, fetchImpl = fetch, apiBaseUrl = "https://api.github.com" }) {
    const repoFromChannels = channelsConfig?.updateSettings?.githubRepo;
    const repo = String(repoFromChannels || updateConfig?.githubRepo || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "");
    const fallbackDownloadUrl = String(channelsConfig?.updateSettings?.fallbackDownloadUrl || updateConfig?.fallbackDownloadUrl || "").trim();
    const fallbackNotice = String(
        channelsConfig?.updateSettings?.fallbackNotice
        || updateConfig?.fallbackNotice
        || "国内直连 GitHub 较慢或超时时，可前往群文件或备用网盘下载最新版本。"
    ).trim();

    if (!repo || !repo.includes("/")) {
        return {
            status: "unconfigured",
            currentVersion,
            latestVersion: currentVersion,
            hasUpdate: false,
            htmlUrl: "",
            releaseNotes: "",
            fallbackDownloadUrl,
            fallbackNotice,
            message: "尚未配置 GitHub 更新仓库地址，可直接使用备用下载地址或等待后续版本配置。",
        };
    }

    const timeoutMs = Math.max(1500, Math.min(Number(updateConfig?.checkTimeoutMs) || 6000, 20000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("UPDATE_TIMEOUT")), timeoutMs);

    try {
        const endpoint = `${apiBaseUrl.replace(/\/+$/, "")}/repos/${repo}/releases/latest`;
        const response = await fetchImpl(endpoint, {
            method: "GET",
            headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": "qiguang-huajing-desktop",
            },
            signal: controller.signal,
        });

        if (!response.ok) {
            return {
                status: "unreachable",
                currentVersion,
                latestVersion: currentVersion,
                hasUpdate: false,
                htmlUrl: `https://github.com/${repo}/releases`,
                releaseNotes: "",
                fallbackDownloadUrl,
                fallbackNotice,
                message: `暂时无法从 GitHub 获取版本信息（HTTP ${response.status}）。国内网络可前往群文件或备用网盘查看新版本。`,
            };
        }

        const release = await response.json();
        const latestVersion = String(release?.tag_name || release?.name || currentVersion).trim();
        const hasUpdate = isNewerVersion(latestVersion, currentVersion);
        return {
            status: hasUpdate ? "has-update" : "up-to-date",
            currentVersion,
            latestVersion,
            hasUpdate,
            htmlUrl: String(release?.html_url || `https://github.com/${repo}/releases`),
            releaseNotes: String(release?.body || ""),
            fallbackDownloadUrl,
            fallbackNotice,
            message: hasUpdate
                ? `发现新版本 ${latestVersion}！如直接从 GitHub 下载较慢，可前往群文件或备用网盘下载。`
                : `当前已是最新版本（${currentVersion}）`,
        };
    } catch {
        return {
            status: "unreachable",
            currentVersion,
            latestVersion: currentVersion,
            hasUpdate: false,
            htmlUrl: `https://github.com/${repo}/releases`,
            releaseNotes: "",
            fallbackDownloadUrl,
            fallbackNotice,
            message: "当前直连 GitHub 超时（国内无代理常见情况），不影响本地画布正常使用。如需更新可前往群文件或备用网盘查看。",
        };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = {
    ensureDir,
    readJsonSafe,
    writeJsonSafe,
    resolveDataDir,
    saveCustomDataDirPointer,
    getBundledResourceDir,
    ensureInitialConfigFiles,
    installAgentSkillFiles,
    isNewerVersion,
    checkGithubReleaseUpdate,
};
