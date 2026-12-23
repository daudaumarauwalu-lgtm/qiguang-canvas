import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const { startLocalProxyServer } = require(path.resolve("electron/local-proxy.cjs"));

function installStorageMock() {
    const map = new Map();
    const memStorage = {
        getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
        setItem: (k, v) => {
            map.set(String(k), String(v));
        },
        removeItem: (k) => {
            map.delete(String(k));
        },
        clear: () => {
            map.clear();
        },
    };
    Object.defineProperty(globalThis, "localStorage", { value: memStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: memStorage, configurable: true, writable: true });
}

async function bundleTsModule(entryRelPath, prefix) {
    installStorageMock();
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

function startMockRelay(handler) {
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

async function readReqBuffer(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
}

function buildQiguangTestConfig(baseUrl, proxyUrl, extra = {}) {
    const channel = {
        id: "qiguang-official",
        name: "栖光中转站",
        builtIn: true,
        enabled: true,
        baseUrl,
        apiKey: "sk-mock-test",
        apiFormat: "openai",
        timeoutMs: 300000,
        models: [
            { id: "gemini-nano-banana-2.1@稳定", name: "gemini-nano-banana-2.1", capability: "image", protocol: "openai", group: "稳定", selected: true },
            { id: "midjourney@稳定", name: "midjourney", capability: "image", protocol: "openai", group: "稳定", selected: true },
            { id: "seedance2.5-A@稳定", name: "seedance2.5-A", capability: "video", protocol: "openai", group: "稳定", selected: true },
            { id: "happywan@稳定", name: "happywan", capability: "video", protocol: "openai", group: "稳定", selected: true },
            { id: "seed-audio-1.5@稳定", name: "seed-audio-1.5", capability: "audio", protocol: "openai", group: "稳定", selected: true },
            { id: "deepseek-chat@稳定", name: "deepseek-chat", capability: "text", protocol: "openai", group: "稳定", selected: true },
        ],
    };
    return {
        channelMode: "local",
        baseUrl,
        apiKey: "sk-mock-test",
        apiFormat: "openai",
        channels: [channel],
        model: "qiguang-official::gemini-nano-banana-2.1@稳定",
        imageModel: "qiguang-official::gemini-nano-banana-2.1@稳定",
        videoModel: "qiguang-official::seedance2.5-A@稳定",
        textModel: "qiguang-official::deepseek-chat@稳定",
        audioModel: "qiguang-official::seed-audio-1.5@稳定",
        imageVariantId: "",
        videoVariantId: "",
        imageAspectRatio: "16:9",
        videoAspectRatio: "16:9",
        audioVoice: "alloy",
        audioFormat: "mp3",
        audioSpeed: "1",
        audioInstructions: "",
        audioLane: "",
        audioCardId: "",
        audioMusicMode: "adaptive",
        audioLyrics: "",
        audioSubtitleEnable: "true",
        audioVoiceAction: "speech_synthesis",
        audioVoiceSourceMode: "library",
        audioVoiceSourceType: "",
        audioVoiceLibraryEntryId: "",
        audioCloneSampleAssetId: "",
        audioVolume: "50",
        audioRate: "1",
        audioPitch: "1",
        audioLanguageHint: "zh",
        audioCloneConsentConfirmed: "false",
        videoSeconds: "5",
        vquality: "720",
        videoGenerateAudio: "true",
        videoWatermark: "false",
        videoMode: "frames",
        systemPrompt: "",
        reasoningEffort: "auto",
        models: [],
        quality: "auto",
        size: "2K",
        background: "",
        count: "1",
        canvasImageCount: "1",
        proxyEnabled: true,
        proxyUrl,
        ...extra,
    };
}

const tinyPngDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=";

test("图片 1k/2k/4k 与 9 种比例全部通过 16 倍数与像素边界校验且可成功生图", async () => {
    const mediaBundle = await bundleTsModule("web/src/lib/media-size.ts", "qg-media-size-");
    const imageBundle = await bundleTsModule("web/src/services/api/image.ts", "qg-img-api-");
    const configBundle = await bundleTsModule("web/src/stores/use-config-store.ts", "qg-cfg-store-");

    const { computeMediaSize, inferMediaRatio, inferMediaScale, mediaRatioOptions, parsePixelSize } = mediaBundle.mod;
    const { requestGeneration } = imageBundle.mod;
    const { useConfigStore } = configBundle.mod;

    const capturedSizes = [];
    const relay = await startMockRelay(async (req, res) => {
        if (req.url === "/v1/images/generations" && req.method === "POST") {
            const body = JSON.parse((await readReqBuffer(req)).toString("utf8"));
            capturedSizes.push(body.size);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [{ b64_json: "iVBORw0KGgo=" }] }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    const proxy = await startLocalProxyServer();
    useConfigStore.setState((s) => ({ config: { ...s.config, proxyEnabled: true, proxyUrl: proxy.proxyBaseUrl } }));

    try {
        const scales = ["1k", "2k", "4k"];
        const ratios = mediaRatioOptions.filter((r) => r.value !== "auto").map((r) => r.value);
        for (const scale of scales) {
            for (const ratio of ratios) {
                const sizeStr = computeMediaSize(scale, ratio);
                const parsed = parsePixelSize(sizeStr);
                assert.ok(parsed, `${scale} + ${ratio} 应得出像素尺寸，实际为 ${sizeStr}`);
                assert.equal(parsed.width % 16, 0, `${sizeStr} width 必须是 16 的倍数`);
                assert.equal(parsed.height % 16, 0, `${sizeStr} height 必须是 16 的倍数`);
                assert.ok(Math.max(parsed.width, parsed.height) <= 3840, `${sizeStr} 长边超限`);
                const pixels = parsed.width * parsed.height;
                assert.ok(pixels >= 655360 && pixels <= 8294400, `${sizeStr} 总像素 ${pixels} 超出范围`);
                assert.equal(inferMediaScale(sizeStr), scale, `${sizeStr} 应反向识别为 ${scale}`);
                assert.equal(inferMediaRatio(sizeStr), ratio, `${sizeStr} 应反向识别为 ${ratio}`);
            }
        }

        // Verify problematic combinations directly trigger successful network generation
        for (const [scale, ratio] of [
            ["1k", "16:9"],
            ["1k", "3:2"],
            ["4k", "1:1"],
            ["4k", "21:9"],
        ]) {
            const cfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
                size: computeMediaSize(scale, ratio),
                imageAspectRatio: ratio,
            });
            const result = await requestGeneration(cfg, "一个杯子");
            assert.equal(result.images.length, 1);
        }
        assert.equal(capturedSizes.length, 4);
    } finally {
        await proxy.close();
        await relay.close();
        mediaBundle.cleanup();
        imageBundle.cleanup();
        configBundle.cleanup();
    }
});

test("从 Midjourney 切回普通生图模型保留 2K 与老节点非对齐尺寸不会崩溃，且缺失上游渠道 Key 返回通俗说明", async () => {
    const imageBundle = await bundleTsModule("web/src/services/api/image.ts", "qg-img-switch-");
    const configBundle = await bundleTsModule("web/src/stores/use-config-store.ts", "qg-cfg-switch-");
    const { requestGeneration } = imageBundle.mod;
    const { useConfigStore } = configBundle.mod;

    const capturedBodies = [];
    const relay = await startMockRelay(async (req, res) => {
        if (req.url === "/v1/images/generations" && req.method === "POST") {
            const body = JSON.parse((await readReqBuffer(req)).toString("utf8"));
            capturedBodies.push(body);
            if (body.prompt.includes("触发缺Key测试")) {
                res.writeHead(400, { "content-type": "application/json" });
                res.end(
                    JSON.stringify({
                        error: { message: "图片模型 'gemini-nano-banana-2.1' 尚未配置上游渠道 Key" },
                    }),
                );
                return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [{ url: `${relay.baseUrl}/out.png` }] }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    const proxy = await startLocalProxyServer();
    useConfigStore.setState((s) => ({ config: { ...s.config, proxyEnabled: true, proxyUrl: proxy.proxyBaseUrl } }));

    try {
        // Case 1: Leftover Midjourney scale token size="2K" + imageAspectRatio="16:9"
        const mjLeftoverCfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
            size: "2K",
            imageAspectRatio: "16:9",
        });
        const res1 = await requestGeneration(mjLeftoverCfg, "一只猫");
        assert.equal(res1.images[0].dataUrl, `${relay.baseUrl}/out.png`);
        assert.match(capturedBodies[0].size, /^\d+x\d+$/);
        assert.equal(Object.prototype.hasOwnProperty.call(capturedBodies[0], "output_format"), false);
        assert.equal(Object.prototype.hasOwnProperty.call(capturedBodies[0], "response_format"), false);

        // Case 2: Legacy node with out-of-range / unaligned pixel sizes
        for (const legacySize of ["1024x576", "1024x683", "3840x3840"]) {
            const legacyCfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, { size: legacySize });
            const resLegacy = await requestGeneration(legacyCfg, "一只狗");
            assert.equal(resLegacy.images.length, 1);
        }

        // Case 3: Missing upstream channel Key error should include plain-language guidance
        const errCfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, { size: "2K", imageAspectRatio: "1:1" });
        await assert.rejects(
            () => requestGeneration(errCfg, "触发缺Key测试"),
            (err) => {
                assert.match(err.message, /尚未配置上游渠道 Key/);
                assert.match(err.message, /您的软件密钥已生效/);
                assert.match(err.message, /中转站后台暂未给该模型配置供货渠道密钥/);
                return true;
            },
        );
    } finally {
        await proxy.close();
        await relay.close();
        imageBundle.cleanup();
        configBundle.cleanup();
    }
});

test("栖光渠道 Midjourney 垫图编辑直接走 multipart /v1/images/edits（不绕路上传图床），文字对话优先 /chat/completions 并支持 404 回退 /responses", async () => {
    const imageBundle = await bundleTsModule("web/src/services/api/image.ts", "qg-img-edit-chat-");
    const configBundle = await bundleTsModule("web/src/stores/use-config-store.ts", "qg-cfg-edit-chat-");
    const qgMediaBundle = await bundleTsModule("web/src/services/api/qiguang-media.ts", "qg-media-helper-");
    const { requestEdit, requestImageQuestion } = imageBundle.mod;
    const { useConfigStore } = configBundle.mod;
    const { resolveQiguangReferenceUrl, clearQiguangMediaUploadCache } = qgMediaBundle.mod;

    let uploadCount = 0;
    let mjEditContentType = "";
    let mjEditBodyText = "";
    let chatMode = "stream";
    const chatPathsHit = [];

    const relay = await startMockRelay(async (req, res) => {
        if (req.url === "/v1/media/upload" && req.method === "POST") {
            await readReqBuffer(req);
            uploadCount += 1;
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ url: `https://cdn.example.com/upload-${uploadCount}.png` }));
            return;
        }
        if (req.url === "/v1/images/edits" && req.method === "POST") {
            mjEditContentType = String(req.headers["content-type"] || "");
            mjEditBodyText = (await readReqBuffer(req)).toString("latin1");
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    data: [
                        { url: "https://cdn.example.com/mj1.png" },
                        { url: "https://cdn.example.com/mj2.png" },
                        { url: "https://cdn.example.com/mj3.png" },
                        { url: "https://cdn.example.com/mj4.png" },
                    ],
                }),
            );
            return;
        }
        if (req.url === "/v1/chat/completions" && req.method === "POST") {
            chatPathsHit.push("/v1/chat/completions");
            await readReqBuffer(req);
            if (chatMode === "fallback404") {
                res.writeHead(404, { "content-type": "application/json" });
                res.end(JSON.stringify({ error: { message: "not found" } }));
                return;
            }
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
            res.write('data: {"choices":[{"delta":{"content":"你好，"}}]}\n\n');
            res.write('data: {"choices":[{"delta":{"content":"栖光！"}}]}\n\n');
            res.end("data: [DONE]\n\n");
            return;
        }
        if (req.url === "/v1/responses" && req.method === "POST") {
            chatPathsHit.push("/v1/responses");
            await readReqBuffer(req);
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
            res.write('data: {"type":"response.output_text.delta","delta":"回退响应成功"}\n\n');
            res.end("data: [DONE]\n\n");
            return;
        }
        res.writeHead(404);
        res.end();
    });
    const proxy = await startLocalProxyServer();
    useConfigStore.setState((s) => ({ config: { ...s.config, proxyEnabled: true, proxyUrl: proxy.proxyBaseUrl } }));

    try {
        const mjCfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
            model: "qiguang-official::midjourney@稳定",
            imageModel: "qiguang-official::midjourney@稳定",
            imageAspectRatio: "16:9",
            size: "1K",
        });
        const editRes = await requestEdit(mjCfg, "赛博朋克风格", [
            { id: "r1", name: "ref.png", type: "image/png", dataUrl: tinyPngDataUrl },
        ]);
        assert.equal(uploadCount, 0, "Midjourney reference edit must NOT detour through /v1/media/upload");
        assert.match(mjEditContentType, /multipart\/form-data/i);
        assert.equal(mjEditBodyText.includes('name="image"'), true);
        assert.equal(mjEditBodyText.includes("--v 8.2"), true);
        assert.equal(editRes.images.length, 4);

        // Verify shared resolveQiguangReferenceUrl helper (passthrough, fresh upload, cache hit)
        clearQiguangMediaUploadCache();
        let prepareCalls = 0;
        const passUrl = await resolveQiguangReferenceUrl({
            config: { baseUrl: relay.baseUrl, apiKey: mjCfg.apiKey },
            publicUrl: "https://public.example.com/a.png",
            cacheKey: "pub:1",
            defaultFileName: "a.png",
            prepareFile: async () => {
                prepareCalls += 1;
                return new File([Buffer.from("x")], "a.png", { type: "image/png" });
            },
        });
        assert.equal(passUrl, "https://public.example.com/a.png");
        assert.equal(prepareCalls, 0);
        assert.equal(uploadCount, 0);

        const freshUrl = await resolveQiguangReferenceUrl({
            config: { baseUrl: relay.baseUrl, apiKey: mjCfg.apiKey },
            cacheKey: "vid:local-1",
            defaultFileName: "ref.mp4",
            prepareFile: async () => {
                prepareCalls += 1;
                return new File([Buffer.from("mp4data")], "ref.mp4", { type: "video/mp4" });
            },
        });
        assert.equal(freshUrl, "https://cdn.example.com/upload-1.png");
        assert.equal(prepareCalls, 1);
        assert.equal(uploadCount, 1);

        const cachedUrl = await resolveQiguangReferenceUrl({
            config: { baseUrl: relay.baseUrl, apiKey: mjCfg.apiKey },
            cacheKey: "vid:local-1",
            defaultFileName: "ref.mp4",
            prepareFile: async () => {
                prepareCalls += 1;
                throw new Error("prepareFile must not be called on cache hit");
            },
        });
        assert.equal(cachedUrl, "https://cdn.example.com/upload-1.png");
        assert.equal(prepareCalls, 1);
        assert.equal(uploadCount, 1);

        const deltas1 = [];
        const text1 = await requestImageQuestion(
            buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl),
            [{ role: "user", content: "hi" }],
            (d) => deltas1.push(d),
        );
        assert.equal(text1, "你好，栖光！");
        assert.deepEqual(chatPathsHit, ["/v1/chat/completions"]);

        chatMode = "fallback404";
        chatPathsHit.length = 0;
        const deltas2 = [];
        const text2 = await requestImageQuestion(
            buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl),
            [{ role: "user", content: "hi again" }],
            (d) => deltas2.push(d),
        );
        assert.equal(text2, "回退响应成功");
        assert.deepEqual(chatPathsHit, ["/v1/chat/completions", "/v1/responses"]);
    } finally {
        clearQiguangMediaUploadCache();
        await proxy.close();
        await relay.close();
        qgMediaBundle.cleanup();
        imageBundle.cleanup();
        configBundle.cleanup();
    }
});

