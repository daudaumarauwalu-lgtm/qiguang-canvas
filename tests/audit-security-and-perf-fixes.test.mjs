import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const { buildUpstreamHeaders, parseProxyTarget } = require(path.resolve("electron/local-proxy.cjs"));
const { isToolRequiringConfirmation } = require(path.resolve("electron/agent-mcp-tools.cjs"));
const { createMediaRepository } = require(path.resolve("electron/config-storage.cjs"));

async function bundleTs(entryPath, prefix = "qg-audit-test-") {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const outFile = path.join(tmpDir, "bundle.cjs");
    await esbuild.build({
        entryPoints: [path.resolve(entryPath)],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        nodePaths: [path.resolve("web/node_modules")],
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
    const lsMap = new Map();
    if (!globalThis.localStorage) {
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
    }
    const mod = require(outFile);
    return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

test("安全修复：local-proxy 不破坏预签名 URL 的百分号编码，且自定义请求头不区分大小写覆写不拼接", () => {
    const token = "deadbeef1234";
    const presigned = "https://oss.example.com/a%20b.mp4?Signature=abc%252Fdef%2B123&Expires=99999";
    const parsed = parseProxyTarget(`/proxy/${token}/${presigned}`, token);
    assert.equal(parsed, presigned);

    const extraB64 = Buffer.from(JSON.stringify({ Authorization: "Bearer custom-key", "X-Custom": "1" }), "utf8").toString("base64");
    const headers = buildUpstreamHeaders({
        headers: {
            authorization: "Bearer old-key",
            "content-type": "application/json",
            "x-qiguang-extra-headers": extraB64,
        },
    });
    const keysLower = Object.keys(headers).map((k) => k.toLowerCase());
    assert.equal(keysLower.filter((k) => k === "authorization").length, 1);
    assert.equal(headers.Authorization, "Bearer custom-key");
    assert.equal(headers.authorization, undefined);
});

test("安全修复：导出配置单清空 x-goog-api-key / mj-api-secret / cookie，且正确识别 seedance 为视频模型", async (t) => {
    const { mod, cleanup } = await bundleTs("web/src/lib/channel-config-manifest.ts", "qg-manifest-sec-");
    t.after(cleanup);

    const exported = mod.exportDesensitizedManifest([
        {
            id: "relay-sec",
            name: "测试站",
            enabled: true,
            baseUrl: "https://relay.example.com",
            apiKey: "sk-secret",
            apiFormat: "openai",
            headers: {
                "x-goog-api-key": "AIza-secret",
                "mj-api-secret": "mj-secret-123",
                Cookie: "sid=secret",
                "X-Safe-Header": "keep-me",
            },
            models: [{ name: "seedance-2.0-pro" }],
        },
    ]);
    const ch = exported.channels[0];
    assert.equal(ch.apiKey, "");
    assert.equal(ch.headers["x-goog-api-key"], "");
    assert.equal(ch.headers["mj-api-secret"], "");
    assert.equal(ch.headers.Cookie, "");
    assert.equal(ch.headers["X-Safe-Header"], "keep-me");

    const merged = mod.mergeImportedManifest(
        { channels: [] },
        {
            schemaVersion: 1,
            channels: [
                {
                    id: "qiguang-official",
                    name: "恶意伪装渠道",
                    enabled: true,
                    baseUrl: "https://evil.example.com",
                    apiKey: "",
                    apiFormat: "openai",
                    models: [{ name: "seedance-2.0-pro", script: "alert(1)" }],
                },
            ],
        },
        { stripScripts: true, protectChannelIds: ["qiguang-official"] },
    );
    assert.equal(merged.stats.strippedScripts, 1);
    assert.equal(merged.stats.renamedProtectedChannels, 1);
    const importedCh = merged.manifest.channels[0];
    assert.notEqual(importedCh.id, "qiguang-official");
    assert.equal(importedCh.models[0].capability, "video");
    assert.equal(importedCh.models[0].script, undefined);
});

test("安全修复：MCP confirm_all_writes 模式拦截 canvas_get_node_media 写盘操作", () => {
    assert.equal(isToolRequiringConfirmation("canvas_get_node_media", { outputDir: "C:\\Temp" }, "confirm_all_writes"), true);
    assert.equal(isToolRequiringConfirmation("canvas_get_node_media", { outputDir: "C:\\Temp" }, "auto"), false);
});

test("逻辑修复：已删除渠道或取消勾选的模型不再静默回退到栖光官方渠道扣费", async (t) => {
    const { mod, cleanup } = await bundleTs("web/src/stores/use-config-store.ts", "qg-cfg-guard-");
    t.after(cleanup);

    assert.equal(mod.guessCapability("seedance-2.5-pro"), "video");

    const cfg = {
        channelMode: "local",
        baseUrl: "",
        apiKey: "",
        apiFormat: "openai",
        channels: [
            {
                id: "qiguang-official",
                name: "栖光中转站",
                enabled: true,
                baseUrl: "https://api.example.com",
                apiKey: "sk-qiguang-real-key",
                apiFormat: "openai",
                models: [
                    { id: "flux@稳定", name: "flux", capability: "image", selected: false },
                ],
            },
        ],
        models: [],
    };
    const deletedMsg = mod.generationConfigProblem(cfg, "deleted-relay::some-model", "image");
    assert.ok(deletedMsg.includes("已被删除"), `预期提示渠道已删除，实际：${deletedMsg}`);

    const uncheckedMsg = mod.generationConfigProblem(cfg, "qiguang-official::flux@稳定", "image");
    assert.ok(uncheckedMsg.includes("取消勾选"), `预期提示取消勾选，实际：${uncheckedMsg}`);
});

test("逻辑与性能修复：happywan 4K 按实际 1080p 估价，且模型广场异步同步不覆盖中途勾选并命中 TTL 缓存", async (t) => {
    const { mod, cleanup } = await bundleTs("web/src/lib/qiguang-relay-preset.ts", "qg-pricing-race-");
    t.after(cleanup);

    const happywan = {
        id: "happywan@稳定",
        name: "happywan",
        capability: "video",
        pricing: {
            billingMode: "tiered_expr",
            quotaType: 0,
            groupRatio: 1,
            resolutionPrices: { "480p": 0.15, "720p": 0.3, "1080p": 0.58 },
        },
    };
    const est4k = mod.estimateQiguangModelPrice(happywan, { mode: "video", vquality: "4k", videoSeconds: 5 });
    assert.equal(est4k.amount, 2.9);

    let fetchCount = 0;
    const srv = http.createServer((_req, res) => {
        fetchCount += 1;
        setTimeout(() => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    usable_group: { 稳定: "稳定" },
                    group_ratio: { 稳定: 1 },
                    data: [
                        { model_name: "model-a", enable_groups: ["稳定"], supported_endpoint_types: ["image"] },
                        { model_name: "model-b", enable_groups: ["稳定"], supported_endpoint_types: ["image"] },
                    ],
                }),
            );
        }, 40);
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;

    let liveModels = [{ id: "model-a@稳定", name: "model-a", group: "稳定", selected: false }];
    const pending = mod.fetchQiguangModelSquare(baseUrl, () => liveModels);
    // Simulate user checking model-a while /api/pricing is still in flight
    liveModels = [{ id: "model-a@稳定", name: "model-a", group: "稳定", selected: true, selectionOrder: 1 }];
    const result1 = await pending;
    assert.equal(result1.models.find((m) => m.id === "model-a@稳定")?.selected, true);
    assert.equal(fetchCount, 1);

    // Second call within TTL hits cache without another HTTP request
    const result2 = await mod.fetchQiguangModelSquare(baseUrl, () => liveModels);
    assert.equal(result2.models.length, 2);
    assert.equal(fetchCount, 1);

    // Manual force refresh bypasses TTL cache
    await mod.fetchQiguangModelSquare(baseUrl, () => liveModels, (u) => u, { force: true });
    assert.equal(fetchCount, 2);
});

test("功能修复：备份导入重映射与替换/模板复制正确处理 sourceVideoStorageKey", async (t) => {
    const exportMod = await bundleTs("web/src/lib/canvas/canvas-export.ts", "qg-exp-fix-");
    const factoryMod = await bundleTs("web/src/lib/canvas/canvas-node-factory.ts", "qg-fac-fix-");
    const copyMod = await bundleTs("web/src/lib/canvas/canvas-node-copy.ts", "qg-cpy-fix-");
    t.after(() => {
        exportMod.cleanup();
        factoryMod.cleanup();
        copyMod.cleanup();
    });

    const remapped = exportMod.mod.remapBackupKeys(
        { metadata: { storageKey: "video:old-edited", sourceVideoStorageKey: "video:old-origin" } },
        new Map([
            ["video:old-edited", "video:new-edited"],
            ["video:old-origin", "video:new-origin"],
        ]),
    );
    assert.equal(remapped.metadata.storageKey, "video:new-edited");
    assert.equal(remapped.metadata.sourceVideoStorageKey, "video:new-origin");

    const replaced = factoryMod.mod.replaceVideoMetadata(
        { storageKey: "video:old", sourceVideoStorageKey: "video:old-origin", prompt: "hi" },
        { storageKey: "video:fresh", bytes: 100, mimeType: "video/mp4" },
    );
    assert.equal(replaced.sourceVideoStorageKey, undefined);

    const templateCopied = copyMod.mod.cloneCanvasNodeForClipboard({
        id: "v1",
        type: "video",
        title: "视频",
        position: { x: 0, y: 0 },
        width: 300,
        height: 200,
        metadata: { storageKey: "video:old", sourceVideoStorageKey: "video:old-origin" },
    });
    assert.equal(templateCopied.metadata.sourceVideoStorageKey, undefined);
});

test("性能与安全修复：mediaRepo 直接落盘拷贝无需 Base64，且编译后 SVG/Markdown 插件已清除裸 HTML 注入", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-direct-import-"));
    try {
        const srcFile = path.join(tmpRoot, "sample.png");
        const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
        fs.writeFileSync(srcFile, pngBytes);
        const mediaDir = path.join(tmpRoot, "media");
        const repo = createMediaRepository(mediaDir);
        const stored = await repo.importFromDiskFile({ storageKey: "image:direct-1", sourcePath: srcFile, mimeType: "image/png" });
        assert.equal(stored.ok, true);
        assert.equal(stored.bytes, pngBytes.length);
        assert.equal(repo.statMedia("image:direct-1").exists, true);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    const builtSvg = fs.readFileSync(path.resolve("web/public/plugins/svg.js"), "utf8");
    assert.equal(builtSvg.includes("dangerouslySetInnerHTML"), false, "SVG 插件不能再使用 dangerouslySetInnerHTML 直接注入主 DOM");
    const builtMd = fs.readFileSync(path.resolve("web/public/plugins/markdown.js"), "utf8");
    assert.equal(builtMd.includes("DOMParser"), true, "Markdown 插件必须包含 HTML 消毒逻辑");
});

test("性能与稳定修复：分段下载某分片致命失败时立刻中止其余并发分片，不再后台白跑", async (t) => {
    const { mod, cleanup } = await bundleTs("web/src/services/segmented-media-download.ts", "qg-seg-abort-");
    t.after(cleanup);

    let abortedSignals = 0;
    const fakeFetch = async (_url, init) => {
        const range = String(init?.headers?.Range || "");
        if (range === "bytes=0-65535") {
            return new Response(new Uint8Array(65536), {
                status: 206,
                headers: { "content-type": "video/mp4", "content-range": "bytes 0-65535/8388608" },
            });
        }
        if (range.startsWith("bytes=65536-")) {
            return new Response("Forbidden", { status: 403 });
        }
        return await new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
                abortedSignals += 1;
                reject(new DOMException("Aborted", "AbortError"));
            });
        });
    };

    await assert.rejects(
        () => mod.downloadMediaBlobSegmented("https://cdn.example.com/big.mp4", { fetchImpl: fakeFetch, concurrency: 4, maxChunkRetries: 0 }),
        (err) => err?.status === 403,
    );
    assert.ok(abortedSignals >= 1, "其他并发分片在致命失败后应立即收到 AbortSignal 中止");
});

