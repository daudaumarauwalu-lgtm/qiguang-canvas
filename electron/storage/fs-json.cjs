const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const pendingWrites = new Map();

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

function createUniqueTempPath(filePath) {
    return `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
}

function isWindowsRenameRetryableError(error) {
    return Boolean(error && (error.code === "EPERM" || error.code === "EACCES" || error.code === "EBUSY"));
}

async function moveTempFileAtomically(tmpPath, destPath) {
    try {
        await fs.promises.rename(tmpPath, destPath);
    } catch (error) {
        if (!isWindowsRenameRetryableError(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 30));
        try {
            await fs.promises.rename(tmpPath, destPath);
        } catch (retryError) {
            if (!isWindowsRenameRetryableError(retryError)) throw retryError;
            await fs.promises.copyFile(tmpPath, destPath);
        }
    }
}

function writeJsonSafe(filePath, data) {
    ensureDir(path.dirname(filePath));
    const tmp = createUniqueTempPath(filePath);
    const content = JSON.stringify(data, null, 2) + "\n";
    try {
        fs.writeFileSync(tmp, content, "utf8");
        try {
            fs.renameSync(tmp, filePath);
        } catch (error) {
            if (!isWindowsRenameRetryableError(error)) throw error;
            fs.copyFileSync(tmp, filePath);
        }
    } finally {
        try {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch {
            // Ignore cleanup failure for leftover temp file
        }
    }
}

function writeJsonSafeAsync(filePath, data) {
    const resolved = path.resolve(filePath);
    const previous = pendingWrites.get(resolved) || Promise.resolve();
    const next = previous
        .catch(() => {})
        .then(async () => {
            await fs.promises.mkdir(path.dirname(resolved), { recursive: true });
            const tmp = createUniqueTempPath(resolved);
            const content = JSON.stringify(data, null, 2) + "\n";
            try {
                await fs.promises.writeFile(tmp, content, "utf8");
                await moveTempFileAtomically(tmp, resolved);
            } finally {
                try {
                    await fs.promises.unlink(tmp);
                } catch {
                    // Ignore if already renamed or removed
                }
            }
        });
    const tracked = next.finally(() => {
        if (pendingWrites.get(resolved) === tracked) {
            pendingWrites.delete(resolved);
        }
    });
    pendingWrites.set(resolved, tracked);
    return tracked;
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

function isValidSavedProject(parsed) {
    return Boolean(
        parsed
        && typeof parsed === "object"
        && typeof parsed.id === "string"
        && parsed.id.trim()
        && Array.isArray(parsed.nodes)
        && Array.isArray(parsed.connections)
    );
}

function sortSavedProjects(results) {
    return results.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

function readSavedProjectsFromDir(projectsDir) {
    if (!projectsDir || !fs.existsSync(projectsDir)) return [];
    const results = [];
    for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith(".json") || entry.name.endsWith(".tmp")) continue;
        const parsed = readJsonSafe(path.join(projectsDir, entry.name));
        if (isValidSavedProject(parsed)) {
            results.push(parsed);
        }
    }
    return sortSavedProjects(results);
}

async function readSavedProjectsFromDirAsync(projectsDir) {
    if (!projectsDir) return [];
    let entries;
    try {
        entries = await fs.promises.readdir(projectsDir, { withFileTypes: true });
    } catch {
        return [];
    }
    const candidates = entries.filter(
        (entry) => entry.isFile() && entry.name.endsWith(".json") && !entry.name.endsWith(".tmp"),
    );
    const parsedItems = await Promise.all(
        candidates.map(async (entry) => {
            try {
                const raw = await fs.promises.readFile(path.join(projectsDir, entry.name), "utf8");
                const parsed = JSON.parse(raw);
                return isValidSavedProject(parsed) ? parsed : null;
            } catch {
                return null;
            }
        }),
    );
    return sortSavedProjects(parsedItems.filter(Boolean));
}

function sanitizeStateFileName(name) {
    const clean = String(name || "").trim().replace(/\.json$/i, "");
    if (!clean || !/^[a-zA-Z0-9._-]+$/.test(clean) || clean.includes("..")) {
        throw new Error(`无效的状态文件名：${name}`);
    }
    return `${clean}.json`;
}

function readStateJson(stateDir, name) {
    const fileName = sanitizeStateFileName(name);
    return readJsonSafe(path.join(stateDir, fileName), null);
}

async function writeStateJson(stateDir, name, data) {
    const fileName = sanitizeStateFileName(name);
    const target = path.join(stateDir, fileName);
    await writeJsonSafeAsync(target, data);
    return { ok: true, filePath: target };
}

function isUnsafeExportDirectory(targetDir, forbiddenRoots) {
    const resolvedTarget = path.resolve(targetDir).toLowerCase();
    for (const root of forbiddenRoots || []) {
        if (!root) continue;
        const resolvedRoot = path.resolve(root).toLowerCase();
        if (resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
            return true;
        }
    }
    return false;
}

module.exports = {
    ensureDir,
    readJsonSafe,
    createUniqueTempPath,
    isWindowsRenameRetryableError,
    moveTempFileAtomically,
    writeJsonSafe,
    writeJsonSafeAsync,
    copyDirRecursive,
    readSavedProjectsFromDir,
    readSavedProjectsFromDirAsync,
    readStateJson,
    writeStateJson,
    isUnsafeExportDirectory,
};