test("栖光视频与音频生成：支持 4K/45s/JSON references/metadata.url 与 /v1/audio/generations 配音轮询", async () => {
    const videoBundle = await bundleTsModule("web/src/services/api/video.ts", "qg-vid-api-");
    const audioBundle = await bundleTsModule("web/src/services/api/audio.ts", "qg-aud-api-");
    const configBundle = await bundleTsModule("web/src/stores/use-config-store.ts", "qg-cfg-media-");
    const { requestVideoGeneration } = videoBundle.mod;
    const { requestAudioGeneration } = audioBundle.mod;
    const { useConfigStore } = configBundle.mod;

    const capturedVideoBodies = [];
    let capturedAudioBody = null;
    let capturedIdempotencyKey = "";
    let speechCalls = 0;
    let uploadIdx = 0;

    const relay = await startMockRelay(async (req, res) => {
        if (req.url === "/v1/media/upload" && req.method === "POST") {
            await readReqBuffer(req);
            uploadIdx += 1;
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ url: `https://cdn.example.com/media-${uploadIdx}.bin` }));
            return;
        }
        if (req.url === "/v1/videos" && req.method === "POST") {
            assert.match(String(req.headers["content-type"] || ""), /application\/json/i);
            const body = JSON.parse((await readReqBuffer(req)).toString("utf8"));
            capturedVideoBodies.push(body);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "vid_task_1", status: "queued" }));
            return;
        }
        if (req.url === "/v1/videos/vid_task_1" && req.method === "GET") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "vid_task_1", status: "completed", metadata: { url: "https://cdn.example.com/out.mp4" } }));
            return;
        }
        if (req.url === "/v1/audio/generations" && req.method === "POST") {
            capturedIdempotencyKey = String(req.headers["idempotency-key"] || "");
            capturedAudioBody = JSON.parse((await readReqBuffer(req)).toString("utf8"));
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "aud_task_1", status: "queued" }));
            return;
        }
        if (req.url === "/v1/audio/generations/aud_task_1" && req.method === "GET") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "aud_task_1", status: "completed", metadata: { url: `${relay.baseUrl}/files/out.mp3` } }));
            return;
        }
        if (req.url === "/files/out.mp3" && req.method === "GET") {
            res.writeHead(200, { "content-type": "audio/mpeg" });
            res.end(Buffer.from("FAKE_MP3_BINARY"));
            return;
        }
        if (req.url === "/v1/audio/speech" && req.method === "POST") {
            speechCalls += 1;
            await readReqBuffer(req);
            res.writeHead(200, { "content-type": "audio/mpeg" });
            res.end(Buffer.from("FAKE_TTS_BINARY"));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    const proxy = await startLocalProxyServer();
    useConfigStore.setState((s) => ({ config: { ...s.config, proxyEnabled: true, proxyUrl: proxy.proxyBaseUrl } }));

    try {
        // 1. Seedance 2.5 4K + first/last frame references
        const vid1Cfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
            model: "qiguang-official::seedance2.5-A@稳定",
            videoModel: "qiguang-official::seedance2.5-A@稳定",
            vquality: "4k",
            videoSeconds: "8",
            videoMode: "frames",
            videoAspectRatio: "16:9",
        });
        const vidRes1 = await requestVideoGeneration(vid1Cfg, "镜头推进", [
            { id: "i1", name: "first.png", type: "image/png", dataUrl: tinyPngDataUrl },
            { id: "i2", name: "last.png", type: "image/png", dataUrl: "https://public.example.com/last.png" },
        ]);
        assert.equal(vidRes1.url, "https://cdn.example.com/out.mp4");
        assert.equal(capturedVideoBodies[0].resolution, "4k");
        assert.equal(capturedVideoBodies[0].seconds, 8);
        assert.deepEqual(capturedVideoBodies[0].references, [
            { type: "image", role: "first_frame", source: "https://cdn.example.com/media-1.bin" },
            { type: "image", role: "last_frame", source: "https://public.example.com/last.png" },
        ]);

        // 2. Happywan 45s duration
        const vid2Cfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
            model: "qiguang-official::happywan@稳定",
            videoModel: "qiguang-official::happywan@稳定",
            vquality: "1080p",
            videoSeconds: "45",
        });
        await requestVideoGeneration(vid2Cfg, "长镜头");
        assert.equal(capturedVideoBodies[1].resolution, "1080p");
        assert.equal(capturedVideoBodies[1].seconds, 45);

        // 3. Seed Audio 1.5 with reference video -> /v1/audio/generations uses top-level videos[] & maps @视频1 -> @1
        const audCfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
            model: "qiguang-official::seed-audio-1.5@稳定",
            audioModel: "qiguang-official::seed-audio-1.5@稳定",
        });
        const audioBlob = await requestAudioGeneration(audCfg, "给 @视频1 配温暖女声旁白", {
            videos: [{ id: "v1", name: "clip.mp4", type: "video/mp4", url: "https://public.example.com/clip.mp4" }],
        });
        assert.ok(capturedIdempotencyKey.length > 0, "必须附带 Idempotency-Key");
        assert.equal(capturedAudioBody.model, "seed-audio-1.5");
        assert.equal("references" in capturedAudioBody, false);
        assert.deepEqual(capturedAudioBody.videos, ["https://public.example.com/clip.mp4"]);
        assert.equal(capturedAudioBody.prompt, "给 @1 配温暖女声旁白");
        assert.equal(Buffer.from(await audioBlob.arrayBuffer()).toString("utf8"), "FAKE_MP3_BINARY");

        // 4. Standard OpenAI TTS model still uses /v1/audio/speech
        const ttsCfg = {
            ...buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl),
            channels: [
                {
                    id: "custom-openai",
                    name: "Standard OpenAI",
                    enabled: true,
                    baseUrl: relay.baseUrl,
                    apiKey: "sk-mock-test",
                    apiFormat: "openai",
                    models: [{ id: "tts-1", name: "tts-1", capability: "audio", protocol: "openai", selected: true }],
                },
            ],
            model: "custom-openai::tts-1",
            audioModel: "custom-openai::tts-1",
        };
        const ttsBlob = await requestAudioGeneration(ttsCfg, "hello world");
        assert.equal(speechCalls, 1);
        assert.equal(Buffer.from(await ttsBlob.arrayBuffer()).toString("utf8"), "FAKE_TTS_BINARY");

        // 5. Kling 4.5 single-image is allowed by canvas (gateway handles route conversion & limits); audio ref stays blocked
        const klingCfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
            model: "qiguang-official::kling-4.5-480@便宜",
            videoModel: "qiguang-official::kling-4.5-480@便宜",
            channels: [
                {
                    ...buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl).channels[0],
                    models: [
                        { id: "kling-4.5-480@便宜", name: "kling-4.5-480", capability: "video", protocol: "openai", group: "便宜", selected: true },
                    ],
                },
            ],
        });
        await requestVideoGeneration(klingCfg, "测试单图放行", [
            { id: "k1", name: "only-one.png", type: "image/png", dataUrl: "https://public.example.com/only1.png" },
        ]);
        const lastKlingBody = capturedVideoBodies.at(-1);
        assert.equal(lastKlingBody.resolution, "480p");
        assert.deepEqual(lastKlingBody.references, [
            { type: "image", role: "first_frame", source: "https://public.example.com/only1.png" },
        ]);
        await assert.rejects(
            () =>
                requestVideoGeneration(klingCfg, "测试音频拦截", [], {
                    audios: [{ id: "au1", name: "bgm.mp3", type: "audio/mpeg", url: "https://public.example.com/bgm.mp3" }],
                }),
            /不支持参考音频/,
        );

        // 6. Seed Audio 1.5 upfront guard against mixing image + video
        await assert.rejects(
            () =>
                requestAudioGeneration(audCfg, "混传图片与视频", {
                    images: [{ id: "im1", name: "a.png", type: "image/png", dataUrl: "https://public.example.com/a.png" }],
                    videos: [{ id: "vd1", name: "b.mp4", type: "video/mp4", url: "https://public.example.com/b.mp4" }],
                }),
            /参考图片不能与参考视频或参考音频同时混用/,
        );

        // 7. Happywan never sends first_frame even if stale videoMode is "frames"
        const hwWithImgCfg = buildQiguangTestConfig(relay.baseUrl, proxy.proxyBaseUrl, {
            model: "qiguang-official::happywan@稳定",
            videoModel: "qiguang-official::happywan@稳定",
            videoMode: "frames",
            vquality: "720p",
            videoSeconds: "5",
        });
        await requestVideoGeneration(hwWithImgCfg, "让图动起来", [
            { id: "hw1", name: "role.png", type: "image/png", dataUrl: "https://public.example.com/role.png" },
        ]);
        const lastHwBody = capturedVideoBodies.at(-1);
        assert.deepEqual(lastHwBody.references, [
            { type: "image", role: "reference", source: "https://public.example.com/role.png" },
        ]);
    } finally {
        await proxy.close();
        await relay.close();
        videoBundle.cleanup();
        audioBundle.cleanup();
        configBundle.cleanup();
    }
});
