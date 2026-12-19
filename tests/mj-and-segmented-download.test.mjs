import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

const {
    clearPendingDataDirMigration,
    migrateDataDirAsync,
    readPendingDataDirMigration,
    resolveDataDir,
    saveCustomDataDirPointer,
    writeJsonSafe,
} = require(path.resolve("electron/config-storage.cjs"));

const {
    startLocalProxyServer,
    testChannelConnection,
} = require(path.resolve("electron/local-proxy.cjs"));

async function bundleTsModule(entryRelPath, prefix) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const outFile = path.join(tmpDir, "bundle.cjs");
    await esbuild.build({
        entryPoints: [path.resolve(entryRelPath)],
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
        mod: require(outFile),
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

function startHttpServer(handler) {
    const server = http.createServer(handler);
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({
                server,
                baseUrl: `http://127.0.0.1:${addr.port}`,
                close: () =>
                    new Promise((done) => {
                        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
                        server.close(() => done());
                    }),
            });
        });
    });
}

test("local-proxy 保留非压缩二进制/Range 响应的 Content-Length，对 gzip 压缩体剥离长度并支持 Midjourney 连通测试", async () => {
    const payload = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const gzippedJson = zlib.gzipSync(Buffer.from(JSON.stringify({ ok: true, msg: "gzipped-ok" })));

    const upstream = await startHttpServer((req, res) => {
        if (req.url === "/video.mp4") {
            const range = req.headers.range;
            if (range) {
                const match = /^bytes=(\d+)-(\d+)$/i.exec(String(range));
                assert.ok(match);
                const start = Number(match[1]);
                const end = Math.min(payload.length - 1, Number(match[2]));
                const slice = payload.subarray(start, end + 1);
                res.writeHead(206, {
                    "content-type": "video/mp4",
                    "accept-ranges": "bytes",
                    "content-range": `bytes ${start}-${end}/${payload.length}`,
                    "content-length": String(slice.length),
                });
                res.end(slice);
                return;
            }
            res.writeHead(200, {
                "content-type": "video/mp4",
                "content-length": String(payload.length),
                "accept-ranges": "bytes",
            });
            res.end(payload);
            return;
        }
        if (req.url === "/gzip.json") {
            res.writeHead(200, {
                "content-type": "application/json",
                "content-encoding": "gzip",
                "content-length": String(gzippedJson.length),
            });
            res.end(gzippedJson);
            return;
        }
        res.writeHead(404);
        res.end("Not Found");
    });

    const proxy = await startLocalProxyServer();
    try {
        const rangeRes = await fetch(`${proxy.proxyBaseUrl}/${upstream.baseUrl}/video.mp4`, {
            headers: { Range: "bytes=10-25" },
        });
        assert.equal(rangeRes.status, 206);
        assert.equal(rangeRes.headers.get("content-range"), `bytes 10-25/${payload.length}`);
        assert.equal(rangeRes.headers.get("content-length"), "16");
        assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
        assert.equal(Buffer.from(await rangeRes.arrayBuffer()).toString("utf8"), payload.subarray(10, 26).toString("utf8"));

        const gzipRes = await fetch(`${proxy.proxyBaseUrl}/${upstream.baseUrl}/gzip.json`);
        assert.equal(gzipRes.status, 200);
        assert.equal(gzipRes.headers.get("content-length"), null);
        assert.deepEqual(await gzipRes.json(), { ok: true, msg: "gzipped-ok" });

        const mjCheck = await testChannelConnection({
            baseUrl: upstream.baseUrl,
            apiKey: "sk-mj-test",
            apiFormat: "midjourney",
        });
        assert.equal(mjCheck.ok, true);
        assert.equal(mjCheck.status, 404);
    } finally {
        await proxy.close();
        await upstream.close();
    }
});