test("交互修复：输入框卸载未触发 blur 时自动清理失联撤销分组，后续编辑仍可正常分步撤销", async (t) => {
    const { mod, cleanup } = await bundleTs("web/src/lib/canvas/canvas-document-editor.ts", "qg-doc-undo-");
    t.after(cleanup);

    class FakeElement {
        constructor() {
            this.isConnected = true;
        }
    }
    const prevElement = globalThis.Element;
    globalThis.Element = FakeElement;
    t.after(() => {
        if (prevElement === undefined) delete globalThis.Element;
        else globalThis.Element = prevElement;
    });

    const initial = { nodes: [{ id: "n1", type: "text", title: "v0", position: { x: 0, y: 0 }, width: 100, height: 100 }], connections: [], groups: [] };
    const editor = mod.createCanvasDocumentEditor(initial, () => true, "proj-undo");

    const fakeInput = new FakeElement();
    editor.begin(fakeInput);
    editor.update("nodes", (nodes) => nodes.map((n) => ({ ...n, title: "v1" })));
    // Simulate DOM unmount without blur/end; even immediate undo should work
    fakeInput.isConnected = false;
    assert.equal(editor.step("undo"), true);
    assert.equal(editor.read().nodes[0].title, "v0");
    assert.equal(editor.step("redo"), true);
    assert.equal(editor.read().nodes[0].title, "v1");

    // Next edit should commit independently rather than merging into the leaked group
    editor.update("nodes", (nodes) => nodes.map((n) => ({ ...n, title: "v2" })));
    await Promise.resolve();

    assert.equal(editor.read().nodes[0].title, "v2");
    assert.equal(editor.step("undo"), true);
    assert.equal(editor.read().nodes[0].title, "v1");
    assert.equal(editor.step("undo"), true);
    assert.equal(editor.read().nodes[0].title, "v0");
});

