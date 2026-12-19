const fs = require("node:fs");
const path = require("node:path");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const {
    copyDirRecursive,
    createUniqueTempPath,
    ensureDir,
    isWindowsRenameRetryableError,
    readJsonSafe,
    writeJsonSafe,
} = require("./fs-json.cjs");

const MIGRATION_TRANSIENT_CACHE_DIRS = new Set([
    "cache",
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
]);

function isPortableInstall(execPath, envPortable) {
    if (String(envPortable || "").trim() === "1") return true;
    const rawExec = String(execPath || "").trim();
    if (!rawExec) return false;
    const normalized = rawExec.toLowerCase();
    if (normalized.includes("node_modules\\electron")) return false;
    const execDir = path.dirname(path.resolve(rawExec));
    return (
        fs.existsSync(path.join(execDir, "portable.flag"))
        || fs.existsSync(path.join(execDir, "portable.txt"))
    );
}

function resolveDataDir({ envDataDir, envPortable, appDataDir, documentsDir, execPath, isPackaged, projectRoot, deferMigration = false }) {
    if (envDataDir && String(envDataDir).trim()) {
        return ensureDir(path.resolve(String(envDataDir).trim()));
    }

    const pointerPath = path.join(appDataDir, "qiguang-huajing-desktop", "storage-location.json");
    const pointer = readJsonSafe(pointerPath);
    if (pointer && typeof pointer.customDataDir === "string" && pointer.customDataDir.trim()) {
        try {
            const resolvedCustomDir = ensureDir(path.resolve(pointer.customDataDir.trim()));
            if (!deferMigration && typeof pointer.migrateFromDir === "string" && pointer.migrateFromDir.trim()) {
                try {
                    migrateDataDirOnStartup(pointer.migrateFromDir.trim(), resolvedCustomDir);
                } catch {
                    // Keep starting cleanly even if migration encounters a locked file
                }
                try {
                    const { migrateFromDir: _ignored, ...rest } = pointer;
                    writeJsonSafe(pointerPath, rest);
                } catch {
                    // Ignore pointer rewrite failure
                }
            }
            return resolvedCustomDir;
        } catch {
            // Fall back if previous custom drive is disconnected
        }
    }

    if (isPackaged && isPortableInstall(execPath, envPortable)) {
        try {
            return ensureDir(path.join(path.dirname(path.resolve(execPath)), "data"));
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

function hasActualUserData(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    const projectsDir = path.join(dirPath, "projects");
    if (fs.existsSync(projectsDir)) {
        try {
            if (fs.readdirSync(projectsDir).some((name) => name.endsWith(".json"))) return true;
        } catch {
            // Ignore directory read failure
        }
    }
    const mediaDir = path.join(dirPath, "media");
    if (fs.existsSync(mediaDir)) {
        try {
            if (fs.readdirSync(mediaDir).some((name) => name !== "media-index.json" && !name.endsWith(".tmp"))) return true;
        } catch {
            // Ignore directory read failure
        }
    }
    const stateDir = path.join(dirPath, "state");
    if (fs.existsSync(stateDir)) {
        try {
            if (fs.readdirSync(stateDir).some((name) => name.endsWith(".json"))) return true;
        } catch {
            // Ignore directory read failure
        }
    }
    const idbDir = path.join(dirPath, "browser-storage", "IndexedDB");
    if (fs.existsSync(idbDir)) {
        try {
            if (fs.readdirSync(idbDir).length > 0) return true;
        } catch {
            // Ignore directory read failure
        }
    }
    const channels = readJsonSafe(path.join(dirPath, "config", "channels-config.json"));
    if (channels && Array.isArray(channels.channels)) {
        if (channels.channels.some((ch) => typeof ch?.apiKey === "string" && ch.apiKey.trim().length > 0)) {
            return true;
        }
    }
    return false;
}

function isTargetDataDirNonEmpty(targetDir) {
    const targetIndexedDb = path.join(targetDir, "browser-storage", "IndexedDB");
    if (fs.existsSync(targetIndexedDb)) return true;
    const targetProjectsDir = path.join(targetDir, "projects");
    if (fs.existsSync(targetProjectsDir)) {
        try {
            if (fs.readdirSync(targetProjectsDir).some((name) => name.endsWith(".json"))) return true;
        } catch {
            // Ignore directory read failure
        }
    }
    const targetMediaDir = path.join(targetDir, "media");
    if (fs.existsSync(targetMediaDir)) {
        try {
            if (fs.readdirSync(targetMediaDir).some((name) => name !== "media-index.json" && !name.endsWith(".tmp"))) return true;
        } catch {
            // Ignore directory read failure
        }
    }
    const targetStateDir = path.join(targetDir, "state");
    if (fs.existsSync(targetStateDir)) {
        try {
            if (fs.readdirSync(targetStateDir).some((name) => name.endsWith(".json"))) return true;
        } catch {
            // Ignore directory read failure
        }
    }
    return false;
}

function readPendingDataDirMigration(appDataDir) {
    if (!appDataDir) return null;
    const pointerPath = path.join(appDataDir, "qiguang-huajing-desktop", "storage-location.json");
    const pointer = readJsonSafe(pointerPath);
    if (!pointer || typeof pointer.customDataDir !== "string" || typeof pointer.migrateFromDir !== "string") {
        return null;
    }
    const targetRaw = pointer.customDataDir.trim();
    const sourceRaw = pointer.migrateFromDir.trim();
    if (!targetRaw || !sourceRaw) return null;
    const targetDir = path.resolve(targetRaw);
    const sourceDir = path.resolve(sourceRaw);
    if (targetDir.toLowerCase() === sourceDir.toLowerCase()) return null;
    return { pointerPath, sourceDir, targetDir };
}

function clearPendingDataDirMigration(appDataDir) {
    if (!appDataDir) return false;
    const pointerPath = path.join(appDataDir, "qiguang-huajing-desktop", "storage-location.json");
    const pointer = readJsonSafe(pointerPath);
    if (!pointer || !Object.prototype.hasOwnProperty.call(pointer, "migrateFromDir")) return false;
    const { migrateFromDir: _ignored, ...rest } = pointer;
    writeJsonSafe(pointerPath, rest);
    return true;
}

function detectLegacyPortableMigration({ appDataDir, dataDir, execPath, isPackaged, envDataDir, envPortable }) {
    if (!isPackaged || envDataDir || !execPath || !dataDir) return null;
    if (isPortableInstall(execPath, envPortable)) return null;
    if (readPendingDataDirMigration(appDataDir)) return null;

    const legacyDir = path.resolve(path.dirname(path.resolve(execPath)), "data");
    const targetDir = path.resolve(dataDir);
    if (legacyDir.toLowerCase() === targetDir.toLowerCase()) return null;

    const rescueMarker = path.join(targetDir, ".qiguang-legacy-rescued.json");
    if (fs.existsSync(rescueMarker)) return null;

    if (isTargetDataDirNonEmpty(targetDir)) return null;

    if (!hasActualUserData(legacyDir)) return null;
    return { sourceDir: legacyDir, targetDir, isLegacyRescue: true, rescueMarker };
}

function saveCustomDataDirPointer(appDataDir, customDataDir, previousDataDir) {
    const pointerPath = path.join(appDataDir, "qiguang-huajing-desktop", "storage-location.json");
    if (!customDataDir) {
        if (fs.existsSync(pointerPath)) fs.unlinkSync(pointerPath);
        return;
    }
    const resolvedCustomDir = path.resolve(customDataDir);
    const resolvedPrevDir = previousDataDir && String(previousDataDir).trim() ? path.resolve(String(previousDataDir).trim()) : "";
    const shouldMigrate = Boolean(resolvedPrevDir && resolvedPrevDir.toLowerCase() !== resolvedCustomDir.toLowerCase());
    writeJsonSafe(pointerPath, {
        customDataDir: resolvedCustomDir,
        ...(shouldMigrate ? { migrateFromDir: resolvedPrevDir } : {}),
        updatedAt: new Date().toISOString(),
    });
}

function collectMigrationFiles(srcRoot, destRoot, relFolder) {
    const files = [];
    const dirsToEnsure = [destRoot];
    const walk = (curSrc, curDest) => {
        let entries;
        try {
            entries = fs.readdirSync(curSrc, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (MIGRATION_TRANSIENT_CACHE_DIRS.has(entry.name)) continue;
            const srcPath = path.join(curSrc, entry.name);
            const destPath = path.join(curDest, entry.name);
            if (entry.isDirectory()) {
                dirsToEnsure.push(destPath);
                walk(srcPath, destPath);
            } else if (entry.isFile()) {
                try {
                    const stat = fs.statSync(srcPath);
                    files.push({ srcPath, destPath, relFolder, name: entry.name, size: stat.size });
                } catch {
                    // Skip vanished or unreadable file
                }
            }
        }
    };
    walk(srcRoot, destRoot);
    return { files, dirsToEnsure };
}

async function copyFileStreamingWithProgress(srcPath, destPath, onBytes) {
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    const tmpPath = createUniqueTempPath(destPath);
    const tap = new Transform({
        transform(chunk, _encoding, callback) {
            onBytes(chunk.length);
            callback(null, chunk);
        },
    });
    try {
        await pipeline(
            fs.createReadStream(srcPath, { highWaterMark: 1024 * 1024 }),
            tap,
            fs.createWriteStream(tmpPath, { highWaterMark: 1024 * 1024 }),
        );
        try {
            await fs.promises.rename(tmpPath, destPath);
        } catch (error) {
            if (!isWindowsRenameRetryableError(error)) throw error;
            await fs.promises.copyFile(tmpPath, destPath);
        }
    } finally {
        try {
            if (fs.existsSync(tmpPath)) await fs.promises.unlink(tmpPath);
        } catch {
            // Ignore leftover temp cleanup error
        }
    }
}

async function migrateDataDirAsync(sourceDir, targetDir, options = {}) {
    const onProgress = typeof options?.onProgress === "function" ? options.onProgress : null;
    if (!sourceDir || !targetDir) {
        return { migrated: false, copiedFiles: 0, totalFiles: 0, copiedBytes: 0, totalBytes: 0 };
    }
    const resolvedSource = path.resolve(sourceDir);
    const resolvedTarget = ensureDir(path.resolve(targetDir));
    if (!fs.existsSync(resolvedSource)) {
        return { migrated: false, copiedFiles: 0, totalFiles: 0, copiedBytes: 0, totalBytes: 0 };
    }

    const sourceLower = resolvedSource.toLowerCase();
    const targetLower = resolvedTarget.toLowerCase();
    if (sourceLower === targetLower) {
        return { migrated: false, copiedFiles: 0, totalFiles: 0, copiedBytes: 0, totalBytes: 0 };
    }
    if (targetLower.startsWith(sourceLower + path.sep) || sourceLower.startsWith(targetLower + path.sep)) {
        return { migrated: false, copiedFiles: 0, totalFiles: 0, copiedBytes: 0, totalBytes: 0 };
    }

    const markerPath = path.join(resolvedTarget, ".qiguang-migrating.json");
    const isResuming = fs.existsSync(markerPath);
    if (!isResuming && isTargetDataDirNonEmpty(resolvedTarget)) {
        return { migrated: false, skippedReason: "target_not_empty", copiedFiles: 0, totalFiles: 0, copiedBytes: 0, totalBytes: 0 };
    }

    writeJsonSafe(markerPath, {
        sourceDir: resolvedSource,
        startedAt: new Date().toISOString(),
    });

    const foldersToCopy = [
        "config",
        "projects",
        "media",
        "state",
        "assistant",
        "agent-exports",
        path.join("browser-storage", "IndexedDB"),
        path.join("browser-storage", "Local Storage"),
    ];

    const allFiles = [];
    const allDirs = [];
    for (const rel of foldersToCopy) {
        const src = path.join(resolvedSource, rel);
        const dest = path.join(resolvedTarget, rel);
        if (!fs.existsSync(src)) continue;
        const collected = collectMigrationFiles(src, dest, rel);
        allDirs.push(...collected.dirsToEnsure);
        allFiles.push(...collected.files);
    }

    for (const dirPath of allDirs) {
        await fs.promises.mkdir(dirPath, { recursive: true });
    }

    const totalFiles = allFiles.length;
    const totalBytes = allFiles.reduce((sum, item) => sum + item.size, 0);
    let copiedFiles = 0;
    let failedFiles = 0;
    let copiedBytes = 0;
    let lastEmitAt = 0;

    const emitProgress = (currentFile, force = false) => {
        if (!onProgress) return;
        const now = Date.now();
        if (!force && now - lastEmitAt < 60) return;
        lastEmitAt = now;
        onProgress({
            phase: "copying",
            copiedFiles,
            totalFiles,
            copiedBytes: Math.min(copiedBytes, totalBytes),
            totalBytes,
            currentFile,
        });
    };

    emitProgress("", true);

    for (let i = 0; i < allFiles.length; i += 1) {
        const file = allFiles[i];
        try {
            if (isResuming && file.relFolder !== "config" && fs.existsSync(file.destPath)) {
                const existingStat = await fs.promises.stat(file.destPath).catch(() => null);
                if (existingStat && existingStat.isFile() && existingStat.size === file.size) {
                    copiedBytes += file.size;
                    copiedFiles += 1;
                    emitProgress(file.name);
                    continue;
                }
            }

            if (file.size > 256 * 1024) {
                await copyFileStreamingWithProgress(file.srcPath, file.destPath, (delta) => {
                    copiedBytes += delta;
                    emitProgress(file.name);
                });
            } else {
                await fs.promises.mkdir(path.dirname(file.destPath), { recursive: true });
                await fs.promises.copyFile(file.srcPath, file.destPath);
                copiedBytes += file.size;
            }
            copiedFiles += 1;
            emitProgress(file.name);
        } catch {
            failedFiles += 1;
        }

        if (i % 25 === 24) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    }

    if (failedFiles === 0) {
        try {
            if (fs.existsSync(markerPath)) await fs.promises.unlink(markerPath);
        } catch {
            // Ignore marker removal failure
        }
    }

    emitProgress("", true);
    return {
        migrated: copiedFiles > 0,
        copiedFiles,
        failedFiles,
        totalFiles,
        copiedBytes,
        totalBytes,
    };
}

function migrateDataDirOnStartup(sourceDir, targetDir) {
    if (!sourceDir || !targetDir) return false;
    const resolvedSource = path.resolve(sourceDir);
    const resolvedTarget = ensureDir(path.resolve(targetDir));
    if (!fs.existsSync(resolvedSource)) return false;

    const sourceLower = resolvedSource.toLowerCase();
    const targetLower = resolvedTarget.toLowerCase();
    if (sourceLower === targetLower) return false;
    if (targetLower.startsWith(sourceLower + path.sep) || sourceLower.startsWith(targetLower + path.sep)) {
        return false;
    }

    if (isTargetDataDirNonEmpty(resolvedTarget)) {
        return false;
    }

    const foldersToCopy = [
        "config",
        "projects",
        "media",
        "state",
        "assistant",
        "agent-exports",
        path.join("browser-storage", "IndexedDB"),
        path.join("browser-storage", "Local Storage"),
    ];

    let copiedAny = false;
    for (const rel of foldersToCopy) {
        const src = path.join(resolvedSource, rel);
        const dest = path.join(resolvedTarget, rel);
        if (fs.existsSync(src)) {
            copyDirRecursive(src, dest);
            copiedAny = true;
        }
    }
    return copiedAny;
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
    const mediaDir = ensureDir(path.join(dataDir, "media"));
    const stateDir = ensureDir(path.join(dataDir, "state"));
    const assistantDir = ensureDir(path.join(dataDir, "assistant"));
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
    } else if (fs.existsSync(updateFile) && fs.existsSync(defaultUpdateSource)) {
        const existing = readJsonSafe(updateFile, {});
        const defaults = readJsonSafe(defaultUpdateSource, {});
        if (existing && typeof existing === "object" && defaults && typeof defaults === "object") {
            let changed = false;
            const next = { ...existing };
            if (!String(next.githubRepo || "").trim() && String(defaults.githubRepo || "").trim()) {
                next.githubRepo = String(defaults.githubRepo).trim();
                changed = true;
            }
            if (!String(next.fallbackNotice || "").trim() && String(defaults.fallbackNotice || "").trim()) {
                next.fallbackNotice = String(defaults.fallbackNotice).trim();
                changed = true;
            }
            if (!String(next.fallbackDownloadUrl || "").trim() && String(defaults.fallbackDownloadUrl || "").trim()) {
                next.fallbackDownloadUrl = String(defaults.fallbackDownloadUrl).trim();
                changed = true;
            }
            if (changed) {
                writeJsonSafe(updateFile, next);
            }
        }
    }

    const agentMcpFile = path.join(configDir, "agent-mcp.json");
    const userPreferencesFile = path.join(configDir, "user-preferences.json");

    return {
        configDir,
        projectsDir,
        mediaDir,
        stateDir,
        assistantDir,
        agentExportsDir,
        channelsFile,
        updateFile,
        agentMcpFile,
        userPreferencesFile,
    };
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

module.exports = {
    resolveDataDir,
    saveCustomDataDirPointer,
    readPendingDataDirMigration,
    clearPendingDataDirMigration,
    detectLegacyPortableMigration,
    migrateDataDirAsync,
    migrateDataDirOnStartup,
    getBundledResourceDir,
    ensureInitialConfigFiles,
    installAgentSkillFiles,
};
