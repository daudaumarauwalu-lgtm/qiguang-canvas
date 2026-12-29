import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const { startLocalProxyServer, testChannelConnection } = require(path.resolve("electron/local-proxy.cjs"));

async function loadRunnerModule() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-runner-test-"));
    const outFile = path.join(tmpDir, "runner.cjs");
    await esbuild.build({
        entryPoints: [path.resolve("web/src/services/api/custom-template-runner.ts")],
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
    const mod = require(outFile);
    return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function startNoCorsMockRelay() {
    let pollCount = 0;
    const capturedHeaders = [];

    const server = http.createServer(async (req, res) => {
        capturedHeaders.push({ url: req.url, headers: req.headers });
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const parsedBody = rawBody ? JSON.parse(rawBody) : null;

        // Intentionally NO Access-Control-Allow-Origin headers!
        if (req.url === "/v1/models" && req.method === "GET") {
            if (req.headers.authorization !== "Bearer sk-mock-key-123") {
                res.writeHead(401, { "content-type": "application/json" });
                res.end(JSON.stringify({ error: { message: "bad key" } }));
                return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [{ id: "mock-image-1" }, { id: "mock-video-async" }] }));
            return;
        }

        if (req.url === "/custom/image" && req.method === "POST") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    received: parsedBody,
                    hasReferenceImageKey: Object.prototype.hasOwnProperty.call(parsedBody || {}, "reference_image"),
                    output: { images: [`http://127.0.0.1:${server.address().port}/files/result.png`] },
                }),
            );
            return;
        }

        if (req.url === "/custom/video/submit" && req.method === "POST") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ code: 0, data: { task_id: "job_9001" } }));
            return;
        }

        if (req.url === "/custom/video/query/job_9001" && req.method === "GET") {
            pollCount += 1;
            res.writeHead(200, { "content-type": "application/json" });
            if (pollCount < 2) {
                res.end(JSON.stringify({ data: { task_status: "processing" } }));
            } else {
                res.end(
                    JSON.stringify({
                        data: {
                            task_status: "succeed",
                            task_result: {
                                videos: [{ url: `http://127.0.0.1:${server.address().port}/files/demo.mp4` }],
                            },
                        },
                    }),
                );
            }
            return;
        }

        if (req.url === "/files/demo.mp4" && req.method === "GET") {
            res.writeHead(200, { "content-type": "video/mp4" });
            res.end(Buffer.from("FAKE_MP4_DATA"));
            return;
        }

        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
    });

    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const port = server.address().port;
            resolve({
                baseUrl: `http://127.0.0.1:${port}`,
                capturedHeaders,
                getPollCount: () => pollCount,
                close: () =>
                    new Promise((done) => {
                        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
                        server.close(() => done());
                    }),
            });
        });
    });
}