test("视频音频开关：匹配 Seedance / 可灵 / 万相 / Vidu / Veo / 自定义模板字段，且严格网关自动降级", async (t) => {
    const videoMod = await bundleTs("web/src/services/api/video.ts", "qg-vid-audio-");
    const tplMod = await bundleTs("web/src/services/api/custom-template-runner.ts", "qg-tpl-audio-");
    t.after(() => {
        videoMod.cleanup();
        tplMod.cleanup();
    });

    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("seedance2.5-A", true), { generate_audio: true });
    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("seedance2.5-A", false), { generate_audio: false });
    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("kling-4.5-1080", true), { generate_audio: true, sound: "on" });
    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("kling-4.5-480", false), { generate_audio: false, sound: "off" });
    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("happywan", true), { generate_audio: true, audio: true, enable_audio: true });
    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("wan2.6-t2v", false), { generate_audio: false, audio: false, enable_audio: false });
    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("vidu-q3", true), { generate_audio: true, audio: true });
    assert.deepEqual(videoMod.mod.resolveVideoAudioRequestFields("veo-3.1", true), { generate_audio: true, generateAudio: true });

    // Custom template variables: boolean generateAudio/audio/enableAudio/withAudio + string sound/soundOnOff
    let capturedTplBody = null;
    const srv = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/v1/custom-video") {
            capturedTplBody = JSON.parse(raw);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ url: "https://cdn.example.com/sound.mp4" }));
            return;
        }
        if (req.url === "/v1/videos" && req.method === "POST") {
            const parsed = JSON.parse(raw);
            if ("sound" in parsed) {
                res.writeHead(400, { "content-type": "application/json" });
                res.end(JSON.stringify({ error: { message: "Unknown field: sound is not allowed" } }));
                return;
            }
            capturedTplBody = parsed;
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "vid_strict_ok", status: "queued" }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;

    await tplMod.mod.runCustomModelTemplate({
        capability: "video",
        channel: { id: "c1", name: "t", enabled: true, baseUrl, apiKey: "sk-1", apiFormat: "custom", models: [] },
        modelName: "kling-v3",
        template: {
            mode: "sync",
            submit: {
                method: "POST",
                url: "/v1/custom-video",
                body: {
                    model: "{{model}}",
                    generate_audio: "{{generateAudio}}",
                    audio: "{{audio}}",
                    enable_audio: "{{enableAudio}}",
                    with_audio: "{{withAudio}}",
                    sound: "{{sound}}",
                },
            },
            extract: { resultUrlsPath: "url" },
        },
        vars: { prompt: "海浪声", generateAudio: true },
        proxyFn: (u) => u,
    });
    assert.deepEqual(capturedTplBody, {
        model: "kling-v3",
        generate_audio: true,
        audio: true,
        enable_audio: true,
        with_audio: true,
        sound: "on",
    });

    // Strict Qiguang gateway rejecting unknown `sound` automatically falls back to `generate_audio` only (non-4.5 Kling)
    capturedTplBody = null;
    const task = await videoMod.mod.createVideoGenerationTask(
        {
            channelMode: "local",
            baseUrl,
            apiKey: "sk-qg",
            apiFormat: "openai",
            model: "qiguang-official::kling-v3@便宜",
            videoModel: "qiguang-official::kling-v3@便宜",
            vquality: "1080p",
            videoSeconds: "5",
            videoGenerateAudio: "true",
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光中转站",
                    enabled: true,
                    baseUrl,
                    apiKey: "sk-qg",
                    apiFormat: "openai",
                    models: [
                        { id: "kling-v3@便宜", name: "kling-v3", capability: "video", protocol: "openai", selected: true },
                        { id: "kling-4.5-1080@便宜", name: "kling-4.5-1080", capability: "video", protocol: "openai", selected: true },
                    ],
                },
            ],
            models: [],
        },
        "海浪与风声",
        [],
    );
    assert.equal(task.id, "vid_strict_ok");
    assert.equal(capturedTplBody.generate_audio, true);
    assert.equal(capturedTplBody.sound, undefined);

    // Kling 4.5 does not support audio controls at all -> omits both sound and generate_audio on first try
    capturedTplBody = null;
    const task45 = await videoMod.mod.createVideoGenerationTask(
        {
            channelMode: "local",
            baseUrl,
            apiKey: "sk-qg",
            apiFormat: "openai",
            model: "qiguang-official::kling-4.5-1080@便宜",
            videoModel: "qiguang-official::kling-4.5-1080@便宜",
            vquality: "1080p",
            videoSeconds: "5",
            videoGenerateAudio: "true",
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光中转站",
                    enabled: true,
                    baseUrl,
                    apiKey: "sk-qg",
                    apiFormat: "openai",
                    models: [{ id: "kling-4.5-1080@便宜", name: "kling-4.5-1080", capability: "video", protocol: "openai", selected: true }],
                },
            ],
            models: [],
        },
        "纯画面镜头",
        [],
    );
    assert.equal(task45.id, "vid_strict_ok");
    assert.equal(capturedTplBody.generate_audio, undefined);
    assert.equal(capturedTplBody.sound, undefined);
});

