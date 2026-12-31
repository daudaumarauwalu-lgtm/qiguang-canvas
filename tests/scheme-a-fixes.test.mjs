import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

async function bundleTs(entryPath, prefix = "qg-scheme-a-") {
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
        },
        define: {
            __APP_VERSION__: '"v1.0.7"',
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

test("方案A：素材直传完整链路（无 Authorization PUT）、秒传复用与 404/503 平滑降级", async (t) => {
    const qgMod = await bundleTs("web/src/services/api/qiguang-media.ts", "qg-direct-up-");
    t.after(() => {
        qgMod.mod.clearQiguangMediaUploadCache();
        qgMod.cleanup();
    });

    const events = [];
    let putAuthHeader = "UNSET";
    let mode = "direct";
    let serverBaseUrl = "";

    const srv = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const bodyBuf = Buffer.concat(chunks);

        if (req.url === "/qiguang/api/media/direct/init" && req.method === "POST") {
            const body = JSON.parse(bodyBuf.toString("utf8"));
            events.push({ step: "init", kind: body.kind, size: body.size, ct: body.content_type, hasSha: /^[a-f0-9]{64}$/.test(body.sha256) });
            if (mode === "not_found") {
                res.writeHead(404, { "content-type": "application/json" });
                res.end(JSON.stringify({ detail: "Not found" }));
                return;
            }
            if (mode === "unavailable") {
                res.writeHead(503, { "content-type": "application/json" });
                res.end(JSON.stringify({ error: { message: "直传暂不可用" } }));
                return;
            }
            if (mode === "reused") {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: true, reused: true, url: "https://media.example.com/refs/reused.mp4", size: body.size, expires_in: 3600 }));
                return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({
                ok: true,
                reused: false,
                upload_id: "ticket-123",
                method: "PUT",
                upload_url: `${serverBaseUrl}/r2-put/file.mp4?sig=abc`,
                headers: { "Content-Type": body.content_type, "x-amz-meta-session": "sess-1" },
                expires_in: 600,
            }));
            return;
        }
        if (req.url.startsWith("/r2-put/") && req.method === "PUT") {
            putAuthHeader = req.headers.authorization;
            events.push({ step: "put", bytes: bodyBuf.length, ct: req.headers["content-type"], meta: req.headers["x-amz-meta-session"] });
            res.writeHead(200);
            res.end();
            return;
        }
        if (req.url === "/qiguang/api/media/direct/complete" && req.method === "POST") {
            const body = JSON.parse(bodyBuf.toString("utf8"));
            events.push({ step: "complete", upload_id: body.upload_id });
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true, url: "https://media.example.com/refs/direct-ok.mp4", size: 8, expires_in: 3600 }));
            return;
        }
        if (req.url === "/v1/media/upload" && req.method === "POST") {
            events.push({ step: "legacy_upload" });
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ url: "https://media.example.com/refs/legacy-ok.mp4" }));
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
    serverBaseUrl = `http://127.0.0.1:${srv.address().port}`;
    const config = { baseUrl: serverBaseUrl, apiKey: "sk-direct-test" };

    // 1. Direct upload happy path (PUT must NOT include Authorization)
    const videoFile = new File([new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])], "demo.mp4", { type: "video/mp4" });
    const directUrl = await qgMod.mod.uploadQiguangMediaFile(config, videoFile, "demo.mp4", { cacheKey: "video:direct-1" });
    assert.equal(directUrl, "https://media.example.com/refs/direct-ok.mp4");
    assert.equal(putAuthHeader, undefined, "PUT to object storage must never carry gateway Authorization header");
    assert.deepEqual(events.map((e) => e.step), ["init", "put", "complete"]);
    assert.equal(events[0].kind, "videos");
    assert.equal(events[0].hasSha, true);
    assert.equal(events[1].meta, "sess-1");

    // 2. Reused fast path (no PUT, no complete)
    events.length = 0;
    mode = "reused";
    const reusedUrl = await qgMod.mod.uploadQiguangMediaFile(config, videoFile, "demo.mp4", { cacheKey: "video:reused-1" });
    assert.equal(reusedUrl, "https://media.example.com/refs/reused.mp4");
    assert.deepEqual(events.map((e) => e.step), ["init"]);

    // 3. 503 fallback to legacy /v1/media/upload
    events.length = 0;
    mode = "unavailable";
    const fb503Url = await qgMod.mod.uploadQiguangMediaFile(config, videoFile, "demo.mp4", { cacheKey: "video:fb-503" });
    assert.equal(fb503Url, "https://media.example.com/refs/legacy-ok.mp4");
    assert.deepEqual(events.map((e) => e.step), ["init", "legacy_upload"]);

    // 4. 404 caches unavailability and falls back directly without re-probing init
    events.length = 0;
    mode = "not_found";
    const fb404Url1 = await qgMod.mod.uploadQiguangMediaFile(config, videoFile, "demo.mp4", { cacheKey: "video:fb-404-1" });
    assert.equal(fb404Url1, "https://media.example.com/refs/legacy-ok.mp4");
    assert.deepEqual(events.map((e) => e.step), ["init", "legacy_upload"]);

    events.length = 0;
    const fb404Url2 = await qgMod.mod.uploadQiguangMediaFile(config, videoFile, "demo.mp4", { cacheKey: "video:fb-404-2" });
    assert.equal(fb404Url2, "https://media.example.com/refs/legacy-ok.mp4");
    assert.deepEqual(events.map((e) => e.step), ["legacy_upload"]);
});