test("downloadMediaBlobSegmented 支持并发 Range 分段拉取、失败分片自动重试与 200 无分段平滑回退", async () => {
    const bundle = await bundleTsModule("web/src/services/segmented-media-download.ts", "qg-seg-dl-");
    const { downloadMediaBlobSegmented } = bundle.mod;

    const totalSize = 1800 * 1024; // 1.8 MB (> 1.5 MB threshold)
    const bigBuffer = crypto.randomBytes(totalSize);
    const expectedSha256 = crypto.createHash("sha256").update(bigBuffer).digest("hex");

    let activeRangeConnections = 0;
    let maxRangeConnections = 0;
    let failedSecondChunkOnce = false;
    const rangeHeadersSeen = [];

    const upstream = await startHttpServer((req, res) => {
        if (req.url === "/segmented.mp4") {
            const range = req.headers.range;
            if (!range) {
                res.writeHead(200, { "content-type": "video/mp4", "content-length": String(bigBuffer.length) });
                res.end(bigBuffer);
                return;
            }
            const match = /^bytes=(\d+)-(\d+)$/i.exec(String(range));
            assert.ok(match);
            const start = Number(match[1]);
            const end = Math.min(bigBuffer.length - 1, Number(match[2]));
            rangeHeadersSeen.push({ start, end });

            // Simulate transient 502 on the first subsequent chunk once
            if (start > 0 && !failedSecondChunkOnce) {
                failedSecondChunkOnce = true;
                res.writeHead(502);
                res.end("Transient Overseas Glitch");
                return;
            }

            activeRangeConnections += 1;
            maxRangeConnections = Math.max(maxRangeConnections, activeRangeConnections);

            setTimeout(() => {
                const slice = bigBuffer.subarray(start, end + 1);
                res.writeHead(206, {
                    "content-type": "video/mp4",
                    "accept-ranges": "bytes",
                    "content-range": `bytes ${start}-${end}/${bigBuffer.length}`,
                    "content-length": String(slice.length),
                });
                res.end(slice, () => {
                    activeRangeConnections -= 1;
                });
            }, 35);
            return;
        }

        if (req.url === "/no-range.mp4") {
            res.writeHead(200, {
                "content-type": "video/mp4",
                "content-length": String(bigBuffer.length),
            });
            res.end(bigBuffer);
            return;
        }

        res.writeHead(404);
        res.end();
    });

    try {
        const progressEvents = [];
        const blob = await downloadMediaBlobSegmented(`${upstream.baseUrl}/segmented.mp4`, {
            concurrency: 3,
            chunkBytes: 400 * 1024,
            minSegmentedBytes: 500 * 1024,
            probeBytes: 32 * 1024,
            onProgress: (p) => progressEvents.push(p),
        });

        assert.equal(blob.size, totalSize);
        assert.equal(blob.type, "video/mp4");
        const actualSha = crypto.createHash("sha256").update(Buffer.from(await blob.arrayBuffer())).digest("hex");
        assert.equal(actualSha, expectedSha256);
        assert.equal(failedSecondChunkOnce, true);
        assert.ok(maxRangeConnections >= 2, `期望并发分片数 >= 2，实际为 ${maxRangeConnections}`);
        assert.ok(rangeHeadersSeen.length >= 5);
        assert.equal(progressEvents.at(-1)?.percent, 100);
        assert.equal(progressEvents.at(-1)?.segmented, true);

        const fallbackProgress = [];
        const fallbackBlob = await downloadMediaBlobSegmented(`${upstream.baseUrl}/no-range.mp4`, {
            onProgress: (p) => fallbackProgress.push(p),
        });
        assert.equal(fallbackBlob.size, totalSize);
        const fallbackSha = crypto.createHash("sha256").update(Buffer.from(await fallbackBlob.arrayBuffer())).digest("hex");
        assert.equal(fallbackSha, expectedSha256);
        assert.equal(fallbackProgress.at(-1)?.segmented, false);
        assert.equal(fallbackProgress.at(-1)?.percent, 100);
    } finally {
        await upstream.close();
        bundle.cleanup();
    }
});