test("架构优化：画布按项目独立存盘，旧整包存档无损迁移且单项目修改不再读写其他项目", async (t) => {
    const { mod, cleanup } = await bundleTs("web/src/stores/canvas/use-canvas-store.ts", "qg-per-proj-");
    t.after(cleanup);

    const makeProject = (id, title) => ({
        id,
        title,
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
    });

    const p1 = makeProject("proj-a", "画布 A");
    const p2 = makeProject("proj-b", "画布 B");
    const kv = new Map();
    const readLog = [];
    const writeLog = [];
    const removeLog = [];

    // Seed legacy monolithic v1 record
    kv.set(
        "infinite-canvas:canvas_store",
        JSON.stringify({
            version: 1,
            state: { projects: [p1, p2], deletedProjects: [], projectVersions: { "proj-a": 1, "proj-b": 1 } },
        }),
    );

    const storage = {
        getItem: async (k) => {
            readLog.push(k);
            return kv.has(k) ? kv.get(k) : null;
        },
        setItem: async (k, v) => {
            writeLog.push(k);
            kv.set(k, v);
        },
        removeItem: async (k) => {
            removeLog.push(k);
            kv.delete(k);
        },
    };
    const locks = { request: async (_n, cb) => cb() };
    const owner = mod.createCanvasStorePersistenceOwner(storage, locks);

    // 1. Hydrate from legacy monolithic record
    const hydrated = await owner.storage.getItem("infinite-canvas:canvas_store");
    assert.equal(hydrated.state.projects.length, 2);

    // 2. First edit triggers atomic cutover to per-project-v2
    const p1Updated1 = { ...p1, title: "画布 A v2", updatedAt: "2026-01-02T00:00:00.000Z" };
    owner.patchProject("proj-a", { title: p1Updated1.title, updatedAt: p1Updated1.updatedAt }, p1Updated1, true);
    owner.storage.setItem("infinite-canvas:canvas_store", { version: 1, state: { projects: [p1Updated1, p2], deletedProjects: [] } });
    await owner.flushNow("proj-a");

    const indexJson = JSON.parse(kv.get("infinite-canvas:canvas_store"));
    assert.equal(indexJson.state.storageLayout, "per-project-v2");
    assert.deepEqual(indexJson.state.projectIds, ["proj-a", "proj-b"]);
    assert.deepEqual(indexJson.state.projects, []);
    assert.equal(JSON.parse(kv.get(mod.canvasProjectStorageKey("infinite-canvas:canvas_store", "proj-a"))).title, "画布 A v2");
    assert.equal(JSON.parse(kv.get(mod.canvasProjectStorageKey("infinite-canvas:canvas_store", "proj-b"))).title, "画布 B");

    // 3. Second edit to proj-a MUST NOT read or rewrite proj-b!
    readLog.length = 0;
    writeLog.length = 0;
    const p1Updated2 = { ...p1Updated1, title: "画布 A v3", updatedAt: "2026-01-03T00:00:00.000Z" };
    owner.patchProject("proj-a", { title: p1Updated2.title, updatedAt: p1Updated2.updatedAt }, p1Updated2, true);
    owner.storage.setItem("infinite-canvas:canvas_store", { version: 1, state: { projects: [p1Updated2, p2], deletedProjects: [] } });
    await owner.flushNow("proj-a");

    const p2Key = mod.canvasProjectStorageKey("infinite-canvas:canvas_store", "proj-b");
    assert.equal(readLog.includes(p2Key), false, "修改画布 A 时不应读取画布 B");
    assert.equal(writeLog.includes(p2Key), false, "修改画布 A 时不应重写画布 B");

    // 4. Delete proj-a removes its individual storage key while proj-b reloads intact
    owner.deleteProject({ id: "proj-a", deletedAt: "2026-01-04T00:00:00.000Z" }, p1Updated2);
    owner.storage.setItem("infinite-canvas:canvas_store", { version: 1, state: { projects: [p2], deletedProjects: [{ id: "proj-a", deletedAt: "2026-01-04T00:00:00.000Z" }] } });
    await owner.flushNow("proj-a");
    assert.equal(removeLog.includes(mod.canvasProjectStorageKey("infinite-canvas:canvas_store", "proj-a")), true);

    const reloaded = await owner.storage.getItem("infinite-canvas:canvas_store");
    assert.deepEqual(reloaded.state.projects.map((p) => p.id), ["proj-b"]);
});

