import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const {
    isUnsafeExportDirectory,
    readSavedProjectsFromDirAsync,
    writeJsonSafe,
} = require(path.resolve("electron/config-storage.cjs"));

async function bundleTsEntry(entryRelativePath, extraExternal = []) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-refactor-reg-"));
    const outFile = path.join(tmpDir, "bundle.cjs");
    await esbuild.build({
        entryPoints: [path.resolve(entryRelativePath)],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        external: extraExternal,
        alias: {
            "@": path.resolve("web/src"),
            "#canvas-database-scope": path.resolve("web/src/lib/canvas-database-scope.ts"),
            "@dagrejs/dagre": path.resolve("web/node_modules/@dagrejs/dagre"),
            zustand: path.resolve("web/node_modules/zustand"),
            nanoid: path.resolve("web/node_modules/nanoid"),
        },
        define: {
            __APP_VERSION__: '"v1.0.2"',
            __APP_RELEASES__: "[]",
        },
    });
    return {
        outFile,
        load: () => require(outFile),
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

test("回归 1：per-project-v2 布局下启动恢复不会误判覆盖已有画布，且首次种子备份能逐项目落盘", async () => {
    const memStores = new Map();
    const getStoreMap = (storeName) => {
        if (!memStores.has(storeName)) memStores.set(storeName, new Map());
        return memStores.get(storeName);
    };
    const fakeLocalforage = {
        createInstance: ({ storeName }) => {
            const map = getStoreMap(storeName);
            return {
                ready: async () => undefined,
                getItem: async (key) => (map.has(key) ? map.get(key) : null),
                setItem: async (key, val) => {
                    map.set(key, val);
                    return val;
                },
                iterate: async (fn) => {
                    for (const [k, v] of map.entries()) fn(v, k);
                },
            };
        },
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-mirror-v2-"));
    const stubLocalforageFile = path.join(tmpDir, "stub-localforage.cjs");
    fs.writeFileSync(stubLocalforageFile, "module.exports = global.__TEST_LOCALFORAGE__;", "utf8");
    const outFile = path.join(tmpDir, "mirror.cjs");

    await esbuild.build({
        entryPoints: [path.resolve("web/src/services/desktop-state-mirror.ts")],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        alias: {
            "@": path.resolve("web/src"),
            "#canvas-database-scope": path.resolve("web/src/lib/canvas-database-scope.ts"),
            localforage: stubLocalforageFile,
        },
    });

    const prevWindow = global.window;
    global.__TEST_LOCALFORAGE__ = fakeLocalforage;
    try {
        const savedBackupsOnDisk = new Map();
        const stateFilesOnDisk = new Map();
        const localStorageMap = new Map();

        global.window = {
            localStorage: {
                get length() {
                    return localStorageMap.size;
                },
                key: (i) => Array.from(localStorageMap.keys())[i] ?? null,
                getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
                setItem: (k, v) => localStorageMap.set(k, String(v)),
                removeItem: (k) => localStorageMap.delete(k),
                clear: () => localStorageMap.clear(),
            },
            desktopApi: {
                isDesktop: true,
                getRuntimeInfo: () => ({ initialPreferences: {} }),
                readUserPreferences: async () => ({}),
                writeUserPreferences: async () => ({ ok: true }),
                readStateJson: async (name) => stateFilesOnDisk.get(name) ?? null,
                writeStateJson: async (name, data) => {
                    stateFilesOnDisk.set(name, data);
                    return { ok: true };
                },
                listProjectBackupJsons: async () => Array.from(savedBackupsOnDisk.values()),
                saveProjectBackupJson: async (proj) => {
                    savedBackupsOnDisk.set(proj.id, proj);
                    return { ok: true };
                },
            },
        };

        const mirror = require(outFile);
        const appState = getStoreMap("app_state");

        // Case A: Empty IndexedDB restores disk backups directly into per-project-v2 layout
        savedBackupsOnDisk.set("proj-disk-1", {
            id: "proj-disk-1",
            title: "磁盘恢复项目",
            nodes: [{ id: "n1" }],
            connections: [],
        });
        await mirror.restoreDesktopStateBeforeBoot();

        const restoredManifest = JSON.parse(appState.get("infinite-canvas:canvas_store"));
        assert.equal(restoredManifest.state.storageLayout, "per-project-v2");
        assert.deepEqual(restoredManifest.state.projectIds, ["proj-disk-1"]);
        assert.equal(
            JSON.parse(appState.get("infinite-canvas:canvas_store:project:proj-disk-1")).title,
            "磁盘恢复项目",
        );

        // Case B: Existing per-project-v2 project in IndexedDB is NOT clobbered by stale disk backup on reboot
        appState.set(
            "infinite-canvas:canvas_store",
            JSON.stringify({
                version: 1,
                state: {
                    storageLayout: "per-project-v2",
                    projectIds: ["proj-live-2"],
                    projects: [],
                    deletedProjects: [],
                    projectVersions: { "proj-live-2": 5 },
                },
            }),
        );
        appState.set(
            "infinite-canvas:canvas_store:project:proj-live-2",
            JSON.stringify({
                id: "proj-live-2",
                title: "最新内存落库项目",
                nodes: [{ id: "n-live" }],
                connections: [],
            }),
        );

        await mirror.restoreDesktopStateBeforeBoot();
        const afterSecondBoot = JSON.parse(appState.get("infinite-canvas:canvas_store"));
        assert.deepEqual(afterSecondBoot.state.projectIds, ["proj-live-2"]);

        // Case C: seedMissingDesktopStateFilesFromExistingDb seeds missing per-project-v2 projects to disk
        await mirror.seedMissingDesktopStateFilesFromExistingDb();
        assert.equal(savedBackupsOnDisk.has("proj-live-2"), true);
        assert.equal(savedBackupsOnDisk.get("proj-live-2").title, "最新内存落库项目");
    } finally {
        global.window = prevWindow;
        delete global.__TEST_LOCALFORAGE__;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("回归 2：resetInterruptedGeneration 清理中断的旧生图/生音任务卡死状态，同时保留可恢复视频任务", async () => {
    const prevLocalStorage = global.localStorage;
    if (!global.localStorage) {
        global.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    }
    const bundle = await bundleTsEntry("web/src/lib/canvas/canvas-generation-helpers.ts");
    try {
        const {
            hasResumableAudioTask,
            hasResumableImageTask,
            hasResumableVideoTask,
            resetInterruptedGeneration,
        } = bundle.load();

        const stuckImageNode = {
            id: "img-1",
            type: "image",
            title: "生图节点",
            position: { x: 0, y: 0 },
            width: 300,
            height: 300,
            metadata: {
                status: "loading",
                imageTaskId: "legacy-img-task-99",
                taskReviewRequired: true,
                images: [{ id: "slot-1", status: "loading", content: "" }],
            },
        };
        const stuckAudioNode = {
            id: "aud-1",
            type: "audio",
            title: "音频节点",
            position: { x: 400, y: 0 },
            width: 300,
            height: 160,
            metadata: {
                status: "loading",
                audioTaskId: "legacy-aud-task-88",
            },
        };
        const resumableVideoNode = {
            id: "vid-1",
            type: "video",
            title: "异步视频节点",
            position: { x: 800, y: 0 },
            width: 360,
            height: 240,
            metadata: {
                status: "loading",
                videoTaskId: "local-vid-task-77",
            },
        };

        assert.equal(hasResumableImageTask(stuckImageNode), false);
        assert.equal(hasResumableAudioTask(stuckAudioNode), false);
        assert.equal(hasResumableVideoTask(resumableVideoNode), true);

        const cleaned = resetInterruptedGeneration([stuckImageNode, stuckAudioNode, resumableVideoNode]);
        assert.equal(cleaned[0].metadata.status, "error");
        assert.equal(cleaned[0].metadata.imageTaskId, undefined);
        assert.equal(cleaned[0].metadata.taskReviewRequired, undefined);
        assert.equal(cleaned[0].metadata.images[0].status, "error");
        assert.equal(cleaned[1].metadata.status, "error");
        assert.equal(cleaned[1].metadata.audioTaskId, undefined);
        assert.equal(cleaned[2].metadata.status, "loading");
        assert.equal(cleaned[2].metadata.videoTaskId, "local-vid-task-77");
    } finally {
        global.localStorage = prevLocalStorage;
        bundle.cleanup();
    }
});

test("回归 3：异步读取项目目录与导出目录安全边界校验，且已移除任意本地文件读取 IPC", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-async-safe-"));
    try {
        const projectsDir = path.join(tmpDir, "projects");
        const configDir = path.join(tmpDir, "config");
        const safeExportDir = path.join(tmpDir, "agent-exports");
        fs.mkdirSync(projectsDir, { recursive: true });
        fs.mkdirSync(configDir, { recursive: true });

        writeJsonSafe(path.join(projectsDir, "a.json"), {
            id: "a",
            title: "较早项目",
            updatedAt: "2026-03-01T00:00:00.000Z",
            nodes: [],
            connections: [],
        });
        writeJsonSafe(path.join(projectsDir, "b.json"), {
            id: "b",
            title: "最新项目",
            updatedAt: "2026-04-01T00:00:00.000Z",
            nodes: [],
            connections: [],
        });
        fs.writeFileSync(path.join(projectsDir, "corrupt.json"), "{broken", "utf8");

        const projects = await readSavedProjectsFromDirAsync(projectsDir);
        assert.deepEqual(projects.map((p) => p.id), ["b", "a"]);

        // Export boundary checks
        assert.equal(isUnsafeExportDirectory(configDir, [configDir, projectsDir]), true);
        assert.equal(isUnsafeExportDirectory(path.join(configDir, "nested"), [configDir, projectsDir]), true);
        assert.equal(isUnsafeExportDirectory(safeExportDir, [configDir, projectsDir]), false);

        // Ensure arbitrary local file read IPC & dead assistant IPC were completely removed
        const preloadSrc = fs.readFileSync(path.resolve("electron/preload.cjs"), "utf8");
        const ipcSrc = fs.readFileSync(path.resolve("electron/main/ipc-handlers.cjs"), "utf8");
        assert.equal(preloadSrc.includes("readLocalMediaFile"), false);
        assert.equal(ipcSrc.includes("read-local-media"), false);
        assert.equal(preloadSrc.includes("assistant"), false);
        assert.equal(ipcSrc.includes("assistant"), false);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("回归 4：Dagre 菱形多分支 DAG 自动排版保持严格从左到右拓扑列且零重叠", async () => {
    const bundle = await bundleTsEntry("web/src/lib/canvas/canvas-agent-layout.ts");
    try {
        const { buildAgentWorkflowOps } = bundle.load();
        const emptySnapshot = {
            projectId: "p-dag",
            title: "DAG 测试",
            nodes: [],
            connections: [],
            selectedNodeIds: [],
            viewport: { x: 0, y: 0, k: 1 },
        };

        const built = buildAgentWorkflowOps(emptySnapshot, {
            gap: 48,
            nodes: [
                { key: "root", nodeType: "text", title: "总剧本", content: "开场设定" },
                { key: "charA", nodeType: "image", title: "角色A设定图", prompt: "主角造型", fromKeys: ["root"] },
                { key: "sceneB", nodeType: "image", title: "场景B设定图", prompt: "古风庭院", fromKeys: ["root"] },
                { key: "finalVideo", nodeType: "video", title: "合成镜头", prompt: "角色走入庭院", fromKeys: ["charA", "sceneB"] },
            ],
        });

        assert.equal(built.createdNodes.length, 4);
        assert.equal(built.createdConnections.length, 4);
        const byKey = new Map(built.createdNodes.map((n) => [n.key, n]));
        const root = byKey.get("root");
        const charA = byKey.get("charA");
        const sceneB = byKey.get("sceneB");
        const finalVideo = byKey.get("finalVideo");

        // Strict left-to-right rank progression
        assert.ok(root.position.x < charA.position.x);
        assert.equal(charA.position.x, sceneB.position.x);
        assert.ok(charA.position.x < finalVideo.position.x);

        // Zero vertical overlap between sibling rank nodes charA & sceneB
        const [topNode, bottomNode] = charA.position.y <= sceneB.position.y ? [charA, sceneB] : [sceneB, charA];
        assert.ok(topNode.position.y + topNode.height < bottomNode.position.y);
    } finally {
        bundle.cleanup();
    }
});

test("回归 5：框选多节点批量连线手柄采用统一拖拽链路、保留安全热区且不被节点遮挡", async () => {
    const toolbarSrc = fs.readFileSync(path.resolve("web/src/components/canvas/canvas-selection-toolbar.tsx"), "utf8");
    const dragHookSrc = fs.readFileSync(path.resolve("web/src/pages/canvas/hooks/use-canvas-drag-and-selection.ts"), "utf8");
    const projectSrc = fs.readFileSync(path.resolve("web/src/pages/canvas/project.tsx"), "utf8");

    // 1. 不得在立即卸载的按钮上调用 setPointerCapture，且桌面端与单节点一致走 onMouseDown
    assert.equal(toolbarSrc.includes("setPointerCapture"), false);
    assert.match(toolbarSrc, /onMouseDown=\{\(event\)\s*=>\s*\{[\s\S]*?onBatchConnectStart\?\.\(/);
    assert.match(toolbarSrc, /if\s*\(event\.pointerType\s*!==\s*"touch"\s*\|\|\s*!isPrimaryConnectionButton\(event\.button\)\)\s*return;/);

    // 2. 拖拽链路彻底清理旧的 batch 特殊分叉，单节点与多选共享同一套鼠标/触控连线监听
    assert.equal(dragHookSrc.includes('!batchConnectingRef.current && connectionPointerRef.current?.type !== "touch"'), false);
    assert.equal(dragHookSrc.includes("|| batchConnectingRef.current"), false);
    assert.equal(dragHookSrc.includes("dropTarget.isNearNode && !dropTarget.duplicate"), false);

    // 3. 批量连线拖拽期间挂起单节点 + 手柄，且正在拖出的预览连线层级高于普通/选中节点
    assert.match(projectSrc, /interactionActive=\{isSpatialGestureActive\s*\|\|\s*Boolean\(selectionBox\)\s*\|\|\s*Boolean\(batchConnecting\)\}/);
    assert.match(projectSrc, /zIndex:\s*55[\s\S]*?ActiveBatchConnectionPath/);

    // 4. 校验不同缩放倍率下的热区尺寸：足够好点且不侵占选中节点本体
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-selection-handle-"));
    const stubUiFile = path.join(tmpDir, "stub-ui.cjs");
    fs.writeFileSync(stubUiFile, "module.exports = new Proxy({}, { get: () => () => null });", "utf8");
    const outFile = path.join(tmpDir, "toolbar.cjs");
    try {
        await esbuild.build({
            entryPoints: [path.resolve("web/src/components/canvas/canvas-selection-toolbar.tsx")],
            outfile: outFile,
            bundle: true,
            format: "cjs",
            platform: "node",
            alias: {
                "@": path.resolve("web/src"),
                react: stubUiFile,
                "react/jsx-runtime": stubUiFile,
                "react-dom": stubUiFile,
                "lucide-react": stubUiFile,
                antd: stubUiFile,
                "react-i18next": stubUiFile,
                zustand: path.resolve("web/node_modules/zustand"),
            },
        });
        const {
            getCanvasSelectionConnectionHandleHitSize,
            getCanvasSelectionConnectionHandlePosition,
        } = require(outFile);
        for (const zoom of [0.25, 0.5, 0.97, 1, 2]) {
            const hitSize = getCanvasSelectionConnectionHandleHitSize(zoom);
            const distanceFromNodes = 14 + (11 + 4) * zoom;
            assert.ok(hitSize >= 30, `zoom=${zoom} 热区不应过小，实际=${hitSize}`);
            assert.ok(hitSize / 2 <= distanceFromNodes - 2 + 1e-6, `zoom=${zoom} 热区半径不应覆盖选中节点`);
        }
        assert.equal(getCanvasSelectionConnectionHandleHitSize(0.97), 44);
        const pos = getCanvasSelectionConnectionHandlePosition({ left: 100, top: 200, width: 300, height: 400, zoom: 1 });
        assert.deepEqual(pos, { left: 415, top: 400 });
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