test("migrateDataDirAsync 流式搬迁大文件、报告进度、自动恢复中断并保留用户配置", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-async-mig-"));
    try {
        const appDataDir = path.join(tmpRoot, "AppData");
        const oldDir = path.join(tmpRoot, "OldData");
        const newDir = path.join(tmpRoot, "NewData");

        writeJsonSafe(path.join(oldDir, "config", "channels-config.json"), { schemaVersion: 1, name: "用户老配置" });
        writeJsonSafe(path.join(oldDir, "projects", "p1.json"), { id: "p1", name: "老画布", nodes: [], connections: [] });
        const videoDummyPath = path.join(oldDir, "browser-storage", "IndexedDB", "blob.bin");
        fs.mkdirSync(path.dirname(videoDummyPath), { recursive: true });
        fs.writeFileSync(videoDummyPath, crypto.randomBytes(600 * 1024));
        const cacheTrashPath = path.join(oldDir, "browser-storage", "IndexedDB", "Cache", "skip.bin");
        fs.mkdirSync(path.dirname(cacheTrashPath), { recursive: true });
        fs.writeFileSync(cacheTrashPath, Buffer.from("should-not-copy"));

        // Seed default config in newDir to ensure user's old config overwrites it
        writeJsonSafe(path.join(newDir, "config", "channels-config.json"), { schemaVersion: 1, name: "默认空配置" });

        // Simulate interrupted migration marker and partial file
        writeJsonSafe(path.join(newDir, ".qiguang-migrating.json"), { startedAt: "2026-01-01T00:00:00Z", sourceDir: oldDir });
        writeJsonSafe(path.join(newDir, "projects", "p1.json"), { id: "p1", name: "老画布", nodes: [], connections: [] });

        saveCustomDataDirPointer(appDataDir, newDir, oldDir);
        const resolved = resolveDataDir({
            appDataDir,
            documentsDir: path.join(tmpRoot, "Docs"),
            execPath: "C:\\electron.exe",
            isPackaged: true,
            projectRoot: tmpRoot,
            deferMigration: true,
        });
        assert.equal(resolved, path.resolve(newDir));

        const pending = readPendingDataDirMigration(appDataDir);
        assert.ok(pending);
        assert.equal(pending.sourceDir, path.resolve(oldDir));
        assert.equal(pending.targetDir, path.resolve(newDir));

        const updates = [];
        const summary = await migrateDataDirAsync(pending.sourceDir, pending.targetDir, {
            onProgress: (p) => updates.push(p),
        });
        clearPendingDataDirMigration(appDataDir);

        assert.equal(readPendingDataDirMigration(appDataDir), null);
        assert.equal(summary.migrated, true);
        assert.ok(updates.length >= 2);
        assert.equal(updates.at(-1).copiedFiles, updates.at(-1).totalFiles);
        assert.equal(fs.existsSync(path.join(newDir, ".qiguang-migrating.json")), false);
        assert.equal(fs.existsSync(path.join(newDir, "browser-storage", "IndexedDB", "Cache", "skip.bin")), false);
        assert.equal(JSON.parse(fs.readFileSync(path.join(newDir, "config", "channels-config.json"), "utf8")).name, "用户老配置");
        assert.equal(fs.statSync(path.join(newDir, "browser-storage", "IndexedDB", "blob.bin")).size, 600 * 1024);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test("midjourney-local 支持本地 MJ 参数识别、提示词编译（V6.1/Niji6/--ar/--hd）及 /mj/submit/imagine 异步轮询", async () => {
    const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const memMap = new Map();
    Object.defineProperty(globalThis, "localStorage", {
        value: {
            getItem: (k) => (memMap.has(k) ? memMap.get(k) : null),
            setItem: (k, v) => memMap.set(k, String(v)),
            removeItem: (k) => memMap.delete(k),
            clear: () => memMap.clear(),
        },
        configurable: true,
        writable: true,
    });
    const bundle = await bundleTsModule("web/src/lib/midjourney-local.ts", "qg-mj-local-");
    const {
        compileMidjourneyOutboundPrompt,
        isLocalMidjourneyModel,
        resolveLocalImageModelParameters,
        runLocalMidjourneyProxyTask,
        shouldUseNativeMidjourneyProxyApi,
    } = bundle.mod;

    const config = {
        channelMode: "local",
        apiFormat: "openai",
        model: "mj_relay::mj_imagine",
        imageModel: "mj_relay::mj_imagine",
        imageVariantId: "v6.1",
        imageAspectRatio: "16:9",
        size: "2K",
        quality: "2K",
        count: "1",
        midjourneyPersonalization: "--p abc123",
        midjourneyStylize: 250,
        midjourneyWeird: 100,
        midjourneyChaos: 15,
        midjourneyImageWeight: 1.5,
        channels: [
            {
                id: "mj_relay",
                name: "MJ 中转",
                baseUrl: "https://example.invalid/v1",
                apiKey: "sk-mj",
                apiFormat: "openai",
                models: [
                    { id: "mj_imagine", name: "mj_imagine", capability: "image", protocol: "midjourney" },
                    { id: "niji-6", name: "niji-6", capability: "image", protocol: "openai" },
                    { id: "gpt-image-1", name: "gpt-image-1", capability: "image", protocol: "openai" },
                ],
            },
        ],
    };

    assert.equal(isLocalMidjourneyModel(config, "mj_relay::mj_imagine"), true);
    assert.equal(isLocalMidjourneyModel(config, "mj_relay::niji-6"), true);
    assert.equal(isLocalMidjourneyModel(config, "mj_relay::gpt-image-1"), false);
    assert.equal(shouldUseNativeMidjourneyProxyApi({ apiFormat: "midjourney", model: "mj_imagine" }, "mj_imagine"), true);

    const mjParams = resolveLocalImageModelParameters(config, "mj_relay::mj_imagine");
    assert.ok(mjParams);
    assert.equal(mjParams.imageModelPublicConfig.cards[0].resultsPerInvocation, 4);
    assert.deepEqual(
        mjParams.imageModelPublicConfig.variantOptions.map((item) => item.id),
        ["v8.2", "niji-8"],
    );

    const nijiParams = resolveLocalImageModelParameters(config, "mj_relay::niji-6");
    assert.ok(nijiParams);
    assert.equal(nijiParams.imageModelPublicConfig.variantOptions[0].id, "niji-8");

    const compiledV82 = compileMidjourneyOutboundPrompt("a glowing cyber cat --ar 1:1 --v 5", config, 1, mjParams);
    assert.ok(compiledV82.includes("--p abc123"));
    assert.ok(compiledV82.includes("--ar 16:9"));
    assert.ok(!compiledV82.includes("--ar 1:1"));
    assert.ok(compiledV82.includes("--s 250"));
    assert.ok(compiledV82.includes("--w 100"));
    assert.ok(compiledV82.includes("--c 15"));
    assert.ok(compiledV82.includes("--iw 1.5"));
    assert.ok(compiledV82.includes("--v 8.2"));
    assert.ok(!compiledV82.includes("--v 5"));
    assert.ok(compiledV82.includes("--hd"));

    const compiledNiji = compileMidjourneyOutboundPrompt(
        "anime girl",
        { ...config, imageVariantId: "niji-8", size: "1K", midjourneyPersonalization: "" },
        0,
        nijiParams,
    );
    assert.ok(compiledNiji.includes("--niji 8"));
    assert.ok(!compiledNiji.includes("--iw "));
    assert.ok(!compiledNiji.includes("--hd"));

    let submitCount = 0;
    let fetchCount = 0;
    let capturedBody = null;
    let capturedHeaders = null;

    const mjServer = await startHttpServer(async (req, res) => {
        if (req.url === "/mj/submit/imagine" && req.method === "POST") {
            submitCount += 1;
            capturedHeaders = req.headers;
            const chunks = [];
            for await (const ch of req) chunks.push(ch);
            capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ code: 1, result: "mj-task-888" }));
            return;
        }
        if (req.url === "/mj/task/mj-task-888/fetch" && req.method === "GET") {
            fetchCount += 1;
            res.writeHead(200, { "content-type": "application/json" });
            if (fetchCount === 1) {
                res.end(JSON.stringify({ id: "mj-task-888", status: "IN_PROGRESS", progress: "45%" }));
                return;
            }
            res.end(
                JSON.stringify({
                    id: "mj-task-888",
                    status: "SUCCESS",
                    progress: "100%",
                    imageUrl: "https://cdn.example.invalid/grid.png",
                }),
            );
            return;
        }
        res.writeHead(404);
        res.end();
    });

    try {
        const progressStages = [];
        const urls = await runLocalMidjourneyProxyTask(
            {
                baseUrl: `${mjServer.baseUrl}/v1/`,
                apiKey: "sk-mj-secret",
                proxyEnabled: false,
                proxyUrl: "",
            },
            compiledV82,
            ["data:image/png;base64,AAA="],
            {
                pollIntervalMs: 220,
                wrapUrl: (u) => u,
                onProgress: (p) => progressStages.push(p),
            },
        );
        assert.equal(submitCount, 1);
        assert.equal(fetchCount, 2);
        assert.equal(capturedHeaders["mj-api-secret"], "sk-mj-secret");
        assert.equal(capturedHeaders.authorization, "Bearer sk-mj-secret");
        assert.equal(capturedBody.prompt, compiledV82);
        assert.deepEqual(capturedBody.base64Array, ["data:image/png;base64,AAA="]);
        assert.deepEqual(urls, ["https://cdn.example.invalid/grid.png"]);
        assert.ok(progressStages.some((p) => p.progress === 45));
    } finally {
        await mjServer.close();
        bundle.cleanup();
        if (!prevLocalStorage) delete globalThis.localStorage;
        else Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    }
});