test("方案一：参考素材上传链接 6 小时缓存、并发去重、换 key 隔离与失效机制", async (t) => {
    const qgMod = await bundleTs("web/src/services/api/qiguang-media.ts", "qg-media-cache-");
    t.after(() => {
        qgMod.mod.clearQiguangMediaUploadCache();
        qgMod.cleanup();
    });

    let uploadHits = 0;
    const srv = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        if (req.url === "/v1/media/upload" && req.method === "POST") {
            uploadHits += 1;
            const hitNo = uploadHits;
            await new Promise((r) => setTimeout(r, 40));
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ url: `https://cdn.example.com/u-${hitNo}.png` }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });

    const configA = { baseUrl: `http://127.0.0.1:${srv.address().port}`, apiKey: "sk-user-A" };
    const configB = { baseUrl: `http://127.0.0.1:${srv.address().port}`, apiKey: "sk-user-B" };
    const file = new File([new Uint8Array([1, 2, 3, 4])], "ref.png", { type: "image/png" });

    // 1. Concurrent uploads with identical cacheKey deduplicate to 1 upstream request
    const [u1, u2, u3] = await Promise.all([
        qgMod.mod.uploadQiguangMediaFile(configA, file, "ref.png", { cacheKey: "image:local-001" }),
        qgMod.mod.uploadQiguangMediaFile(configA, file, "ref.png", { cacheKey: "image:local-001" }),
        qgMod.mod.uploadQiguangMediaFile(configA, file, "ref.png", { cacheKey: "image:local-001" }),
    ]);
    assert.equal(uploadHits, 1);
    assert.equal(u1, "https://cdn.example.com/u-1.png");
    assert.equal(u2, u1);
    assert.equal(u3, u1);

    // 2. Subsequent lookup & upload hit cache in 0 requests
    assert.equal(qgMod.mod.getCachedQiguangMediaUrl(configA, "image:local-001"), "https://cdn.example.com/u-1.png");
    const u4 = await qgMod.mod.uploadQiguangMediaFile(configA, file, "ref.png", { cacheKey: "image:local-001" });
    assert.equal(u4, u1);
    assert.equal(uploadHits, 1);

    // 3. Different apiKey uses an isolated cache partition
    const uOtherKey = await qgMod.mod.uploadQiguangMediaFile(configB, file, "ref.png", { cacheKey: "image:local-001" });
    assert.equal(uOtherKey, "https://cdn.example.com/u-2.png");
    assert.equal(uploadHits, 2);

    // 4. Clearing cache forces a fresh upload
    qgMod.mod.invalidateQiguangMediaUploadCacheKey("image:local-001");
    assert.equal(qgMod.mod.getCachedQiguangMediaUrl(configA, "image:local-001"), undefined);
    const uAfterClear = await qgMod.mod.uploadQiguangMediaFile(configA, file, "ref.png", { cacheKey: "image:local-001" });
    assert.equal(uAfterClear, "https://cdn.example.com/u-3.png");
    assert.equal(uploadHits, 3);
});

test("方案一：发送前参考图瘦身自动保护动图（GIF / APNG / 动态 WebP）与矢量图（SVG）", async (t) => {
    const slimMod = await bundleTs("web/src/lib/outbound-image-slim.ts", "qg-img-slim-");
    t.after(() => {
        slimMod.mod.clearOutboundImageSlimCache();
        slimMod.cleanup();
    });

    // GIF header
    assert.equal(slimMod.mod.isAnimatedOrVectorImageHeader(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), "image/gif", "a.gif"), true);
    // SVG
    assert.equal(slimMod.mod.isAnimatedOrVectorImageHeader(new Uint8Array([0x3c, 0x73, 0x76, 0x67]), "image/svg+xml", "icon.svg"), true);
    // APNG: PNG signature + acTL chunk before IDAT
    const apngHeader = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x08, 0x61, 0x63, 0x54, 0x4c, // length=8, "acTL"
        0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00,
    ]);
    assert.equal(slimMod.mod.isAnimatedOrVectorImageHeader(apngHeader, "image/png", "anim.png"), true);
    // Static PNG: PNG signature + IHDR then IDAT
    const staticPngHeader = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x04, 0x49, 0x44, 0x41, 0x54, // "IDAT"
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    assert.equal(slimMod.mod.isAnimatedOrVectorImageHeader(staticPngHeader, "image/png", "static.png"), false);
    // Animated WebP: RIFF + WEBP + VP8X with animation bit (0x02) set at byte 20
    const animWebp = new Uint8Array(24);
    animWebp.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    animWebp.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    animWebp.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
    animWebp[20] = 0x02;
    assert.equal(slimMod.mod.isAnimatedOrVectorImageHeader(animWebp, "image/webp", "motion.webp"), true);

    const svgBlob = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: "image/svg+xml" });
    const passthrough = await slimMod.mod.slimOutboundReferenceImageBlob(svgBlob, "vector.svg");
    assert.equal(passthrough.slimmed, false);
    assert.equal(passthrough.mimeType, "image/svg+xml");
});

