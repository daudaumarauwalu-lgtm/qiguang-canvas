import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const { AGENT_TOOLS, scrubModelsManifest } = require(path.resolve("electron/agent-mcp-tools.cjs"));

async function bundleTs(entryPath, prefix = "qg-vid-cap-test-") {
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

test("本地视频模型能力解析：自适应比例、视频编辑模式过滤及参数自动修复", async (t) => {
    const capMod = await bundleTs("web/src/lib/local-video-capabilities.ts", "qg-cap-");
    t.after(capMod.cleanup);
    const { resolveLocalVideoCapabilities, resolveEffectiveLocalVideoParams } = capMod.mod;

    const baseChannels = [
        {
            id: "qiguang-official",
            name: "栖光中转站",
            enabled: true,
            baseUrl: "https://qiguanghuajing.org",
            apiKey: "sk-test",
            apiFormat: "openai",
            models: [
                { id: "happywan@稳定", name: "happywan", capability: "video", protocol: "openai", selected: true },
                { id: "seedance2.5-A@稳定", name: "seedance2.5-A", capability: "video", protocol: "openai", selected: true },
                { id: "seedance2.5-flash-A@稳定", name: "seedance2.5-flash-A", capability: "video", protocol: "openai", selected: true },
                { id: "seedance2.0-A@稳定", name: "seedance2.0-A", capability: "video", protocol: "openai", selected: true },
            ],
        },
        {
            id: "custom-relay",
            name: "第三方中转",
            enabled: true,
            baseUrl: "https://relay.example.com",
            apiKey: "sk-custom",
            apiFormat: "custom",
            models: [
                {
                    id: "pure-edit-model",
                    name: "pure-edit-model",
                    capability: "video",
                    protocol: "custom",
                    selected: true,
                    videoCapabilities: {
                        modes: ["frames", "reference", "video_edit"],
                        supportsVideoEdit: true,
                        resolutions: ["480", "720", "1080"],
                        supportsAdaptiveRatio: true,
                        videoEditLocksAdaptiveRatio: true,
                        videoEditLocksAdaptiveResolution: true,
                        supportsAudio: false,
                    },
                },
            ],
        },
    ];

    // 1. happywan: no video_edit, no adaptive ratio, no first/last frames, max 1080p; stale 4k/video_edit/adaptive auto-repairs
    const happyCaps = resolveLocalVideoCapabilities({ channels: baseChannels, model: "qiguang-official::happywan@稳定", videoModel: "" });
    assert.equal(happyCaps.supportsVideoEdit, false);
    assert.equal(happyCaps.supportsAdaptiveRatio, false);
    assert.deepEqual(happyCaps.resolutions, ["480", "720", "1080"]);
    assert.deepEqual(happyCaps.modes, ["reference"]);

    const happyRepaired = resolveEffectiveLocalVideoParams({
        channels: baseChannels,
        model: "qiguang-official::happywan@稳定",
        videoModel: "",
        videoMode: "video_edit",
        vquality: "4k",
        videoAspectRatio: "adaptive",
        size: "auto",
    });
    assert.equal(happyRepaired.videoMode, "reference");
    assert.equal(happyRepaired.resolution, "1080");
    assert.equal(happyRepaired.selectedRatio, "16:9");
    assert.equal(happyRepaired.ratioOptions.some((r) => r.value === "adaptive"), false);
    assert.equal(happyRepaired.needsRepairPatch.videoMode, "reference");
    assert.equal(happyRepaired.needsRepairPatch.vquality, "1080");
    assert.equal(happyRepaired.needsRepairPatch.videoAspectRatio, "16:9");

    // 2. seedance2.5-A & seedance2.0-A: supports video_edit (480/720 only) + adaptive ratio locked in edit mode
    for (const modelId of ["qiguang-official::seedance2.5-A@稳定", "qiguang-official::seedance2.0-A@稳定"]) {
        const caps = resolveLocalVideoCapabilities({ channels: baseChannels, model: modelId, videoModel: "" });
        assert.equal(caps.supportsVideoEdit, true);
        assert.equal(caps.supportsAdaptiveRatio, true);
        assert.deepEqual(caps.resolutions, ["480", "720", "1080", "4k"]);
        assert.deepEqual(caps.videoEditResolutions, ["480", "720"]);

        const normalView = resolveEffectiveLocalVideoParams({
            channels: baseChannels,
            model: modelId,
            videoModel: "",
            videoMode: "frames",
            vquality: "720",
            videoAspectRatio: "16:9",
            size: "1280x720",
        });
        assert.equal(normalView.ratioOptions[0].value, "adaptive");
        assert.deepEqual(normalView.allowedResolutions, ["480", "720", "1080", "4k"]);

        const editView = resolveEffectiveLocalVideoParams({
            channels: baseChannels,
            model: modelId,
            videoModel: "",
            videoMode: "video_edit",
            vquality: "4k",
            videoAspectRatio: "16:9",
            size: "1280x720",
        });
        assert.equal(editView.videoMode, "video_edit");
        assert.deepEqual(editView.allowedResolutions, ["480", "720"]);
        assert.equal(editView.resolution, "720");
        assert.equal(editView.ratioLockedAdaptive, true);
        assert.equal(editView.selectedRatio, "adaptive");
        assert.equal(editView.needsRepairPatch.vquality, "720");
        assert.equal(editView.needsRepairPatch.videoAspectRatio, "adaptive");
        assert.equal(editView.needsRepairPatch.size, "auto");
    }

    // 3. seedance2.5-flash-A: supports video_edit (480/720), does NOT support adaptive ratio
    const flashCaps = resolveLocalVideoCapabilities({ channels: baseChannels, model: "qiguang-official::seedance2.5-flash-A@稳定", videoModel: "" });
    assert.equal(flashCaps.supportsVideoEdit, true);
    assert.equal(flashCaps.supportsAdaptiveRatio, false);
    assert.equal(flashCaps.videoEditLocksAdaptiveRatio, false);

    const flashEdit = resolveEffectiveLocalVideoParams({
        channels: baseChannels,
        model: "qiguang-official::seedance2.5-flash-A@稳定",
        videoModel: "",
        videoMode: "video_edit",
        vquality: "720",
        videoAspectRatio: "16:9",
        size: "1280x720",
    });
    assert.equal(flashEdit.ratioLockedAdaptive, false);
    assert.equal(flashEdit.selectedRatio, "16:9");

    // 4. Custom model locking BOTH ratio and resolution to adaptive in video_edit, and disabling audio
    const customEdit = resolveEffectiveLocalVideoParams({
        channels: baseChannels,
        model: "custom-relay::pure-edit-model",
        videoModel: "",
        videoMode: "video_edit",
        vquality: "1080",
        videoAspectRatio: "16:9",
        size: "1920x1080",
    });
    assert.equal(customEdit.resolutionLockedAdaptive, true);
    assert.equal(customEdit.resolution, "adaptive");
    assert.equal(customEdit.ratioLockedAdaptive, true);
    assert.equal(customEdit.selectedRatio, "adaptive");
    assert.equal(customEdit.caps.supportsAudio, false);
    assert.equal(customEdit.needsRepairPatch.vquality, "adaptive");
    assert.equal(customEdit.needsRepairPatch.videoAspectRatio, "adaptive");
});

test("配置单导入导出完整保留 videoCapabilities", async (t) => {
    const manifestMod = await bundleTs("web/src/lib/channel-config-manifest.ts", "qg-manifest-cap-");
    t.after(manifestMod.cleanup);

    const sample = {
        schemaVersion: 1,
        name: "视频能力配置单",
        channels: [
            {
                id: "my-relay",
                name: "我的中转站",
                baseUrl: "https://relay.example.com",
                apiKey: "",
                apiFormat: "custom",
                models: [
                    {
                        name: "vace-edit",
                        capability: "video",
                        protocol: "custom",
                        videoCapabilities: {
                            modes: ["frames", "reference", "video_edit"],
                            supportsVideoEdit: true,
                            resolutions: ["480p", "720p"],
                            videoEditResolutions: ["720p"],
                            supportsAdaptiveRatio: true,
                            videoEditLocksAdaptiveRatio: true,
                            videoEditLocksAdaptiveResolution: true,
                            supportsAudio: false,
                        },
                    },
                ],
            },
        ],
    };

    const merged = manifestMod.mod.mergeImportedManifest({ channels: [] }, JSON.stringify(sample));
    const importedCaps = merged.manifest.channels[0].models[0].videoCapabilities;
    assert.deepEqual(importedCaps, {
        modes: ["frames", "reference", "video_edit"],
        supportsVideoEdit: true,
        resolutions: ["480", "720"],
        videoEditResolutions: ["720"],
        supportsAdaptiveRatio: true,
        videoEditLocksAdaptiveRatio: true,
        videoEditLocksAdaptiveResolution: true,
        supportsAudio: false,
    });

    const exported = manifestMod.mod.exportDesensitizedManifest(merged.manifest.channels);
    assert.deepEqual(exported.channels[0].models[0].videoCapabilities, importedCaps);
});

test("视频生成接口：video_edit 模式传参（栖光渠道自适应比例+降档720p+不传多余mode，自定义模板传递 {{videoMode}}）", async (t) => {
    const videoMod = await bundleTs("web/src/services/api/video.ts", "qg-vid-edit-api-");
    t.after(videoMod.cleanup);

    let capturedQiguangBody = null;
    let capturedCustomBody = null;
    const srv = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/v1/videos" && req.method === "POST") {
            capturedQiguangBody = JSON.parse(raw);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "vid_edit_qg_ok", status: "queued" }));
            return;
        }
        if (req.url === "/v1/custom/edit" && req.method === "POST") {
            capturedCustomBody = JSON.parse(raw);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ url: "https://cdn.example.com/edited.mp4" }));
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

    // 1. Qiguang seedance2.5-A in video_edit mode: sends task_mode="edit", 4k clamps to 720p, aspect_ratio becomes adaptive, only 1 video ref allowed
    const qgTask = await videoMod.mod.createVideoGenerationTask(
        {
            channelMode: "local",
            baseUrl,
            apiKey: "sk-qg",
            apiFormat: "openai",
            model: "qiguang-official::seedance2.5-A@稳定",
            videoModel: "qiguang-official::seedance2.5-A@稳定",
            videoMode: "video_edit",
            vquality: "4k",
            videoAspectRatio: "16:9",
            size: "3840x2160",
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
                        { id: "seedance2.5-A@稳定", name: "seedance2.5-A", capability: "video", protocol: "openai", selected: true },
                    ],
                },
            ],
            models: [],
        },
        "把 @视频1 中的茶壶变成青花瓷",
        [],
        { videos: [{ id: "vid-1", name: "clip.mp4", url: "https://cdn.example.com/clip.mp4" }] },
    );
    assert.equal(qgTask.id, "vid_edit_qg_ok");
    assert.equal(capturedQiguangBody.task_mode, "edit");
    assert.equal(capturedQiguangBody.resolution, "720p");
    assert.equal(capturedQiguangBody.aspect_ratio, "adaptive");
    assert.equal("mode" in capturedQiguangBody, false);
    assert.deepEqual(capturedQiguangBody.references, [
        { type: "video", role: "reference", source: "https://cdn.example.com/clip.mp4" },
    ]);

    // 1b. Mixing an image with video in video_edit mode is rejected upfront before calling server
    await assert.rejects(
        () =>
            videoMod.mod.createVideoGenerationTask(
                {
                    channelMode: "local",
                    baseUrl,
                    apiKey: "sk-qg",
                    apiFormat: "openai",
                    model: "qiguang-official::seedance2.5-A@稳定",
                    videoModel: "qiguang-official::seedance2.5-A@稳定",
                    videoMode: "video_edit",
                    vquality: "720",
                    videoAspectRatio: "16:9",
                    size: "1280x720",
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
                                { id: "seedance2.5-A@稳定", name: "seedance2.5-A", capability: "video", protocol: "openai", selected: true },
                            ],
                        },
                    ],
                    models: [],
                },
                "混传拦截",
                [{ id: "img-1", dataUrl: "https://cdn.example.com/ref.png" }],
                { videos: [{ id: "vid-1", name: "clip.mp4", url: "https://cdn.example.com/clip.mp4" }] },
            ),
        /视频编辑模式仅支持单段参考视频/,
    );

    // 2. Custom template model with videoMode + adaptive resolution & ratio
    await videoMod.mod.createVideoGenerationTask(
        {
            channelMode: "local",
            baseUrl,
            apiKey: "sk-custom",
            apiFormat: "custom",
            model: "custom-relay::vace-edit",
            videoModel: "custom-relay::vace-edit",
            videoMode: "video_edit",
            vquality: "1080",
            videoAspectRatio: "16:9",
            size: "1920x1080",
            videoSeconds: "5",
            videoGenerateAudio: "false",
            channels: [
                {
                    id: "custom-relay",
                    name: "自定义中转",
                    enabled: true,
                    baseUrl,
                    apiKey: "sk-custom",
                    apiFormat: "custom",
                    models: [
                        {
                            id: "vace-edit",
                            name: "vace-edit",
                            capability: "video",
                            protocol: "custom",
                            selected: true,
                            videoCapabilities: {
                                modes: ["frames", "reference", "video_edit"],
                                supportsVideoEdit: true,
                                supportsAdaptiveRatio: true,
                                videoEditLocksAdaptiveRatio: true,
                                videoEditLocksAdaptiveResolution: true,
                            },
                            template: {
                                mode: "sync",
                                submit: {
                                    method: "POST",
                                    url: "/v1/custom/edit",
                                    body: {
                                        model: "{{model}}",
                                        mode: "{{videoMode}}",
                                        ratio: "{{ratio}}",
                                        resolution: "{{resolution}}",
                                        generate_audio: "{{generateAudio}}",
                                    },
                                },
                                extract: { resultUrlsPath: "url" },
                            },
                        },
                    ],
                },
            ],
            models: [],
        },
        "重绘视频风格",
        [],
    );
    assert.deepEqual(capturedCustomBody, {
        model: "vace-edit",
        mode: "video_edit",
        ratio: "adaptive",
        resolution: "adaptive",
        generate_audio: false,
    });
});