test("方案A：kling-4.5-pack 锁定最多2图首尾帧、muse-video-2.0 支持4-60秒、Seedance2.6控制参数自动剥离重试", async (t) => {
    const presetMod = await bundleTs("web/src/lib/qiguang-relay-preset.ts", "qg-a-preset-");
    const capMod = await bundleTs("web/src/lib/local-video-capabilities.ts", "qg-a-cap-");
    const sizeMod = await bundleTs("web/src/lib/media-size.ts", "qg-a-size-");
    const videoMod = await bundleTs("web/src/services/api/video.ts", "qg-a-video-");
    t.after(() => {
        presetMod.cleanup();
        capMod.cleanup();
        sizeMod.cleanup();
        videoMod.cleanup();
    });

    // 1. /api/pricing sync enforces max_images=2 and modes=["frames"] for kling-4.5-pack
    const parsed = presetMod.mod.parseQiguangPricingResponse({
        success: true,
        auto_groups: ["便宜"],
        usable_group: { 便宜: "便宜" },
        group_ratio: { 便宜: 1 },
        data: [
            {
                model_name: "kling-4.5-pack",
                display_name: "kling-4.5-pack",
                media_kind: "video",
                enable_groups: ["便宜"],
                resolutions: ["480p", "1080p"],
                aspect_ratios: ["16:9", "9:16", "1:1"],
                supports_references: true,
                supports_video_references: false,
                supports_video_edit: false,
                max_images: 2,
            },
        ],
    });
    const klingModel = parsed.models.find((m) => m.name === "kling-4.5-pack");
    assert.deepEqual(klingModel.videoCapabilities.modes, ["frames"]);
    assert.equal(klingModel.videoCapabilities.maxImages, 2);

    const localKlingCaps = capMod.mod.resolveLocalVideoCapabilities({
        channels: [{ id: "qiguang-official", name: "栖光", enabled: true, baseUrl: "https://qiguanghuajing.org", apiKey: "sk", apiFormat: "openai", models: [{ id: "kling-4.5-pack@便宜", name: "kling-4.5-pack", capability: "video", protocol: "openai", selected: true }] }],
        model: "qiguang-official::kling-4.5-pack@便宜",
        videoModel: "",
    });
    assert.deepEqual(localKlingCaps.modes, ["frames"]);
    assert.equal(localKlingCaps.maxImages, 2);

    // 2. Duration ranges: muse-video-2.0 -> 4-60, pixverse -> 5-60
    assert.deepEqual(sizeMod.mod.videoSecondsRangeForModel("muse-video-2.0"), { min: 4, max: 60 });
    assert.deepEqual(sizeMod.mod.videoSecondsRangeForModel("pixverse-v1"), { min: 5, max: 60 });

    // 3. Reject 3 images for kling-4.5-pack before any HTTP call
    let hitCount = 0;
    const bodies = [];
    const srv = http.createServer(async (req, res) => {
        hitCount += 1;
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        bodies.push(body);
        if (body.model === "seedance2.6-flash" && body.generate_audio !== undefined) {
            res.writeHead(502, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Seedance 2.6 does not support these generation controls" } }));
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "sd26_retry_ok", status: "queued" }));
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;

    await assert.rejects(
        () =>
            videoMod.mod.createVideoGenerationTask(
                {
                    channelMode: "local",
                    baseUrl,
                    apiKey: "sk-qg",
                    apiFormat: "openai",
                    model: "qiguang-official::kling-4.5-pack@便宜",
                    videoModel: "qiguang-official::kling-4.5-pack@便宜",
                    videoMode: "frames",
                    vquality: "1080",
                    videoAspectRatio: "16:9",
                    size: "1920x1080",
                    videoSeconds: "5",
                    videoGenerateAudio: "false",
                    channels: [{ id: "qiguang-official", name: "栖光", enabled: true, baseUrl, apiKey: "sk-qg", apiFormat: "openai", models: [klingModel] }],
                    models: [],
                },
                "三图拦截测试",
                [
                    { id: "1", dataUrl: "https://cdn.example.com/1.png" },
                    { id: "2", dataUrl: "https://cdn.example.com/2.png" },
                    { id: "3", dataUrl: "https://cdn.example.com/3.png" },
                ],
            ),
        /最多 2 张图片/,
    );
    assert.equal(hitCount, 0);

    // 3b. kling-4.5 with max_images=9 rejects 10 images with accurate multi-ref wording (no "仅支持首帧或首尾帧")
    const parsedMulti = presetMod.mod.parseQiguangPricingResponse({
        success: true,
        group_ratio: { 稳定: 1 },
        data: [
            {
                model_name: "kling-4.5",
                display_name: "kling-4.5",
                media_kind: "video",
                enable_groups: ["稳定"],
                resolutions: ["480p", "1080p"],
                aspect_ratios: ["16:9", "9:16", "1:1", "adaptive"],
                min_seconds: 4,
                max_seconds: 45,
                max_images: 9,
                supports_references: true,
                supports_video_references: false,
                supports_video_edit: false,
            },
        ],
    });
    const klingMultiModel = parsedMulti.models.find((m) => m.name === "kling-4.5");
    assert.equal(klingMultiModel.videoCapabilities.maxImages, 9);
    await assert.rejects(
        () =>
            videoMod.mod.createVideoGenerationTask(
                {
                    channelMode: "local",
                    baseUrl,
                    apiKey: "sk-qg",
                    apiFormat: "openai",
                    model: "qiguang-official::kling-4.5@稳定",
                    videoModel: "qiguang-official::kling-4.5@稳定",
                    videoMode: "reference",
                    vquality: "480",
                    videoAspectRatio: "adaptive",
                    size: "auto",
                    videoSeconds: "4",
                    videoGenerateAudio: "false",
                    channels: [{ id: "qiguang-official", name: "栖光", enabled: true, baseUrl, apiKey: "sk-qg", apiFormat: "openai", models: [klingMultiModel] }],
                    models: [],
                },
                "十图拦截测试",
                Array.from({ length: 10 }, (_, idx) => ({ id: String(idx + 1), dataUrl: `https://cdn.example.com/${idx + 1}.png` })),
            ),
        (err) => {
            assert.match(err.message, /最多支持 9 张图片/);
            assert.doesNotMatch(err.message, /仅支持首帧或首尾帧/);
            return true;
        },
    );
    assert.equal(hitCount, 0);

    // 4. Auto-strip generate_audio on 502 "Seedance 2.6 does not support these generation controls"
    const task = await videoMod.mod.createVideoGenerationTask(
        {
            channelMode: "local",
            baseUrl,
            apiKey: "sk-qg",
            apiFormat: "openai",
            model: "qiguang-official::seedance2.6-flash@稳定",
            videoModel: "qiguang-official::seedance2.6-flash@稳定",
            videoMode: "reference",
            vquality: "720",
            videoAspectRatio: "16:9",
            size: "1280x720",
            videoSeconds: "5",
            videoGenerateAudio: "true",
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光",
                    enabled: true,
                    baseUrl,
                    apiKey: "sk-qg",
                    apiFormat: "openai",
                    models: [{ id: "seedance2.6-flash@稳定", name: "seedance2.6-flash", capability: "video", protocol: "openai", selected: true }],
                },
            ],
            models: [],
        },
        "控制参数兼容重试",
        [],
    );
    assert.equal(task.id, "sd26_retry_ok");
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].generate_audio, true);
    assert.equal("generate_audio" in bodies[1], false);
});

