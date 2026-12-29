import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

const rootDir = path.resolve(import.meta.dirname, "..");

async function loadTsModule(entryRelPath, tag) {
    const outFile = path.join(rootDir, "tests", `.tmp-${tag}.cjs`);
    await esbuild.build({
        entryPoints: [path.join(rootDir, entryRelPath)],
        bundle: true,
        platform: "node",
        format: "cjs",
        nodePaths: [path.resolve(rootDir, "web/node_modules")],
        outfile: outFile,
        alias: { "@": path.join(rootDir, "web/src") },
        logLevel: "silent",
    });
    const mod = await import(pathToFileURL(outFile).href + `?t=${Date.now()}`);
    return {
        mod: mod.default ?? mod,
        cleanup: () => fs.rmSync(outFile, { force: true }),
    };
}

test("画布参数联动：隐藏/恢复 720p、比例过滤与秒数透传自动修正", async () => {
    const prevStorage = globalThis.localStorage;
    const mem = new Map();
    globalThis.localStorage = {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
        clear: () => mem.clear(),
    };
    const presetMod = await loadTsModule("web/src/lib/qiguang-relay-preset.ts", "cap-preset");
    const capMod = await loadTsModule("web/src/lib/local-video-capabilities.ts", "cap-local");
    try {
        const { parseQiguangPricingResponse, QIGUANG_CHANNEL_ID } = presetMod.mod;
        const { resolveEffectiveLocalVideoParams } = capMod.mod;

        // 1. Live /api/pricing removes 720p and limits aspect_ratios + seconds
        const limitedPayload = {
            success: true,
            data: [
                {
                    model_name: "seedance-2.5-flash",
                    display_name: "Seedance 2.5 Flash",
                    media_kind: "video",
                    enable_groups: ["便宜"],
                    billing_mode: "tiered_expr",
                    resolution_prices: { "480p": 0.22 },
                    resolutions: ["480p"],
                    default_resolution: "480p",
                    aspect_ratios: ["16:9", "9:16"],
                    min_seconds: 5,
                    max_seconds: 12,
                    supports_video_references: false,
                    supports_video_edit: true,
                },
            ],
        };
        const parsedLimited = parseQiguangPricingResponse(limitedPayload, []);
        const cfgLimited = {
            channels: [{ id: QIGUANG_CHANNEL_ID, name: "栖光", baseUrl: "https://qiguanghuajing.org", apiKey: "k", apiFormat: "openai", models: parsedLimited.models }],
            model: `${QIGUANG_CHANNEL_ID}::seedance-2.5-flash@便宜`,
            videoModel: `${QIGUANG_CHANNEL_ID}::seedance-2.5-flash@便宜`,
            videoMode: "reference",
            vquality: "720",
            videoAspectRatio: "21:9",
            size: "1280x548",
        };
        const effLimited = resolveEffectiveLocalVideoParams(cfgLimited, cfgLimited.model, {});
        assert.deepEqual(effLimited.allowedResolutions, ["480"]);
        assert.equal(effLimited.resolution, "480");
        assert.equal(effLimited.needsRepairPatch.vquality, "480");
        assert.deepEqual(effLimited.ratioOptions.map((o) => o.value), ["16:9", "9:16"]);
        assert.equal(effLimited.selectedRatio, "16:9");
        assert.equal(effLimited.needsRepairPatch.videoAspectRatio, "16:9");
        assert.equal(effLimited.caps.minSeconds, 5);
        assert.equal(effLimited.caps.maxSeconds, 12);
        assert.equal(effLimited.caps.supportsVideoReferences, false);

        // 2. Live /api/pricing restores 720p -> canvas immediately shows both 480 & 720 again
        const restoredPayload = {
            success: true,
            data: [
                {
                    ...limitedPayload.data[0],
                    resolution_prices: { "480p": 0.22, "720p": 0.25 },
                    resolutions: ["480p", "720p"],
                    aspect_ratios: ["16:9", "9:16", "21:9"],
                    supports_video_references: true,
                },
            ],
        };
        const parsedRestored = parseQiguangPricingResponse(restoredPayload, parsedLimited.models);
        const cfgRestored = {
            ...cfgLimited,
            channels: [{ ...cfgLimited.channels[0], models: parsedRestored.models }],
        };
        const effRestored = resolveEffectiveLocalVideoParams(cfgRestored, cfgRestored.model, {});
        assert.deepEqual(effRestored.allowedResolutions, ["480", "720"]);
        assert.equal(effRestored.resolution, "720");
        assert.equal(effRestored.needsRepairPatch.vquality, undefined);
        assert.deepEqual(effRestored.ratioOptions.map((o) => o.value), ["16:9", "9:16", "21:9"]);
        assert.equal(effRestored.selectedRatio, "21:9");
        assert.equal(effRestored.caps.supportsVideoReferences, true);
    } finally {
        presetMod.cleanup();
        capMod.cleanup();
        if (prevStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = prevStorage;
    }
});

test("画布参数联动：遇到服务端能力变更头或 parameter_unavailable 报错时触发强制刷新", async () => {
    const videoSource = fs.readFileSync(path.join(rootDir, "web/src/services/api/video.ts"), "utf8");
    assert.match(videoSource, /x-qg-capability-updated/);
    assert.match(videoSource, /parameter_unavailable/);
    assert.match(videoSource, /refreshQiguangModelSquareIntoStore\(\{\s*force:\s*true\s*\}\)/);

    const initSource = fs.readFileSync(path.join(rootDir, "web/src/components/layout/client-root-init.tsx"), "utf8");
    assert.match(initSource, /visibilitychange/);
    assert.match(initSource, /window\.addEventListener\("focus"/);
});