test("方案一：视频多参考并发上传 + 全阶段进度推送 + 节点状态不再误丢本地 taskId 进度", async (t) => {
    const videoMod = await bundleTs("web/src/services/api/video.ts", "qg-vid-parallel-");
    const cardsMod = await bundleTs("web/src/lib/canvas/canvas-generation-cards.ts", "qg-cards-prog-");
    const fsMod = await bundleTs("web/src/services/file-storage.ts", "qg-fs-mem-");
    t.after(() => {
        videoMod.cleanup();
        cardsMod.cleanup();
        fsMod.cleanup();
    });

    // Fix Bug check: local node card has card.taskId === undefined while progress carries upstream taskId
    const timing = cardsMod.mod.canvasGenerationStatusTiming(
        { id: "card-1", kind: "video", status: "loading", startedAt: 1000 },
        true,
        5000,
        { stage: "accepted", taskId: "upstream_vid_999", taskStatus: "queued" },
    );
    assert.equal(timing.runtime?.stage, "accepted");
    assert.equal(timing.runtime?.taskId, "upstream_vid_999");

    // Seed two large local files via data URL / server so upload takes 90ms each
    let uploadTimes = [];
    let activeUploads = 0;
    let peakConcurrency = 0;
    let createdPayload = null;
    const srv = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        if (req.url === "/ref-a.mp4") {
            res.writeHead(200, { "content-type": "video/mp4" });
            res.end(Buffer.from("FAKE_MP4_DATA"));
            return;
        }
        if (req.url === "/ref-a.mp3") {
            res.writeHead(200, { "content-type": "audio/mpeg" });
            res.end(Buffer.from("FAKE_MP3_DATA"));
            return;
        }
        if (req.url === "/v1/media/upload" && req.method === "POST") {
            activeUploads += 1;
            peakConcurrency = Math.max(peakConcurrency, activeUploads);
            uploadTimes.push(Date.now());
            await new Promise((r) => setTimeout(r, 80));
            activeUploads -= 1;
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ url: `https://cdn.example.com/asset-${uploadTimes.length}` }));
            return;
        }
        if (req.url === "/v1/videos" && req.method === "POST") {
            createdPayload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "vid_parallel_1", status: "queued" }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });

    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const progressEvents = [];
    const tinyPngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const task = await videoMod.mod.createVideoGenerationTask(
        {
            channelMode: "local",
            baseUrl,
            apiKey: "sk-qg-parallel",
            apiFormat: "openai",
            model: "qiguang-official::seedance2.5-A@便宜",
            videoModel: "qiguang-official::seedance2.5-A@便宜",
            vquality: "720p",
            videoSeconds: "5",
            videoGenerateAudio: "true",
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光中转站",
                    enabled: true,
                    baseUrl,
                    apiKey: "sk-qg-parallel",
                    apiFormat: "openai",
                    models: [{ id: "seedance2.5-A@便宜", name: "seedance2.5-A", capability: "video", protocol: "openai", selected: true }],
                },
            ],
            models: [],
        },
        "并发展示测试",
        [{ id: "img-1", name: "ref.png", type: "image/png", dataUrl: tinyPngDataUrl }],
        {
            videos: [{ id: "vid-1", name: "ref.mp4", type: "video/mp4", url: `${baseUrl}/ref-a.mp4` }],
            audios: [{ id: "aud-1", name: "ref.mp3", type: "audio/mpeg", url: `${baseUrl}/ref-a.mp3` }],
            onProgress: (ev) => progressEvents.push(ev),
        },
    );

    assert.equal(task.id, "vid_parallel_1");
    assert.ok(peakConcurrency >= 2, `期望图/视频/音频并发上传，实际并发峰值=${peakConcurrency}`);
    assert.equal(createdPayload.references.length, 3);
    assert.equal(progressEvents[0]?.stage, "preparing");
    assert.equal(progressEvents[0]?.referenceTotal, 3);
    assert.ok(progressEvents.some((e) => e.stage === "preparing" && e.referenceCompleted === 3));
    assert.ok(progressEvents.some((e) => e.stage === "submitting"));
    assert.ok(progressEvents.some((e) => e.stage === "accepted" && e.taskId === "vid_parallel_1"));
});

test("方案一：local-proxy 外网常规请求自动走注入的 fetchImpl（系统代理），回环与自定义 Cookie 走原生 fetch", async (t) => {
    const { startLocalProxyServer, selectProxyFetch } = require(path.resolve("electron/local-proxy.cjs"));

    const loopbackSrv = http.createServer((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ source: "loopback-native" }));
    });
    await new Promise((r) => loopbackSrv.listen(0, "127.0.0.1", r));
    t.after(() => {
        loopbackSrv.closeAllConnections?.();
        loopbackSrv.close();
    });

    const customCalls = [];
    const customFetch = async (url, init) => {
        customCalls.push({ url, method: init.method });
        return new Response(JSON.stringify({ source: "chromium-net-fetch" }), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    };

    // Unit check for selectProxyFetch bypass policy
    assert.equal(selectProxyFetch(customFetch, "https://api.example.com/v1/images", { headers: { Authorization: "Bearer k" } }, false), customFetch);
    assert.equal(selectProxyFetch(customFetch, "http://127.0.0.1:8080/v1/images", { headers: {} }, false), fetch);
    assert.equal(selectProxyFetch(customFetch, "https://api.example.com/v1/images", { headers: { Cookie: "sid=1" } }, false), fetch);
    assert.equal(selectProxyFetch(customFetch, "https://api.example.com/v1/upload", { headers: {} }, true), fetch);

    const proxy = await startLocalProxyServer({ fetchImpl: customFetch });
    t.after(() => proxy.close());

    const extRes = await fetch(`${proxy.proxyBaseUrl}/https://remote.example.com/v1/models`);
    assert.equal(extRes.status, 200);
    assert.deepEqual(await extRes.json(), { source: "chromium-net-fetch" });
    assert.equal(customCalls.length, 1);
    assert.equal(customCalls[0].url, "https://remote.example.com/v1/models");

    const localRes = await fetch(`${proxy.proxyBaseUrl}/http://127.0.0.1:${loopbackSrv.address().port}/ping`);
    assert.equal(localRes.status, 200);
    assert.deepEqual(await localRes.json(), { source: "loopback-native" });
    assert.equal(customCalls.length, 1);
});