test("方案A：竖屏视频卡片重试播放/缓存失败/重试封面定位不重叠", () => {
    const hoverSrc = fs.readFileSync(path.resolve("web/src/components/canvas/canvas-hover-video.tsx"), "utf8");
    const recoverySrc = fs.readFileSync(path.resolve("web/src/components/canvas/canvas-background-download-recovery.tsx"), "utf8");

    assert.match(hoverSrc, /bottom-3 left-1\/2 z-20 -translate-x-1\/2[\s\S]*?>重试播放</);
    assert.match(recoverySrc, /data-recovery-variant="overlay"[\s\S]*?left-2\.5 top-2\.5 z-20 flex max-w-\[calc\(100%-64px\)\]/);
});

test("muse-video-2.0：隐藏声音开关、同步 supports_audio_control 且首包不发送 generate_audio", async (t) => {
    const presetMod = await bundleTs("web/src/lib/qiguang-relay-preset.ts", "qg-muse-preset-");
    const capMod = await bundleTs("web/src/lib/local-video-capabilities.ts", "qg-muse-cap-");
    const videoMod = await bundleTs("web/src/services/api/video.ts", "qg-muse-video-");
    const { scrubModelsManifest } = require(path.resolve("electron/agent-mcp-tools.cjs"));
    t.after(() => {
        presetMod.cleanup();
        capMod.cleanup();
        videoMod.cleanup();
    });

    // 1. Local fallback capabilities for muse-video-2.0 and aliases
    for (const alias of ["muse-video-2.0", "muse-video-2.0-edit", "muse-video-2.0-extend", "muse"]) {
        const caps = capMod.mod.resolveLocalVideoCapabilities(
            {
                channels: [
                    {
                        id: "qiguang-official",
                        name: "栖光",
                        enabled: true,
                        baseUrl: "https://qiguanghuajing.org",
                        apiKey: "sk",
                        apiFormat: "openai",
                        models: [{ id: `${alias}@稳定`, name: alias, capability: "video", protocol: "openai", selected: true }],
                    },
                ],
                model: `qiguang-official::${alias}@稳定`,
                videoModel: "",
            },
        );
        assert.equal(caps.supportsAudio, false, alias);
        assert.deepEqual(caps.resolutions, ["720"], alias);
        assert.equal(caps.supportsAdaptiveRatio, false, alias);
    }

    // 2. Live /api/pricing sync respects supports_audio_control and forces false for muse-video-2.0
    const parsed = presetMod.mod.parseQiguangPricingResponse({
        success: true,
        auto_groups: ["稳定"],
        usable_group: { 稳定: "稳定" },
        group_ratio: { 稳定: 1 },
        data: [
            {
                model_name: "muse-video-2.0",
                display_name: "Muse Video 2.0",
                media_kind: "video",
                enable_groups: ["稳定"],
                resolutions: ["720p"],
                aspect_ratios: ["16:9", "9:16"],
                supports_references: true,
                supports_video_references: true,
                supports_video_edit: true,
            },
            {
                model_name: "custom-muted-video",
                display_name: "Custom Muted",
                media_kind: "video",
                enable_groups: ["稳定"],
                resolutions: ["720p"],
                supports_audio_control: false,
            },
            {
                model_name: "custom-audio-video",
                display_name: "Custom Audio",
                media_kind: "video",
                enable_groups: ["稳定"],
                resolutions: ["720p"],
                supports_audio_control: true,
            },
        ],
    });
    const museModel = parsed.models.find((m) => m.name === "muse-video-2.0");
    assert.equal(museModel.videoCapabilities.supportsAudio, false);
    assert.equal(parsed.models.find((m) => m.name === "custom-muted-video").videoCapabilities.supportsAudio, false);
    assert.equal(parsed.models.find((m) => m.name === "custom-audio-video").videoCapabilities.supportsAudio, true);

    // 3. MCP scrubModelsManifest exposes supportsAudio: false for muse-video-2.0
    const scrubbed = scrubModelsManifest(
        {
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光",
                    enabled: true,
                    baseUrl: "https://qiguanghuajing.org",
                    apiKey: "sk-secret",
                    apiFormat: "openai",
                    models: [{ id: "muse-video-2.0@稳定", name: "muse-video-2.0", capability: "video", protocol: "openai", selected: true }],
                },
            ],
        },
        {},
    );
    const mcpMuse = scrubbed.models.find((m) => m.modelName === "muse-video-2.0");
    assert.equal(mcpMuse.videoCapabilities.supportsAudio, false);
    assert.deepEqual(mcpMuse.videoCapabilities.resolutions, ["720"]);
    assert.equal(mcpMuse.videoCapabilities.supportsAdaptiveRatio, false);

    // 4. First wire payload for muse-video-2.0 NEVER contains generate_audio (whether true or false)
    const sentBodies = [];
    const srv = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        sentBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: `muse_ok_${sentBodies.length}`, status: "queued" }));
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    for (const audioFlag of ["true", "false"]) {
        await videoMod.mod.createVideoGenerationTask(
            {
                channelMode: "local",
                baseUrl,
                apiKey: "sk-qg",
                apiFormat: "openai",
                model: "qiguang-official::muse-video-2.0@稳定",
                videoModel: "qiguang-official::muse-video-2.0@稳定",
                videoMode: "reference",
                vquality: "720",
                videoAspectRatio: "16:9",
                size: "1280x720",
                videoSeconds: "5",
                videoGenerateAudio: audioFlag,
                channels: [{ id: "qiguang-official", name: "栖光", enabled: true, baseUrl, apiKey: "sk-qg", apiFormat: "openai", models: [museModel] }],
                models: [],
            },
            "muse 隐藏声音开关测试",
            [],
        );
    }
    assert.equal(sentBodies.length, 2);
    for (const b of sentBodies) {
        assert.equal("generate_audio" in b, false);
        assert.equal("sound" in b, false);
        assert.equal("audio" in b, false);
    }

    // 5. UI hides audio toggle and status bar audio label when caps.supportsAudio === false
    const panelSrc = fs.readFileSync(path.resolve("web/src/components/video-settings-panel.tsx"), "utf8");
    const popoverSrc = fs.readFileSync(path.resolve("web/src/components/canvas/canvas-video-settings-popover.tsx"), "utf8");
    assert.match(panelSrc, /\{caps\.supportsAudio \? \(\s*<AudioToggleSlider/);
    assert.match(popoverSrc, /localParams\?\.caps\.supportsAudio !== false \? \[audioLabel\] : \[\]/);
});