test("桌面端主进程转发：消除跨域限制、剥离浏览器 Origin 并跑通同步生图与异步视频轮询模板", async () => {
    let relay;
    let proxy;
    let runner;

    try {
        relay = await startNoCorsMockRelay();
        proxy = await startLocalProxyServer();
        runner = await loadRunnerModule();
        const { mod } = runner;
        const channel = {
            id: "mock-relay",
            name: "模拟无CORS中转站",
            baseUrl: relay.baseUrl,
            apiKey: "sk-mock-key-123",
            apiFormat: "custom",
            timeoutMs: 15000,
            headers: {
                "X-Custom-Client": "qiguang-test",
            },
            models: [],
        };

        // 1. Test connectivity check directly in main process
        const conn = await testChannelConnection(channel);
        assert.equal(conn.ok, true);
        assert.deepEqual(conn.models, ["mock-image-1", "mock-video-async"]);

        // 2. Verify proxy injects CORS headers & strips browser origin/referer
        const proxyModelsRes = await fetch(`${proxy.proxyBaseUrl}/${relay.baseUrl}/v1/models`, {
            headers: {
                Authorization: "Bearer sk-mock-key-123",
                Origin: "qiguang://app",
                Referer: "qiguang://app/canvas",
            },
        });
        assert.equal(proxyModelsRes.status, 200);
        assert.equal(proxyModelsRes.headers.get("access-control-allow-origin"), "*");
        const lastReqHeaders = relay.capturedHeaders[relay.capturedHeaders.length - 1].headers;
        assert.equal(lastReqHeaders.origin, undefined);
        assert.equal(lastReqHeaders.referer, undefined);

        // 3. Test custom sync image template via local proxy
        const proxyFn = (url) => `${proxy.proxyBaseUrl}/${url}`;
        const imgResult = await mod.runCustomModelTemplate({
            capability: "image",
            channel,
            modelName: "mock-image-1",
            template: {
                mode: "sync",
                submit: {
                    method: "POST",
                    url: "/custom/image",
                    body: {
                        model: "{{model}}",
                        prompt: "{{prompt}}",
                        count: "{{count}}",
                        reference_image: "{{firstImage}}",
                    },
                    omitEmptyFields: ["reference_image"],
                },
                extract: {
                    resultUrlsPath: ["output.images[]", "data[].url"],
                },
            },
            vars: { prompt: "一只橘猫在看月亮", count: 2, images: [] },
            proxyFn,
        });
        assert.equal(imgResult.urls[0], `${relay.baseUrl}/files/result.png`);

        // 4. Test custom async submit + polling video template via local proxy
        let observedTaskId = "";
        const vidResult = await mod.runCustomModelTemplate({
            capability: "video",
            channel,
            modelName: "mock-video-async",
            template: {
                mode: "async",
                submit: {
                    method: "POST",
                    url: "/custom/video/submit",
                    body: { model: "{{model}}", prompt: "{{prompt}}", seconds: "{{seconds}}" },
                },
                extract: {
                    taskIdPath: ["data.task_id", "task_id"],
                },
                poll: {
                    method: "GET",
                    url: "/custom/video/query/{{taskId}}",
                    intervalMs: 50,
                    timeoutMs: 10000,
                    statusPath: ["data.task_status"],
                    successValues: ["succeed", "succeeded"],
                    failedValues: ["failed"],
                    resultUrlPath: ["data.task_result.videos[0].url"],
                },
            },
            vars: { prompt: "海浪拍打礁石", seconds: 5 },
            onTaskCreated: (id) => {
                observedTaskId = id;
            },
            proxyFn,
        });

        assert.equal(observedTaskId, "job_9001");
        assert.equal(relay.getPollCount(), 2);
        assert.equal(vidResult.urls[0], `${relay.baseUrl}/files/demo.mp4`);

        // 5. Verify final video download through proxy returns CORS header and intact bytes
        const dlRes = await fetch(proxyFn(vidResult.urls[0]));
        assert.equal(dlRes.status, 200);
        assert.equal(dlRes.headers.get("access-control-allow-origin"), "*");
        assert.equal(await dlRes.text(), "FAKE_MP4_DATA");
    } finally {
        runner?.cleanup();
        await proxy?.close();
        await relay?.close();
    }
});

test("本地代理：缓冲 POST 仅在 1200ms 内连接关闭时回退重试一次，超过 1200ms 绝不重试并转成大白话提示", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-media-msg-"));
    let mediaMod = null;
    try {
        const outFile = path.join(tmpDir, "qiguang-media.cjs");
        await esbuild.build({
            entryPoints: [path.resolve("web/src/services/api/qiguang-media.ts")],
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
        mediaMod = require(outFile);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Scenario A: Buffered POST drops immediately (<= 1200ms) -> fallback called once and returns 200
    let fallbackCountA = 0;
    const proxyA = await startLocalProxyServer({
        fetchImpl: async () => {
            throw new Error("net::ERR_CONNECTION_CLOSED");
        },
        fallbackFetchImpl: async () => {
            fallbackCountA += 1;
            return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        },
    });
    try {
        const resA = await fetch(`${proxyA.proxyBaseUrl}/https://relay.example.com/v1/images/generations`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: "midjourney", prompt: "test" }),
        });
        assert.equal(resA.status, 200);
        assert.equal(fallbackCountA, 1);
    } finally {
        await proxyA.close();
    }

    // Scenario B: Buffered POST drops after > 1200ms -> NEVER retry (avoid duplicate billing) and return friendly Chinese message
    let fallbackCountB = 0;
    const proxyB = await startLocalProxyServer({
        fetchImpl: async () => {
            await new Promise((r) => setTimeout(r, 1350));
            throw new Error("net::ERR_CONNECTION_CLOSED");
        },
        fallbackFetchImpl: async () => {
            fallbackCountB += 1;
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
    });
    try {
        const resB = await fetch(`${proxyB.proxyBaseUrl}/https://relay.example.com/v1/images/generations`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: "midjourney", prompt: "test" }),
        });
        assert.equal(resB.status, 502);
        assert.equal(fallbackCountB, 0);
        const bodyB = await resB.json();
        assert.match(bodyB.error, /网络连接中途断开/);
        assert.match(bodyB.error, /net::ERR_CONNECTION_CLOSED/);
    } finally {
        await proxyB.close();
    }

    // Scenario C: humanizeUpstreamRelayError translates raw error idempotently
    const humanized = mediaMod.humanizeUpstreamRelayError("中转站请求失败：net::ERR_CONNECTION_CLOSED");
    assert.match(humanized, /网络连接中途断开/);
    assert.match(humanized, /net::ERR_CONNECTION_CLOSED/);
    assert.equal(mediaMod.humanizeUpstreamRelayError(humanized), humanized);
});