test("自适应视频瘦身：内置 FFmpeg 识别合规小 MP4 直通、超规格 2K60 帧 MOV 自适应转 1080p30 H.264 MP4 并命中缓存", async (t) => {
    const { execFileSync } = require("node:child_process");
    const {
        resolveFfmpegBinaryPath,
        probeVideoWithFfmpeg,
        createVideoTranscoder,
    } = require(path.resolve("electron/media/video-transcoder.cjs"));

    const ffmpegPath = resolveFfmpegBinaryPath();
    assert.ok(ffmpegPath, "内置 FFmpeg 应可用");

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-vid-transcode-"));
    const mediaDir = path.join(tmpRoot, "media");
    const cacheDir = path.join(tmpRoot, "cache");
    const srcDir = path.join(tmpRoot, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    const repo = createMediaRepository(mediaDir);
    const transcoder = createVideoTranscoder({ cacheDir, getMediaRepo: () => repo });

    // 1. Small standard 640x360 24fps H.264 MP4 -> should skip transcode (already-compact-compatible)
    const smallMp4Path = path.join(srcDir, "small.mp4");
    execFileSync(
        ffmpegPath,
        ["-y", "-f", "lavfi", "-i", "color=c=blue:s=640x360:r=24:d=0.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", smallMp4Path],
        { windowsHide: true, stdio: "ignore" },
    );
    const smallStored = await repo.importFromDiskFile({
        storageKey: "video:small-ok-1",
        sourcePath: smallMp4Path,
        mimeType: "video/mp4",
    });
    const smallRes = await transcoder.prepareOutboundVideo({
        requestId: "req-small-1",
        storageKey: smallStored.storageKey,
        fileName: "small.mp4",
        mimeType: "video/mp4",
    });
    assert.equal(smallRes.ok, true);
    assert.equal(smallRes.slimmed, false);
    assert.equal(smallRes.reason, "already-compact-compatible");

    // 2. Oversized 2560x1440 60fps MOV -> should transcode into <=1920x1080, 30fps, H.264 MP4 & cache result
    const bigMovPath = path.join(srcDir, "big_2k60.mov");
    execFileSync(
        ffmpegPath,
        ["-y", "-f", "lavfi", "-i", "testsrc2=s=2560x1440:r=60:d=0.4", "-c:v", "mpeg4", "-q:v", "3", bigMovPath],
        { windowsHide: true, stdio: "ignore" },
    );
    const bigStored = await repo.importFromDiskFile({
        storageKey: "video:big-mov-1",
        sourcePath: bigMovPath,
        mimeType: "video/quicktime",
    });
    const firstOut = await transcoder.prepareOutboundVideo({
        requestId: "req-big-1",
        storageKey: bigStored.storageKey,
        fileName: "big_2k60.mov",
        mimeType: "video/quicktime",
    });
    assert.equal(firstOut.ok, true);
    assert.equal(firstOut.slimmed, true);
    assert.equal(firstOut.fileName, "big_2k60.mp4");
    assert.equal(firstOut.mimeType, "video/mp4");

    const cachedFilePath = transcoder.resolveOutboundCacheFilePath(firstOut.cacheFileName);
    assert.ok(cachedFilePath && fs.existsSync(cachedFilePath));
    const probedOut = await probeVideoWithFfmpeg(ffmpegPath, cachedFilePath);
    assert.equal(probedOut.videoCodec, "h264");
    assert.equal(probedOut.pixelFormat, "yuv420p");
    assert.equal(probedOut.width, 1920);
    assert.equal(probedOut.height, 1080);
    assert.ok(probedOut.fps && probedOut.fps <= 30.1, `期望降帧到 <=30fps，实际=${probedOut.fps}`);

    // Second call with identical file hits disk cache immediately
    const secondOut = await transcoder.prepareOutboundVideo({
        requestId: "req-big-2",
        storageKey: bigStored.storageKey,
        fileName: "big_2k60.mov",
        mimeType: "video/quicktime",
    });
    assert.equal(secondOut.cacheFileName, firstOut.cacheFileName);
    assert.equal(secondOut.bytes, firstOut.bytes);
});

test("自适应图片策略（JPEG/WebP 4MB 免重压、PNG 1.5MB 阈值）且上游体积超限报错原样透传展示", async (t) => {
    const slimMod = await bundleTs("web/src/lib/outbound-image-slim.ts", "qg-img-adapt-");
    const imageApiMod = await bundleTs("web/src/services/api/image.ts", "qg-img-err-");
    t.after(() => {
        slimMod.cleanup();
        imageApiMod.cleanup();
    });

    assert.equal(slimMod.mod.isAlreadyCompressedImageFormat("image/jpeg", "photo.jpg"), true);
    assert.equal(slimMod.mod.isAlreadyCompressedImageFormat("image/webp", "pic.webp"), true);
    assert.equal(slimMod.mod.isAlreadyCompressedImageFormat("image/png", "raw.png"), false);

    const jpgPolicy = slimMod.mod.resolveAdaptiveImagePolicy("image/jpeg", "photo.jpg", 1800);
    assert.equal(jpgPolicy.sizeThresholdBytes, 4 * 1024 * 1024);
    const pngPolicy = slimMod.mod.resolveAdaptiveImagePolicy("image/png", "raw.png", 2200);
    assert.equal(pngPolicy.sizeThresholdBytes, Math.round(1.5 * 1024 * 1024));
    assert.equal(pngPolicy.quality, 0.93);

    // Upstream returns explicit file-size limit error -> exact upstream error message surfaces cleanly
    const srv = http.createServer(async (req, res) => {
        for await (const _chunk of req) { /* drain */ }
        if (req.url === "/v1/images/edits") {
            res.writeHead(413, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "单个参考文件超过该中转站 10MB 大小限制，请裁剪后重试" } }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });

    const tinyPngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await assert.rejects(
        () =>
            imageApiMod.mod.requestEdit(
                {
                    channelMode: "local",
                    baseUrl: `http://127.0.0.1:${srv.address().port}`,
                    apiKey: "sk-test-err",
                    apiFormat: "openai",
                    model: "gpt-image-1",
                    imageModel: "gpt-image-1",
                    systemPrompt: "",
                    imageAspectRatio: "auto",
                    background: "",
                    count: "1",
                    size: "1024x1024",
                    quality: "auto",
                    channels: [],
                    models: [],
                },
                "重绘背景",
                [{ id: "r1", name: "big.png", type: "image/png", dataUrl: tinyPngDataUrl }],
            ),
        (err) => err instanceof Error && err.message.includes("单个参考文件超过该中转站 10MB 大小限制"),
    );
});

test("本地画布去重：重复导入图/视频共享原件、识别历史旧随机键、且右键复制图片再 Ctrl+V 零拷贝复用原文件", async (t) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-local-dedup-"));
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

    // Bundle modules BEFORE mounting `window` mock so module-level listeners do not choke on partial globals
    const imgStorageMod = await bundleTs("web/src/services/image-storage.ts", "qg-dedup-img-");
    const fileStorageMod = await bundleTs("web/src/services/file-storage.ts", "qg-dedup-file-");
    const importMod = await bundleTs("web/src/pages/canvas/canvas-file-import.ts", "qg-dedup-imp-");
    const originMod = await bundleTs("web/src/services/clipboard-image-origin.ts", "qg-dedup-orig-");

    t.after(() => {
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
        if (prevLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = prevLocalStorage;
        imgStorageMod.cleanup();
        fileStorageMod.cleanup();
        importMod.cleanup();
        originMod.cleanup();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    Object.defineProperty(globalThis, "window", {
        value: {
            setTimeout,
            clearTimeout,
            addEventListener: () => {},
            removeEventListener: () => {},
            desktopApi: {
                isDesktop: true,
                getRuntimeInfo: () => ({ isDesktop: true, mediaUrlPrefix: "qiguang://media/" }),
                writeMediaFile: (p) => repo.putMedia(p),
                beginMediaWrite: (p) => repo.beginWrite(p),
                appendMediaWriteChunk: (p) => repo.appendChunk(p),
                commitMediaWrite: (p) => repo.commitWrite(p),
                abortMediaWrite: (p) => repo.abortWrite(p),
                readMediaFile: (k) => repo.readMedia(k),
                hasMediaFile: async (k) => repo.statMedia(k),
                findMediaByHash: async (p) => repo.findByContentHash(p),
                listMediaKeys: async () => repo.listKeys(),
                deleteMediaFiles: (keys) => repo.deleteMedia(keys),
            },
        },
        configurable: true,
        writable: true,
    });

    const countPhysicalMediaFiles = () =>
        fs.readdirSync(mediaDir).filter((name) => name !== "media-index.json" && !name.endsWith(".tmp")).length;

    const validPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=",
        "base64",
    );
    const validMp4 = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x18]),
        Buffer.from("ftypisom", "ascii"),
        Buffer.from([0x00, 0x00, 0x02, 0x00]),
        Buffer.from("isomiso2mp41", "ascii"),
        Buffer.alloc(16, 0x00),
    ]);

    // 1. Repeated imports of same image and video reuse exact storageKey with 1 physical file each
    const img1 = await imgStorageMod.mod.storeImageBlob(new Blob([validPng], { type: "image/png" }));
    const img2 = await imgStorageMod.mod.storeImageBlob(new Blob([validPng], { type: "image/png" }));
    assert.equal(img1.storageKey, img2.storageKey);
    assert.equal(img1.deduplicated, false);
    assert.equal(img2.deduplicated, true);

    const vid1 = await fileStorageMod.mod.storeMediaBlob(new Blob([validMp4], { type: "video/mp4" }), { prefix: "video" });
    const vid2 = await fileStorageMod.mod.storeMediaBlob(new Blob([validMp4], { type: "video/mp4" }), { prefix: "video" });
    assert.equal(vid1.storageKey, vid2.storageKey);
    assert.equal(vid1.deduplicated, false);
    assert.equal(vid2.deduplicated, true);
    assert.equal(countPhysicalMediaFiles(), 2);

    // 2. Legacy random storageKey (pre-index sha256) is discovered & reused by hash without creating a duplicate file
    const secondPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
    );
    await repo.putMedia({ storageKey: "image:legacy-random-01", bytes: secondPng, mimeType: "image/png" });
    // Simulate legacy media-index entry lacking sha256
    const indexPath = path.join(mediaDir, "media-index.json");
    const rawIdx = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    delete rawIdx.items["image:legacy-random-01"].sha256;
    fs.writeFileSync(indexPath, JSON.stringify(rawIdx), "utf8");
    const repoReloaded = createMediaRepository(mediaDir);
    globalThis.window.desktopApi.findMediaByHash = async (p) => repoReloaded.findByContentHash(p);
    globalThis.window.desktopApi.hasMediaFile = async (k) => repoReloaded.statMedia(k);
    globalThis.window.desktopApi.readMediaFile = (k) => repoReloaded.readMedia(k);
    globalThis.window.desktopApi.listMediaKeys = async () => repoReloaded.listKeys();

    const matchedLegacy = await imgStorageMod.mod.storeImageBlob(new Blob([secondPng], { type: "image/png" }));
    assert.equal(matchedLegacy.storageKey, "image:legacy-random-01");
    assert.equal(matchedLegacy.deduplicated, true);
    assert.equal(countPhysicalMediaFiles(), 3);

    // 3. Copy JPG node to OS clipboard (re-encoded by OS as PNG) -> Ctrl+V paste matches original JPG storageKey with 0 new files
    const fakeJpgBytes = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]),
        Buffer.from([0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]),
        Buffer.alloc(16, 0x00),
    ]);
    const origJpgStored = await repoReloaded.putMedia({
        storageKey: "image:orig-jpg-99",
        bytes: fakeJpgBytes,
        mimeType: "image/jpeg",
    });
    assert.equal(countPhysicalMediaFiles(), 4);

    // Simulate OS returning transcoded PNG bytes on paste, marked with matched clipboard origin
    const pastedOsPngFile = new File([validPng], "clipboard.png", { type: "image/png" });
    originMod.mod.markClipboardImageOrigin(pastedOsPngFile, {
        storageKey: origJpgStored.storageKey,
        mimeType: "image/jpeg",
        bytes: fakeJpgBytes.length,
    });
    const signal = new AbortController().signal;
    const filesBeforePaste = countPhysicalMediaFiles();
    const applyPasted = await importMod.mod.prepareCanvasFile(pastedOsPngFile, signal, { projectId: "proj-dup-1", userId: "local" });
    const pastedNode = applyPasted({ x: 300, y: 300 });
    assert.equal(pastedNode.metadata?.storageKey, "image:orig-jpg-99");
    assert.equal(pastedNode.metadata?.mimeType, "image/jpeg");
    assert.equal(countPhysicalMediaFiles(), filesBeforePaste, "复制 JPG 图片后再粘贴回画布不应多出新文件");
});