test("空图片节点选中 midjourney [稳定] 时自动补全默认 MJ 版本与 4 项调节滑块", async () => {
    const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const memMap = new Map();
    Object.defineProperty(globalThis, "localStorage", {
        value: {
            getItem: (k) => (memMap.has(k) ? memMap.get(k) : null),
            setItem: (k, v) => memMap.set(k, String(v)),
            removeItem: (k) => memMap.delete(k),
            clear: () => memMap.clear(),
        },
        configurable: true,
        writable: true,
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-mj-defaults-"));
    const defaultsBundle = await bundleTsModule("web/src/lib/canvas/canvas-generation-defaults.ts", "qg-mj-def-");
    const summaryBundle = await bundleTsModule("web/src/lib/canvas/canvas-generation-summary.ts", "qg-mj-sum-");
    const paramsBundle = await bundleTsModule("web/src/lib/platform-model-parameters.ts", "qg-mj-prm-");
    const mjBundle = await bundleTsModule("web/src/lib/midjourney-local.ts", "qg-mj-loc2-");

    try {
        const { resolveCanvasGenerationDefaults } = defaultsBundle.mod;
        const { imageGenerationSummary } = summaryBundle.mod;
        const { selectImageModelParameters } = paramsBundle.mod;
        const { resolveLocalImageModelParameters } = mjBundle.mod;

        const baseConfig = {
            channelMode: "local",
            apiFormat: "openai",
            model: "qiguang-official::midjourney@稳定",
            imageModel: "qiguang-official::midjourney@稳定",
            imageVariantId: "",
            imageAspectRatio: "",
            quality: "auto",
            size: "1:1",
            count: "1",
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光中转站",
                    baseUrl: "https://qiguanghuajing.org",
                    apiKey: "sk-test",
                    apiFormat: "openai",
                    models: [
                        { id: "midjourney@稳定", name: "midjourney", capability: "image", protocol: "openai", group: "稳定" },
                    ],
                },
            ],
        };
        const emptyNode = { id: "node-empty-mj", type: "image", title: "图片", position: { x: 0, y: 0 }, width: 320, height: 320, metadata: {} };
        const projected = resolveCanvasGenerationDefaults(baseConfig, emptyNode, "image");
        const mjParams = resolveLocalImageModelParameters(projected, projected.model);
        assert.ok(mjParams);

        assert.equal(projected.imageVariantId, "v8.2");
        assert.equal(projected.size, "1K");
        assert.equal(projected.imageAspectRatio, "1:1");
        assert.equal(projected.count, "1");

        const view = selectImageModelParameters(mjParams, projected);
        assert.equal(view.isValid, true);
        assert.equal(view.adjustmentControls.length, 4);
        assert.equal(view.promptTextPolicy?.compiler, "duoyuan-midjourney-imagine-v1");

        const summary = imageGenerationSummary(mjParams, projected, "默认");
        assert.deepEqual(summary, { version: "v8.2", resolution: "1K", count: 1 });

        for (const legacyId of ["v6.1", "auto", "v9"]) {
            const legacyNode = {
                id: `node-legacy-${legacyId}`,
                type: "image",
                title: "图片",
                position: { x: 0, y: 0 },
                width: 320,
                height: 320,
                metadata: { imageVariantId: legacyId, size: "1K", imageAspectRatio: "1:1" },
            };
            const repairedLegacy = resolveCanvasGenerationDefaults(baseConfig, legacyNode, "image");
            assert.equal(repairedLegacy.imageVariantId, "v8.2");
        }
    } finally {
        defaultsBundle.cleanup();
        summaryBundle.cleanup();
        paramsBundle.cleanup();
        mjBundle.cleanup();
        fs.rmSync(tmpDir, { recursive: true, force: true });
        if (!prevLocalStorage) delete globalThis.localStorage;
        else Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    }
});
