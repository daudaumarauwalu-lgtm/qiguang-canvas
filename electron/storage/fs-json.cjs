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

function readSavedProjectsFromDir(projectsDir) {
    if (!projectsDir || !fs.existsSync(projectsDir)) return [];
    const results = [];
    for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith(".json") || entry.name.endsWith(".tmp")) continue;
        const parsed = readJsonSafe(path.join(projectsDir, entry.name));
        if (
            parsed
            && typeof parsed === "object"
            && typeof parsed.id === "string"
            && parsed.id.trim()
            && Array.isArray(parsed.nodes)
            && Array.isArray(parsed.connections)
        ) {
            results.push(parsed);
        }
    }
    return results.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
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

function assistantFilePath(assistantDir, key) {
    const cleanKey = String(key || "").trim();
    if (!cleanKey) throw new Error("assistant key 不能为空");
    const hash = crypto.createHash("sha256").update(cleanKey).digest("hex").slice(0, 10);
    const slug = cleanKey
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 48) || "session";
    return path.join(assistantDir, `${slug}_${hash}.json`);
}

function readAssistantState(assistantDir, key) {
    const target = assistantFilePath(assistantDir, key);
    const parsed = readJsonSafe(target, null);
    if (!parsed || typeof parsed !== "object") return null;
    return Object.prototype.hasOwnProperty.call(parsed, "value") ? parsed.value : null;
}

async function writeAssistantState(assistantDir, key, value) {
    const target = assistantFilePath(assistantDir, key);
    if (value === null || value === undefined) {
        try {
            if (fs.existsSync(target)) await fs.promises.unlink(target);
        } catch {}
        return { ok: true, filePath: target };
    }
    await writeJsonSafeAsync(target, {
        schemaVersion: 1,
        key: String(key),
        updatedAt: new Date().toISOString(),
        value,
    });
    return { ok: true, filePath: target };
}

function listAssistantStates(assistantDir) {
    if (!assistantDir || !fs.existsSync(assistantDir)) return [];
    const results = [];
    for (const entry of fs.readdirSync(assistantDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.endsWith(".tmp")) continue;
        const parsed = readJsonSafe(path.join(assistantDir, entry.name), null);
        if (parsed && typeof parsed === "object" && typeof parsed.key === "string" && Object.prototype.hasOwnProperty.call(parsed, "value")) {
            results.push({ key: parsed.key, value: parsed.value });
        }
    }
    return results;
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
    readStateJson,
    writeStateJson,
    readAssistantState,
    writeAssistantState,
    listAssistantStates,
};
