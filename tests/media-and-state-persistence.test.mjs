import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const {
    createMediaRepository,
    handleMediaProtocolRequest,
    readSavedProjectsFromDirAsync,
    readStateJson,
    writeStateJson,
} = require(path.resolve("electron/config-storage.cjs"));

// Valid 1x1 transparent PNG (ends with proper IEND chunk)
const VALID_1X1_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
);

function buildValidMp4Bytes(totalBytes = 4096) {
    const buf = Buffer.alloc(totalBytes);
    // ftyp box
    Buffer.from([
        0x00, 0x00, 0x00, 0x14,
        0x66, 0x74, 0x79, 0x70, // ftyp
        0x69, 0x73, 0x6f, 0x6d, // isom
        0x00, 0x00, 0x02, 0x00,
        0x69, 0x73, 0x6f, 0x6d,
    ]).copy(buf, 0);
    // mdat box
    buf.writeUInt32BE(totalBytes - 20, 20);
    buf.write("mdat", 24, "ascii");
    for (let i = 28; i < totalBytes; i += 1) {
        buf[i] = (i * 13 + 7) & 0xff;
    }
    return buf;
}

async function bundleDesktopMediaAdapters() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-media-bundle-"));
    const entryFile = path.join(tmpDir, "entry.ts");
    const outFile = path.join(tmpDir, "bundle.cjs");

    const imageStoragePath = path.resolve("web/src/services/image-storage.ts").replace(/\\/g, "/");
    const fileStoragePath = path.resolve("web/src/services/file-storage.ts").replace(/\\/g, "/");
    const desktopMediaPath = path.resolve("web/src/services/desktop-media-storage.ts").replace(/\\/g, "/");

    fs.writeFileSync(
        entryFile,
        `
        export * as imageStorage from ${JSON.stringify(imageStoragePath)};
        export * as fileStorage from ${JSON.stringify(fileStoragePath)};
        export * as desktopMedia from ${JSON.stringify(desktopMediaPath)};
        `,
        "utf8",
    );

    // Provide an in-memory localforage stub so Node tests can verify IndexedDB vs disk routing cleanly
    const mockLocalforagePlugin = {
        name: "mock-localforage",
        setup(build) {
            build.onResolve({ filter: /^localforage$/ }, () => ({
                path: "mock-localforage",
                namespace: "mock-lf",
            }));
            build.onLoad({ filter: /.*/, namespace: "mock-lf" }, () => ({
                contents: `
                    const stores = new Map();
                    function getMap(name, storeName) {
                        const key = name + "::" + storeName;
                        if (!stores.has(key)) stores.set(key, new Map());
                        return stores.get(key);
                    }
                    module.exports = {
                        __stores: stores,
                        createInstance({ name, storeName }) {
                            const map = getMap(name || "default", storeName || "default");
                            return {
                                config: (k) => (k === "name" ? name : storeName),
                                ready: async () => undefined,
                                getItem: async (k) => (map.has(k) ? map.get(k) : null),
                                setItem: async (k, v) => { map.set(k, v); return v; },
                                removeItem: async (k) => { map.delete(k); },
                                keys: async () => [...map.keys()],
                                iterate: async (cb) => {
                                    let idx = 0;
                                    for (const [k, v] of map.entries()) {
                                        cb(v, k, ++idx);
                                    }
                                },
                            };
                        },
                    };
                `,
                loader: "js",
            }));
        },
    };

    await esbuild.build({
        entryPoints: [entryFile],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        plugins: [mockLocalforagePlugin],
        alias: {
            "@": path.resolve("web/src"),
            "#canvas-database-scope": path.resolve("web/src/lib/canvas-database-scope.ts"),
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

function runElectronPhase(args, envExtra) {
    const electronBin = require("electron");
    return new Promise((resolve, reject) => {
        const child = spawn(electronBin, [path.resolve("."), ...args], {
            cwd: path.resolve("."),
            env: {
                ...process.env,
                ...envExtra,
                QIGUANG_HIDE_WINDOW: "1",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk.toString();
        });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`Electron phase timed out (${args.join(" ")})\nstdout: ${stdout}\nstderr: ${stderr}`));
        }, 60_000);
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
        });
        child.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
        });
    });
}

