import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const {
    detectLegacyPortableMigration,
    migrateDataDirOnStartup,
    readSavedProjectsFromDir,
    resolveDataDir,
    saveCustomDataDirPointer,
    writeJsonSafe,
    writeJsonSafeAsync,
} = require(path.resolve("electron/config-storage.cjs"));

async function bundleCanvasStore() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-canvas-store-"));
    const outFile = path.join(tmpDir, "store.cjs");
    await esbuild.build({
        entryPoints: [path.resolve("web/src/stores/canvas/use-canvas-store.ts")],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        alias: {
            "@": path.resolve("web/src"),
            "#canvas-database-scope": path.resolve("web/src/lib/canvas-database-scope.ts"),
            "#platform-api-url": path.resolve("web/src/services/api/platform-api-url.ts"),
        },
        define: {
            __APP_VERSION__: '"v1.0.0"',
            __APP_RELEASES__: "[]",
        },
    });
    return {
        load: () => require(outFile),
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

test("writeJsonSafe 与 writeJsonSafeAsync 并发写入安全且不残留临时文件", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-write-safe-"));
    try {
        const syncTarget = path.join(tmpDir, "sync.json");
        writeJsonSafe(syncTarget, { ok: true, n: 1 });
        assert.deepEqual(JSON.parse(fs.readFileSync(syncTarget, "utf8")), { ok: true, n: 1 });

        const asyncTarget = path.join(tmpDir, "async.json");
        await Promise.all(
            Array.from({ length: 12 }, (_, idx) => writeJsonSafeAsync(asyncTarget, { seq: idx + 1 })),
        );
        const parsed = JSON.parse(fs.readFileSync(asyncTarget, "utf8"));
        assert.equal(parsed.seq, 12);

        const leftoverTmp = fs.readdirSync(tmpDir).filter((name) => name.endsWith(".tmp"));
        assert.equal(leftoverTmp.length, 0);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("readSavedProjectsFromDir 读取有效备份并按更新时间倒序排列", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-projects-dir-"));
    try {
        writeJsonSafe(path.join(tmpDir, "p1.json"), {
            id: "p1",
            title: "旧画布",
            updatedAt: "2026-01-01T00:00:00.000Z",
            nodes: [],
            connections: [],
        });
        writeJsonSafe(path.join(tmpDir, "p2.json"), {
            id: "p2",
            title: "新画布",
            updatedAt: "2026-02-01T00:00:00.000Z",
            nodes: [],
            connections: [],
        });
        fs.writeFileSync(path.join(tmpDir, "broken.json"), "{bad json", "utf8");
        fs.writeFileSync(path.join(tmpDir, "p3.json.tmp"), '{"id":"p3"}', "utf8");

        const loaded = readSavedProjectsFromDir(tmpDir);
        assert.equal(loaded.length, 2);
        assert.deepEqual(loaded.map((item) => item.id), ["p2", "p1"]);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("更改保存目录后重启自动迁移数据与配置，跳过缓存且不覆盖已有目标数据", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-migrate-"));
    const appDataDir = path.join(tmpRoot, "appData");
    const oldDir = path.join(tmpRoot, "old-data");
    const newDir = path.join(tmpRoot, "new-data");
    const secondSource = path.join(tmpRoot, "second-source");

    try {
        fs.mkdirSync(path.join(oldDir, "config"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "projects"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "media"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "state"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "assistant"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "agent-exports"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "browser-storage", "IndexedDB"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "browser-storage", "Local Storage"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "browser-storage", "GPUCache"), { recursive: true });
        fs.mkdirSync(path.join(oldDir, "browser-storage", "Cache"), { recursive: true });

        fs.writeFileSync(path.join(oldDir, "config", "channels-config.json"), '{"channels":[]}', "utf8");
        fs.writeFileSync(path.join(oldDir, "projects", "proj-1.json"), '{"id":"proj-1"}', "utf8");
        fs.writeFileSync(path.join(oldDir, "media", "image_demo_1234.png"), "pngdata", "utf8");
        fs.writeFileSync(path.join(oldDir, "state", "generation-history.json"), '{"version":1}', "utf8");
        fs.writeFileSync(path.join(oldDir, "assistant", "session_1234.json"), '{"schemaVersion":1}', "utf8");
        fs.writeFileSync(path.join(oldDir, "agent-exports", "demo.png"), "png", "utf8");
        fs.writeFileSync(path.join(oldDir, "browser-storage", "IndexedDB", "000001.log"), "idb", "utf8");
        fs.writeFileSync(path.join(oldDir, "browser-storage", "Local Storage", "000001.log"), "ls", "utf8");
        fs.writeFileSync(path.join(oldDir, "browser-storage", "GPUCache", "data_0"), "gpu", "utf8");
        fs.writeFileSync(path.join(oldDir, "browser-storage", "Cache", "c_0"), "cache", "utf8");

        saveCustomDataDirPointer(appDataDir, newDir, oldDir);
        const resolved = resolveDataDir({
            appDataDir,
            documentsDir: oldDir,
            execPath: "C:\\Program Files\\qiguang\\栖光画境.exe",
            isPackaged: true,
        });

        assert.equal(resolved, path.resolve(newDir));
        assert.equal(fs.existsSync(path.join(newDir, "config", "channels-config.json")), true);
        assert.equal(fs.existsSync(path.join(newDir, "projects", "proj-1.json")), true);
        assert.equal(fs.existsSync(path.join(newDir, "media", "image_demo_1234.png")), true);
        assert.equal(fs.existsSync(path.join(newDir, "state", "generation-history.json")), true);
        assert.equal(fs.existsSync(path.join(newDir, "assistant", "session_1234.json")), true);
        assert.equal(fs.existsSync(path.join(newDir, "agent-exports", "demo.png")), true);
        assert.equal(fs.existsSync(path.join(newDir, "browser-storage", "IndexedDB", "000001.log")), true);
        assert.equal(fs.existsSync(path.join(newDir, "browser-storage", "Local Storage", "000001.log")), true);
        assert.equal(fs.existsSync(path.join(newDir, "browser-storage", "GPUCache")), false);
        assert.equal(fs.existsSync(path.join(newDir, "browser-storage", "Cache")), false);
        assert.equal(fs.existsSync(path.join(oldDir, "projects", "proj-1.json")), true);

        const pointer = JSON.parse(
            fs.readFileSync(path.join(appDataDir, "qiguang-huajing-desktop", "storage-location.json"), "utf8"),
        );
        assert.equal(pointer.migrateFromDir, undefined);

        fs.mkdirSync(path.join(secondSource, "projects"), { recursive: true });
        fs.writeFileSync(path.join(secondSource, "projects", "proj-1.json"), '{"id":"overwrite"}', "utf8");
        const migratedAgain = migrateDataDirOnStartup(secondSource, newDir);
        assert.equal(migratedAgain, false);
        assert.equal(fs.readFileSync(path.join(newDir, "projects", "proj-1.json"), "utf8"), '{"id":"proj-1"}');
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test("更新或重装软件目录后数据目录稳定指向文档目录，显式 portable.flag 才启用绿色版目录且自动找回旧版同级 data", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-update-persist-"));
    try {
        const appDataDir = path.join(tmpRoot, "AppData");
        const documentsDir = path.join(tmpRoot, "Documents");
        const installV1 = path.join(tmpRoot, "ProgramV1");
        const installV2 = path.join(tmpRoot, "ProgramV2");
        fs.mkdirSync(installV1, { recursive: true });
        fs.mkdirSync(installV2, { recursive: true });

        const dirV1 = resolveDataDir({
            appDataDir,
            documentsDir,
            execPath: path.join(installV1, "栖光画境.exe"),
            isPackaged: true,
        });
        const dirV2 = resolveDataDir({
            appDataDir,
            documentsDir,
            execPath: path.join(installV2, "栖光画境.exe"),
            isPackaged: true,
        });

        const expectedStable = path.resolve(path.join(documentsDir, "栖光画境数据"));
        assert.equal(dirV1, expectedStable);
        assert.equal(dirV2, expectedStable);

        // Simulate legacy data left inside installV2\data while stable Documents dir has no projects yet
        const legacyData = path.join(installV2, "data");
        fs.mkdirSync(path.join(legacyData, "projects"), { recursive: true });
        fs.writeFileSync(path.join(legacyData, "projects", "old.json"), '{"id":"old"}', "utf8");
        const rescue = detectLegacyPortableMigration({
            appDataDir,
            dataDir: dirV2,
            execPath: path.join(installV2, "栖光画境.exe"),
            isPackaged: true,
        });
        assert.ok(rescue);
        assert.equal(rescue.sourceDir, path.resolve(legacyData));
        assert.equal(rescue.targetDir, dirV2);
        assert.equal(rescue.isLegacyRescue, true);

        // Once stable dir has projects, legacy rescue must not override
        fs.mkdirSync(path.join(dirV2, "projects"), { recursive: true });
        fs.writeFileSync(path.join(dirV2, "projects", "existing.json"), '{"id":"existing"}', "utf8");
        assert.equal(
            detectLegacyPortableMigration({
                appDataDir,
                dataDir: dirV2,
                execPath: path.join(installV2, "栖光画境.exe"),
                isPackaged: true,
            }),
            null,
        );

        // Explicit portable.flag activates <execDir>\data
        const portableDir = path.join(tmpRoot, "PortableUSB");
        fs.mkdirSync(portableDir, { recursive: true });
        fs.writeFileSync(path.join(portableDir, "portable.flag"), "", "utf8");
        const resolvedPortable = resolveDataDir({
            appDataDir,
            documentsDir,
            execPath: path.join(portableDir, "栖光画境.exe"),
            isPackaged: true,
        });
        assert.equal(resolvedPortable, path.resolve(path.join(portableDir, "data")));
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test("createCanvasStorePersistenceOwner 正确更新本地保存状态并镜像备份与删除", async () => {
    const savedBackups = [];
    const deletedBackups = [];
    const prevWindow = globalThis.window;
    const prevLocalStorage = globalThis.localStorage;
    const lsMap = new Map();

    Object.defineProperty(globalThis, "localStorage", {
        value: {
            getItem: (k) => (lsMap.has(String(k)) ? lsMap.get(String(k)) : null),
            setItem: (k, v) => lsMap.set(String(k), String(v)),
            removeItem: (k) => lsMap.delete(String(k)),
            clear: () => lsMap.clear(),
        },
        configurable: true,
        writable: true,
    });
    Object.defineProperty(globalThis, "window", {
        value: {
            desktopApi: {
                isDesktop: true,
                saveProjectBackupJson: async (project) => {
                    savedBackups.push(project.id);
                    return { ok: true };
                },
                deleteProjectBackupJson: async (projectId) => {
                    deletedBackups.push(projectId);
                    return { ok: true };
                },
            },
            dispatchEvent: () => true,
        },
        configurable: true,
        writable: true,
    });

    const bundled = await bundleCanvasStore();
    try {
        const { createCanvasStorePersistenceOwner, useCanvasLocalSaveStatus } = bundled.load();
        const storageMap = new Map();
        const memStorage = {
            getItem: async (name) => (storageMap.has(name) ? storageMap.get(name) : null),
            setItem: async (name, value) => {
                storageMap.set(name, value);
            },
            removeItem: async (name) => {
                storageMap.delete(name);
            },
        };
        const locks = { request: async (_name, cb) => cb() };
        const owner = createCanvasStorePersistenceOwner(memStorage, locks);

        const project = {
            id: "proj-test-1",
            title: "测试画布",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            nodes: [],
            connections: [],
            chatSessions: [],
            activeChatId: null,
            backgroundMode: "dots",
            showImageInfo: false,
            viewport: { x: 0, y: 0, k: 1 },
            recentEditedNodeIds: [],
        };

        owner.upsertProject(project, true);
        owner.storage.setItem("infinite-canvas:canvas_store", {
            state: { projects: [project], deletedProjects: [] },
            version: 1,
        });
        assert.equal(useCanvasLocalSaveStatus.getState().pendingProjects[project.id], true);

        await owner.flushNow(project.id);
        assert.equal(useCanvasLocalSaveStatus.getState().pendingProjects[project.id], undefined);
        assert.ok((useCanvasLocalSaveStatus.getState().lastSavedAt[project.id] || 0) > 0);
        assert.deepEqual(savedBackups, ["proj-test-1"]);

        owner.deleteProject({ id: project.id, deletedAt: "2026-01-02T00:00:00.000Z" }, project);
        owner.storage.setItem("infinite-canvas:canvas_store", {
            state: { projects: [], deletedProjects: [{ id: project.id, deletedAt: "2026-01-02T00:00:00.000Z" }] },
            version: 1,
        });
        assert.equal(useCanvasLocalSaveStatus.getState().pendingProjects[project.id], true);

        await owner.flushNow(project.id);
        assert.equal(useCanvasLocalSaveStatus.getState().pendingProjects[project.id], undefined);
        assert.deepEqual(deletedBackups, ["proj-test-1"]);
    } finally {
        bundled.cleanup();
        if (prevWindow === undefined) delete globalThis.window;
        else Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
        if (prevLocalStorage === undefined) delete globalThis.localStorage;
        else Object.defineProperty(globalThis, "localStorage", { value: prevLocalStorage, configurable: true, writable: true });
    }
});