test("MCP list_models 暴露 videoCapabilities 且工具 schema 支持 video_edit", () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve("config/default-channels.json"), "utf8"));
    for (const ch of manifest.channels) {
        for (const m of ch.models) {
            if (m.capability === "video") m.selected = true;
        }
    }
    const scrubbed = scrubModelsManifest(manifest, manifest.defaultModels);
    const seedance25 = scrubbed.models.find((m) => m.modelName === "seedance-2.5");
    const happywan = scrubbed.models.find((m) => m.modelName === "happywan");

    assert.equal(seedance25.videoCapabilities.supportsVideoEdit, true);
    assert.equal(seedance25.videoCapabilities.supportsAdaptiveRatio, true);
    assert.deepEqual(seedance25.videoCapabilities.videoEditResolutions, ["480", "720"]);
    assert.equal(happywan.videoCapabilities.supportsVideoEdit, false);
    assert.equal(happywan.videoCapabilities.supportsAdaptiveRatio, false);

    const genVideoTool = AGENT_TOOLS.find((tool) => tool.name === "canvas_generate_video");
    assert.deepEqual(genVideoTool.inputSchema.properties.videoMode.enum, ["frames", "reference", "video_edit"]);
});

test("新版规范模型名、可灵4.5单图放行及 /api/pricing 实时能力同步回归", async (t) => {
    const presetMod = await bundleTs("web/src/lib/qiguang-relay-preset.ts", "qg-preset-live-");
    const videoMod = await bundleTs("web/src/services/api/video.ts", "qg-kling-1img-");
    const sizeMod = await bundleTs("web/src/lib/media-size.ts", "qg-size-range-");
    t.after(() => {
        presetMod.cleanup();
        videoMod.cleanup();
        sizeMod.cleanup();
    });

    // 1. Live capability sync from /api/pricing
    const parsed = presetMod.mod.parseQiguangPricingResponse({
        success: true,
        auto_groups: ["便宜"],
        usable_group: { 便宜: "便宜" },
        group_ratio: { 便宜: 1 },
        data: [
            {
                model_name: "kling-4.5-preview",
                display_name: "Kling 4.5 Preview",
                media_kind: "video",
                enable_groups: ["便宜"],
                quota_type: 0,
                billing_mode: "tiered_expr",
                resolution_prices: { "480p": 0.1 },
                resolutions: ["480p"],
                aspect_ratios: ["16:9", "9:16", "adaptive"],
                supports_references: true,
                supports_video_references: false,
                supports_video_edit: false,
            },
            {
                model_name: "seedance-2.5",
                display_name: "Seedance 2.5",
                media_kind: "video",
                enable_groups: ["便宜"],
                quota_type: 0,
                billing_mode: "tiered_expr",
                resolution_prices: { "480p": 0.2, "720p": 0.4, "1080p": 0.8 },
                resolutions: ["480p", "720p", "1080p"],
                aspect_ratios: ["16:9", "adaptive"],
                supports_references: true,
                supports_video_references: true,
                supports_video_edit: true,
            },
        ],
    });
    const klingItem = parsed.models.find((m) => m.name === "kling-4.5-preview");
    assert.deepEqual(klingItem.videoCapabilities.resolutions, ["480"]);
    assert.equal(klingItem.videoCapabilities.supportsAdaptiveRatio, true);
    assert.equal(klingItem.videoCapabilities.supportsAudio, false);
    assert.equal(klingItem.videoCapabilities.supportsVideoEdit, false);

    const sd25Item = parsed.models.find((m) => m.name === "seedance-2.5");
    assert.equal(sd25Item.videoCapabilities.supportsVideoEdit, true);
    assert.deepEqual(sd25Item.videoCapabilities.videoEditResolutions, ["480", "720"]);

    // 2. Duration range for canonical names
    assert.deepEqual(sizeMod.mod.videoSecondsRangeForModel("seedance-2.0"), { min: 4, max: 15 });
    assert.deepEqual(sizeMod.mod.videoSecondsRangeForModel("kling-4.5-preview"), { min: 4, max: 45 });
    assert.deepEqual(sizeMod.mod.videoSecondsRangeForModel("pixverse-v1"), { min: 5, max: 60 });

    // 3. kling-4.5-preview allows 1 image (no client-side hard throw) and clamps resolution to 480p
    let capturedBody = null;
    const srv = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "kling_1img_ok", status: "queued" }));
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
    });
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const task = await videoMod.mod.createVideoGenerationTask(
        {
            channelMode: "local",
            baseUrl,
            apiKey: "sk-qg",
            apiFormat: "openai",
            model: "qiguang-official::kling-4.5-preview@便宜",
            videoModel: "qiguang-official::kling-4.5-preview@便宜",
            videoMode: "frames",
            vquality: "1080",
            videoAspectRatio: "16:9",
            size: "1920x1080",
            videoSeconds: "5",
            videoGenerateAudio: "false",
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光中转站",
                    enabled: true,
                    baseUrl,
                    apiKey: "sk-qg",
                    apiFormat: "openai",
                    models: [klingItem],
                },
            ],
            models: [],
        },
        "单图生视频测试",
        [{ id: "img-1", dataUrl: "https://cdn.example.com/first.png" }],
    );
    assert.equal(task.id, "kling_1img_ok");
    assert.equal(capturedBody.resolution, "480p");
    assert.deepEqual(capturedBody.references, [
        { type: "image", role: "first_frame", source: "https://cdn.example.com/first.png" },
    ]);
});
