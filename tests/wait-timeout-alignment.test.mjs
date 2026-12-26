import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

async function bundleTs(entryPath, prefix = "qg-wait-align-") {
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
            __APP_VERSION__: '"v1.0.12"',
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

test("wait/timeout alignment: image timeout constant, migration, and Seedance 2.6 capabilities", async (t) => {
    const presetMod = await bundleTs("web/src/lib/qiguang-relay-preset.ts");
    const capMod = await bundleTs("web/src/lib/local-video-capabilities.ts");
    const cfgMod = await bundleTs("web/src/stores/use-config-store.ts");
    t.after(() => {
        presetMod.cleanup();
        capMod.cleanup();
        cfgMod.cleanup();
    });

    assert.equal(presetMod.mod.QIGUANG_DEFAULT_TIMEOUT_MS, 660000);
    const created = presetMod.mod.createBuiltinQiguangChannel("sk-test");
    assert.equal(created.timeoutMs, 660000);

    // Seedance 2.6 capabilities
    const sd26 = capMod.mod.resolveLocalVideoCapabilities(undefined, "seedance2.6");
    assert.deepEqual(sd26.resolutions, ["720", "1080", "4k"]);
    assert.equal(sd26.supportsVideoEdit, true);

    const sd26Flash = capMod.mod.resolveLocalVideoCapabilities(undefined, "seedance2.6-flash");
    assert.deepEqual(sd26Flash.resolutions, ["720", "1080"]);
    assert.equal(sd26Flash.supportsAdaptiveRatio, true);

    for (const m of ["seedance-2.6-pack", "seedance-2.6-plus-pack", "seedance-2.6-flash-pack", "seedance-2.5-plus-pack"]) {
        const cap = capMod.mod.resolveLocalVideoCapabilities(undefined, m);
        assert.deepEqual(cap.resolutions, ["720"], m);
    }

    // Migration source check in use-config-store.ts
    const storeSrc = fs.readFileSync(path.resolve("web/src/stores/use-config-store.ts"), "utf8");
    assert.match(storeSrc, /channel\.timeoutMs\s*===\s*300000/);

    // Video & audio timeout alignment checks
    const videoSrc = fs.readFileSync(path.resolve("web/src/services/api/video.ts"), "utf8");
    assert.doesNotMatch(videoSrc, /attempt\s*<\s*360/);
    assert.match(videoSrc, /function videoPollDelayMs/);
    assert.match(videoSrc, /7_200_000/);
    assert.match(videoSrc, /status === 401 \|\| status === 403 \|\| status === 404/);

    const audioSrc = fs.readFileSync(path.resolve("web/src/services/api/audio.ts"), "utf8");
    assert.doesNotMatch(audioSrc, /attempt\s*<\s*240/);
    assert.match(audioSrc, /7_320_000/);
    assert.match(audioSrc, /consecutivePollErrors >= 12/);
    assert.match(audioSrc, /audioPollDelayMs/);

    const imageSrc = fs.readFileSync(path.resolve("web/src/services/api/image.ts"), "utf8");
    assert.match(imageSrc, /QIGUANG_DEFAULT_TIMEOUT_MS/);

    const mjSrc = fs.readFileSync(path.resolve("web/src/lib/midjourney-local.ts"), "utf8");
    assert.match(mjSrc, /11 \* 60_000/);
    assert.match(mjSrc, /consecutivePollErrors >= 6/);

    const zhSrc = fs.readFileSync(path.resolve("web/src/i18n/locales/zh-CN.ts"), "utf8");
    assert.match(zhSrc, /已暂停自动刷新/);

    const defaultCfg = JSON.parse(fs.readFileSync(path.resolve("config/default-channels.json"), "utf8"));
    const qgChannel = defaultCfg.channels.find((ch) => ch.id === "qiguang-official");
    assert.ok(qgChannel, "qiguang-official channel should exist in default-channels.json");
    assert.equal(qgChannel.timeoutMs, 660000);
});

test("waitForVideoGenerationTask fails immediately on HTTP 404/401 without retrying", async (t) => {
    const videoMod = await bundleTs("web/src/services/api/video.ts", "qg-video-404-");
    let modeStatus = 404;
    let hits = 0;
    const srv = http.createServer((req, res) => {
        hits += 1;
        res.writeHead(modeStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: modeStatus === 404 ? "任务不存在" : "未授权" } }));
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
        srv.closeAllConnections?.();
        srv.close();
        videoMod.cleanup();
    });
    const addr = srv.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const config = {
        channelMode: "local",
        baseUrl,
        apiKey: "sk-test",
        apiFormat: "openai",
        model: "qiguang-official::seedance2.6@稳定",
        videoModel: "qiguang-official::seedance2.6@稳定",
        channels: [
            {
                id: "qiguang-official",
                name: "栖光中转站",
                builtIn: true,
                enabled: true,
                baseUrl,
                apiKey: "sk-test",
                apiFormat: "openai",
                timeoutMs: 660000,
                models: [
                    { id: "seedance2.6@稳定", name: "seedance2.6", capability: "video", protocol: "openai", group: "稳定", selected: true },
                ],
            },
        ],
    };

    for (const status of [404, 401]) {
        modeStatus = status;
        hits = 0;
        const started = Date.now();
        await assert.rejects(
            () => videoMod.mod.waitForVideoGenerationTask(config, {
                id: `task_missing_${status}`,
                provider: "openai",
                model: "qiguang-official::seedance2.6@稳定",
            }),
        );
        assert.equal(hits, 1, `HTTP ${status} should not retry`);
        assert.ok(Date.now() - started < 2000, `HTTP ${status} should fail immediately`);
    }
});