test("media repository 原子写入、分块写入、索引自愈与 HTTP Range 分段流式读取", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-media-repo-"));
    const mediaDir = path.join(tmpRoot, "media");
    try {
        const repo = createMediaRepository(mediaDir);

        // 1. Atomic PNG write
        const putRes = await repo.putMedia({
            storageKey: "image:test-png-1",
            bytes: VALID_1X1_PNG,
            mimeType: "image/png",
        });
        assert.equal(putRes.ok, true);
        assert.equal(putRes.fileName.endsWith(".png"), true);
        assert.equal(fs.existsSync(putRes.filePath), true);

        // 2. Chunked MP4 write
        const mp4 = buildValidMp4Bytes(1024);
        const begin = await repo.beginWrite({ storageKey: "video:test-mp4-1", mimeType: "video/mp4" });
        await repo.appendChunk({ uploadId: begin.uploadId, chunk: mp4.subarray(0, 400) });
        await repo.appendChunk({ uploadId: begin.uploadId, chunk: mp4.subarray(400) });
        const commit = await repo.commitWrite({ uploadId: begin.uploadId });
        assert.equal(commit.ok, true);
        assert.equal(commit.fileName.endsWith(".mp4"), true);
        assert.equal(commit.bytes, 1024);

        // 3. Delete media-index.json and verify self-healing lookup
        const indexPath = path.join(mediaDir, "media-index.json");
        assert.equal(fs.existsSync(indexPath), true);
        fs.unlinkSync(indexPath);
        const repoReopened = createMediaRepository(mediaDir);
        const healedStat = repoReopened.statMedia("video:test-mp4-1");
        assert.equal(healedStat.exists, true);
        assert.equal(healedStat.bytes, 1024);
        assert.equal(healedStat.mimeType, "video/mp4");

        // 4. HTTP 200 / HEAD / 206 Range / 416 / 404 protocol responses
        const fullRes = await handleMediaProtocolRequest(
            new Request("qiguang://media/video%3Atest-mp4-1", { method: "GET" }),
            repoReopened,
            "video:test-mp4-1",
        );
        assert.equal(fullRes.status, 200);
        assert.equal(fullRes.headers.get("accept-ranges"), "bytes");
        const fullBuf = Buffer.from(await fullRes.arrayBuffer());
        assert.equal(Buffer.compare(fullBuf, mp4), 0);

        const headRes = await handleMediaProtocolRequest(
            new Request("qiguang://media/video%3Atest-mp4-1", { method: "HEAD" }),
            repoReopened,
            "video:test-mp4-1",
        );
        assert.equal(headRes.status, 200);
        assert.equal(headRes.headers.get("content-length"), "1024");

        const rangeRes = await handleMediaProtocolRequest(
            new Request("qiguang://media/video%3Atest-mp4-1", {
                method: "GET",
                headers: { Range: "bytes=16-79" },
            }),
            repoReopened,
            "video:test-mp4-1",
        );
        assert.equal(rangeRes.status, 206);
        assert.equal(rangeRes.headers.get("content-range"), "bytes 16-79/1024");
        assert.equal(rangeRes.headers.get("content-length"), "64");
        const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
        assert.equal(Buffer.compare(rangeBuf, mp4.subarray(16, 80)), 0);

        const suffixRes = await handleMediaProtocolRequest(
            new Request("qiguang://media/video%3Atest-mp4-1", {
                method: "GET",
                headers: { Range: "bytes=-32" },
            }),
            repoReopened,
            "video:test-mp4-1",
        );
        assert.equal(suffixRes.status, 206);
        assert.equal(suffixRes.headers.get("content-range"), "bytes 992-1023/1024");
        assert.equal(Buffer.compare(Buffer.from(await suffixRes.arrayBuffer()), mp4.subarray(992)), 0);

        const badRangeRes = await handleMediaProtocolRequest(
            new Request("qiguang://media/video%3Atest-mp4-1", {
                method: "GET",
                headers: { Range: "bytes=99999-" },
            }),
            repoReopened,
            "video:test-mp4-1",
        );
        assert.equal(badRangeRes.status, 416);

        const missingRes = await handleMediaProtocolRequest(
            new Request("qiguang://media/video%3Anonexistent", { method: "GET" }),
            repoReopened,
            "video:nonexistent",
        );
        assert.equal(missingRes.status, 404);

        // 5. Delete media removes file & index
        await repoReopened.deleteMedia(["image:test-png-1"]);
        assert.equal(fs.existsSync(putRes.filePath), false);
        assert.equal(repoReopened.statMedia("image:test-png-1").exists, false);

        // 6. State JSON & async project backup listing helpers
        const stateDir = path.join(tmpRoot, "state");
        const projectsDir = path.join(tmpRoot, "projects");
        fs.mkdirSync(projectsDir, { recursive: true });
        fs.writeFileSync(path.join(projectsDir, "p1.json"), JSON.stringify({ id: "p1", title: "画布1", updatedAt: "2026-12-20T00:00:00Z", nodes: [], connections: [] }));
        fs.writeFileSync(path.join(projectsDir, "p2.json"), JSON.stringify({ id: "p2", title: "画布2", updatedAt: "2026-12-21T00:00:00Z", nodes: [], connections: [] }));
        await writeStateJson(stateDir, "prompt-library", { schemaVersion: 1, items: [{ id: "p1", title: "词1" }] });
        assert.deepEqual(readStateJson(stateDir, "prompt-library"), { schemaVersion: 1, items: [{ id: "p1", title: "词1" }] });
        const asyncProjects = await readSavedProjectsFromDirAsync(projectsDir);
        assert.deepEqual(asyncProjects.map((p) => p.id), ["p2", "p1"]);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test("前端 image-storage 与 file-storage 优先落盘普通文件，且支持旧 IndexedDB 兜底读取与静默搬家", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-frontend-media-"));
    const mediaDir = path.join(tmpRoot, "media");
    const repo = createMediaRepository(mediaDir);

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
            setTimeout,
            clearTimeout,
            desktopApi: {
                isDesktop: true,
                getRuntimeInfo: () => ({
                    isDesktop: true,
                    mediaUrlPrefix: "qiguang://media/",
                }),
                writeMediaFile: (payload) => repo.putMedia(payload),
                beginMediaWrite: (payload) => repo.beginWrite(payload),
                appendMediaWriteChunk: (payload) => repo.appendChunk(payload),
                commitMediaWrite: (payload) => repo.commitWrite(payload),
                abortMediaWrite: (payload) => repo.abortWrite(payload),
                readMediaFile: (key) => repo.readMedia(key),
                hasMediaFile: async (key) => repo.statMedia(key),
                listMediaKeys: async () => repo.listKeys(),
                deleteMediaFiles: (keys) => repo.deleteMedia(keys),
            },
        },
        configurable: true,
        writable: true,
    });

    const bundled = await bundleDesktopMediaAdapters();
    try {
        const { imageStorage, fileStorage, desktopMedia } = bundled.load();
        desktopMedia.resetDesktopMediaKeyCacheForTests();

        // 1. New writes go to data/media/ and NOT into IndexedDB image_files / media_files
        const storedImg = await imageStorage.storeImageBlob(new Blob([VALID_1X1_PNG], { type: "image/png" }));
        assert.equal(repo.statMedia(storedImg.storageKey).exists, true);
        assert.equal((await imageStorage.legacyImageFilesStore.keys()).length, 0);

        const mp4 = buildValidMp4Bytes(2048);
        const storedVid = await fileStorage.storeMediaBlob(new Blob([mp4], { type: "video/mp4" }), { prefix: "video" });
        assert.equal(repo.statMedia(storedVid.storageKey).exists, true);
        assert.equal((await fileStorage.legacyMediaFilesStore.keys()).length, 0);

        // 2. Display URLs use qiguang://media/... directly
        const imgUrl = await imageStorage.resolveImageUrl(storedImg.storageKey);
        const vidUrl = await fileStorage.resolveMediaUrl(storedVid.storageKey);
        assert.equal(imgUrl, `qiguang://media/${encodeURIComponent(storedImg.storageKey)}`);
        assert.equal(vidUrl, `qiguang://media/${encodeURIComponent(storedVid.storageKey)}`);

        // 3. Legacy IndexedDB fallback + automatic background migration to data/media/
        const legacyImgKey = "image:legacy-only-1";
        const legacyVidKey = "video:legacy-only-1";
        await imageStorage.legacyImageFilesStore.setItem(legacyImgKey, new Blob([VALID_1X1_PNG], { type: "image/png" }));
        await fileStorage.legacyMediaFilesStore.setItem(legacyVidKey, new Blob([mp4], { type: "video/mp4" }));
        assert.equal(repo.statMedia(legacyImgKey).exists, false);

        const readLegacyImg = await imageStorage.getImageBlob(legacyImgKey);
        assert.ok(readLegacyImg);
        assert.equal(readLegacyImg.size, VALID_1X1_PNG.length);
        // Wait briefly for background auto-copy to finish
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(repo.statMedia(legacyImgKey).exists, true);
        // Legacy IndexedDB entry must still be preserved as fallback
        assert.ok(await imageStorage.legacyImageFilesStore.getItem(legacyImgKey));

        // 4. Batch silent migration migrates remaining legacy entries
        const migratedRes = await desktopMedia.runLegacyMediaSilentMigrationOnce(
            imageStorage.legacyImageFilesStore,
            fileStorage.legacyMediaFilesStore,
            { yieldBetweenItems: false },
        );
        assert.equal(migratedRes.migrated, 1);
        assert.equal(repo.statMedia(legacyVidKey).exists, true);
        assert.ok(await fileStorage.legacyMediaFilesStore.getItem(legacyVidKey));
    } finally {
        bundled.cleanup();
        if (prevWindow === undefined) delete globalThis.window;
        else Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
        if (prevLocalStorage === undefined) delete globalThis.localStorage;
        else Object.defineProperty(globalThis, "localStorage", { value: prevLocalStorage, configurable: true, writable: true });
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test("端到端桌面闭环：写入项目/图片/视频/历史/素材/提示词 -> 彻底删除 browser-storage -> 重启完整恢复并支持分段播放", async (t) => {
    if (!fs.existsSync(path.resolve("web/dist/index.html"))) {
        t.skip("web/dist/index.html 尚未构建，跳过 Electron 端到端测试");
        return;
    }

    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-e2e-wipe-"));
    const reportWrite = path.join(tmpDataDir, "smoke-write.json");
    const reportVerify = path.join(tmpDataDir, "smoke-verify.json");

    try {
        // Phase A: Launch Electron, create project + image + video + history + assets + prompts + theme
        const writeRun = await runElectronPhase(["--smoke-storage-write"], {
            QIGUANG_DATA_DIR: tmpDataDir,
            QIGUANG_SMOKE_OUT: reportWrite,
        });
        assert.equal(writeRun.code, 0, `写入阶段失败: ${writeRun.stderr}\n${writeRun.stdout}`);
        const written = JSON.parse(fs.readFileSync(reportWrite, "utf8"));
        assert.equal(written.ok, true);

        // Phase B: Verify plain files on disk and completely wipe browser-storage
        const projectFile = path.join(tmpDataDir, "projects", `${written.projectId}.json`);
        assert.equal(fs.existsSync(projectFile), true);
        const projectRaw = fs.readFileSync(projectFile, "utf8");
        assert.equal(projectRaw.includes(written.imageKey), true);
        assert.equal(projectRaw.includes(written.videoKey), true);
        assert.equal(projectRaw.includes("blob:"), false);
        assert.equal(projectRaw.includes("qiguang://"), false);

        const mediaFiles = fs.readdirSync(path.join(tmpDataDir, "media"));
        assert.equal(mediaFiles.some((name) => name.endsWith(".png")), true);
        assert.equal(mediaFiles.some((name) => name.endsWith(".mp4")), true);
        assert.equal(mediaFiles.includes("media-index.json"), true);

        for (const stateName of ["generation-history.json", "assets.json", "prompt-library.json"]) {
            assert.equal(fs.existsSync(path.join(tmpDataDir, "state", stateName)), true);
        }
        assert.equal(fs.existsSync(path.join(tmpDataDir, "config", "user-preferences.json")), true);

        // Delete browser-storage completely!
        const browserStorageDir = path.join(tmpDataDir, "browser-storage");
        fs.rmSync(browserStorageDir, { recursive: true, force: true });
        assert.equal(fs.existsSync(browserStorageDir), false);

        // Phase C: Relaunch Electron with empty browser-storage and verify full restoration & HTTP 206 streaming
        const verifyRun = await runElectronPhase(["--smoke-storage-verify"], {
            QIGUANG_DATA_DIR: tmpDataDir,
            QIGUANG_SMOKE_EXPECT: reportWrite,
            QIGUANG_SMOKE_OUT: reportVerify,
        });
        assert.equal(verifyRun.code, 0, `重启恢复校验失败: ${verifyRun.stderr}\n${verifyRun.stdout}`);
        const verified = JSON.parse(fs.readFileSync(reportVerify, "utf8"));
        assert.equal(verified.ok, true, JSON.stringify(verified));
        assert.deepEqual(verified.checks, {
            projectOk: true,
            imageOk: true,
            videoOk: true,
            historyOk: true,
            assetsOk: true,
            promptsOk: true,
            themeOk: true,
        });
    } finally {
        fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
});
