import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createRequire } from "node:module";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const { createMediaRepository } = require(path.resolve("electron/config-storage.cjs"));
const { buildUpstreamHeaders, selectProxyFetch, startLocalProxyServer } = require(path.resolve("electron/local-proxy.cjs"));

const VALID_1X1_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
);

function buildValidMp4Bytes(totalBytes = 4096) {
    const buf = Buffer.alloc(totalBytes);
    Buffer.from([
        0x00, 0x00, 0x00, 0x14,
        0x66, 0x74, 0x79, 0x70,
        0x69, 0x73, 0x6f, 0x6d,
        0x00, 0x00, 0x02, 0x00,
        0x69, 0x73, 0x6f, 0x6d,
    ]).copy(buf, 0);
    buf.writeUInt32BE(totalBytes - 20, 20);
    buf.write("mdat", 24, "ascii");
    for (let i = 28; i < totalBytes; i += 1) {
        buf[i] = (i * 17 + 11) & 0xff;
    }
    return buf;
}

function buildValidWavBytes() {
    const samples = 64;
    const dataBytes = samples * 2;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write("RIFF", 0, "ascii");
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write("WAVE", 8, "ascii");
    buf.write("fmt ", 12, "ascii");
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20); // PCM
    buf.writeUInt16LE(1, 22); // Mono
    buf.writeUInt32LE(8000, 24);
    buf.writeUInt32LE(16000, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write("data", 36, "ascii");
    buf.writeUInt32LE(dataBytes, 40);
    return buf;
}

function startHttpServer(handler) {
    const server = http.createServer(handler);
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({
                server,
                port: addr.port,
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

test("Electron 主进程 chromium-fetch 与 local-proxy 遇到含中文(char>255)响应头时不触发未捕获异常且不挂起", async () => {
    const electronBin = path.resolve(
        process.platform === "win32"
            ? "node_modules/electron/dist/electron.exe"
            : "node_modules/.bin/electron",
    );
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-chromium-fetch-"));
    const scriptPath = path.join(tmpDir, "runner.cjs");
    const chromiumFetchModPath = path.resolve("electron/chromium-fetch.cjs").replace(/\\/g, "/");
    const localProxyModPath = path.resolve("electron/local-proxy.cjs").replace(/\\/g, "/");

    fs.writeFileSync(
        scriptPath,
        `
        const http = require("node:http");
        const { app, net } = require("electron");
        const { createChromiumFetch } = require(${JSON.stringify(chromiumFetchModPath)});
        const { startLocalProxyServer } = require(${JSON.stringify(localProxyModPath)});

        process.on("uncaughtException", (err) => {
            process.stderr.write("UNCAUGHT:" + (err && err.stack ? err.stack : String(err)) + "\\n");
            process.exit(2);
        });

        app.whenReady().then(async () => {
            const bodyBytes = Buffer.from("VIDEO_SEGMENT_OK");
            const upstream = http.createServer((req, res) => {
                // Character at index 60 is '自' (code point 33258 > 255), matching real upstream Content-Disposition headers
                const rawHead = Buffer.from(
                    "HTTP/1.1 206 Partial Content\\r\\n"
                    + "Content-Type: video/mp4\\r\\n"
                    + "Accept-Ranges: bytes\\r\\n"
                    + "Content-Range: bytes 0-15/16\\r\\n"
                    + "Content-Disposition: attachment; filename=\\"12345678901234567890123456789012345678自_遗憾维修店.mp4\\"\\r\\n"
                    + "Content-Length: " + bodyBytes.length + "\\r\\n\\r\\n",
                    "utf8"
                );
                req.socket.write(Buffer.concat([rawHead, bodyBytes]));
                req.socket.end();
            });

            await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
            const port = upstream.address().port;
            const chromiumFetch = createChromiumFetch(net);

            const directRes = await chromiumFetch("http://127.0.0.1:" + port + "/clip.mp4", {
                headers: { Range: "bytes=0-15", "X-Custom-Note": "自定义中文头" },
            });
            const directText = await directRes.text();
            if (directRes.status !== 206 || directText !== "VIDEO_SEGMENT_OK") {
                throw new Error("Direct chromiumFetch unexpected response: " + directRes.status + " " + directText);
            }

            // Also verify local-proxy forwarding when chromiumFetch is used on external-like hostname (localhost -> 127.0.0.1)
            const proxy = await startLocalProxyServer({ fetchImpl: chromiumFetch });
            const proxyRes = await fetch(proxy.proxyBaseUrl + "/http://127.0.0.1:" + port + "/clip.mp4", {
                headers: { Range: "bytes=0-15" },
            });
            const proxyText = await proxyRes.text();
            if (proxyRes.status !== 206 || proxyText !== "VIDEO_SEGMENT_OK") {
                throw new Error("Proxied fetch unexpected response: " + proxyRes.status + " " + proxyText);
            }

            await proxy.close();
            upstream.close();
            process.stdout.write("CHROMIUM_FETCH_PASS\\n");
            process.exit(0);
        }).catch((err) => {
            process.stderr.write("ERR:" + (err && err.stack ? err.stack : String(err)) + "\\n");
            process.exit(1);
        });
        `,
        "utf8",
    );

    try {
        const { stdout, stderr } = await execFileAsync(electronBin, [scriptPath], {
            timeout: 20000,
            encoding: "utf8",
        });
        assert.equal(stderr.includes("UNCAUGHT:"), false, `不应出现未捕获异常: ${stderr}`);
        assert.ok(stdout.includes("CHROMIUM_FETCH_PASS"), `期望输出 CHROMIUM_FETCH_PASS，实际: ${stdout}`);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("上游图片/视频/音频即刻返回远程显示地址，后台静默重试下载落盘并保持无感切换标识稳定", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-handoff-bundle-"));
    const mediaDir = path.join(tmpDir, "media");
    const entryFile = path.join(tmpDir, "entry.ts");
    const outFile = path.join(tmpDir, "bundle.cjs");

    const memMap = new Map();
    const memStorage = {
        getItem: (k) => (memMap.has(String(k)) ? memMap.get(String(k)) : null),
        setItem: (k, v) => memMap.set(String(k), String(v)),
        removeItem: (k) => memMap.delete(String(k)),
        clear: () => memMap.clear(),
    };
    Object.defineProperty(globalThis, "localStorage", { value: memStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: memStorage, configurable: true, writable: true });

    const repo = createMediaRepository(mediaDir);
    const mp4Bytes = buildValidMp4Bytes(8192);
    const wavBytes = buildValidWavBytes();
    let imageAttempts = 0;

    const upstream = await startHttpServer((req, res) => {
        if (req.url === "/result.png") {
            imageAttempts += 1;
            if (imageAttempts === 1) {
                res.writeHead(502, { "content-type": "text/plain" });
                res.end("Transient upstream gateway error");
                return;
            }
            res.writeHead(200, {
                "content-type": "image/png",
                "content-length": String(VALID_1X1_PNG.length),
            });
            res.end(VALID_1X1_PNG);
            return;
        }
        if (req.url === "/result.mp4") {
            res.writeHead(200, {
                "content-type": "video/mp4",
                "content-length": String(mp4Bytes.length),
            });
            res.end(mp4Bytes);
            return;
        }
        if (req.url === "/result.wav") {
            res.writeHead(200, {
                "content-type": "audio/wav",
                "content-length": String(wavBytes.length),
            });
            res.end(wavBytes);
            return;
        }
        res.writeHead(404);
        res.end();
    });

    const proxy = await startLocalProxyServer();

    const desktopApiMock = {
        isDesktop: true,
        getRuntimeInfo: () => ({
            isDesktop: true,
            proxyBaseUrl: proxy.proxyBaseUrl,
            mediaUrlPrefix: "qiguang://media/",
        }),
        writeMediaFile: (payload) => repo.putMedia(payload),
        beginMediaWrite: (payload) => repo.beginWrite(payload),
        appendMediaChunk: (payload) => repo.appendChunk(payload),
        commitMediaWrite: (payload) => repo.commitWrite(payload),
        abortMediaWrite: (payload) => repo.abortWrite(payload),
        readMediaFile: (key) => repo.readMedia(key),
        hasMediaFile: (key) => repo.statMedia(key),
        findMediaByHash: (payload) => repo.findByContentHash(payload),
        listMediaKeys: () => repo.listKeys(),
        deleteMediaFiles: (keys) => repo.deleteMedia(keys),
    };
    const mockLocalforagePlugin = {
        name: "mock-localforage",
        setup(build) {
            build.onResolve({ filter: /^localforage$/ }, () => ({ path: "mock-lf", namespace: "mock-lf" }));
            build.onLoad({ filter: /.*/, namespace: "mock-lf" }, () => ({
                contents: `
                    const stores = new Map();
                    module.exports = {
                        createInstance({ name, storeName }) {
                            const key = (name || "d") + "::" + (storeName || "s");
                            if (!stores.has(key)) stores.set(key, new Map());
                            const map = stores.get(key);
                            return {
                                ready: async () => undefined,
                                getItem: async (k) => (map.has(k) ? map.get(k) : null),
                                setItem: async (k, v) => { map.set(k, v); return v; },
                                removeItem: async (k) => { map.delete(k); },
                                iterate: async (cb) => { let i = 0; for (const [k, v] of map) cb(v, k, ++i); },
                            };
                        },
                    };
                `,
                loader: "js",
            }));
        },
    };

    const p = (rel) => JSON.stringify(path.resolve(rel).replace(/\\/g, "/"));
    fs.writeFileSync(
        entryFile,
        `
        export { prepareImmediateGeneratedImage } from ${p("web/src/services/image-storage.ts")};
        export { prepareImmediateGeneratedVideo } from ${p("web/src/services/api/video.ts")};
        export { enqueueBackgroundMediaArchive } from ${p("web/src/services/background-media-download.ts")};
        export { acquireCanvasMediaPreview } from ${p("web/src/services/canvas-media-preview.ts")};
        export { durableMediaContent } from ${p("web/src/lib/canvas/canvas-node-factory.ts")};
        export { detailMediaIdentity } from ${p("web/src/components/canvas/canvas-detail-media.tsx")};
        `,
        "utf8",
    );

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
            __APP_VERSION__: '"v1.0.2"',
            __APP_RELEASES__: "[]",
        },
    });

    try {
        const mod = require(outFile);
        Object.defineProperty(globalThis, "window", {
            value: { desktopApi: desktopApiMock, setTimeout, clearTimeout },
            configurable: true,
            writable: true,
        });

        // 1. Immediate upstream display returns immediately without downloading full media first
        const remoteImgUrl = `${upstream.baseUrl}/result.png`;
        const remoteVidUrl = `${upstream.baseUrl}/result.mp4`;
        const remoteAudUrl = `${upstream.baseUrl}/result.wav`;

        const immImg = await mod.prepareImmediateGeneratedImage({ dataUrl: remoteImgUrl });
        assert.equal(immImg.displayUrl, remoteImgUrl);
        assert.equal(immImg.pendingRemoteUrl, remoteImgUrl);
        assert.equal(immImg.uploaded.storageKey, undefined);
        assert.equal(imageAttempts, 0, "即刻显示阶段不应阻塞下载完整原图");

        const immVid = await mod.prepareImmediateGeneratedVideo({ url: remoteVidUrl });
        assert.equal(immVid.file.url, remoteVidUrl);
        assert.equal(immVid.file.storageKey, "");
        assert.equal(immVid.pendingRemoteUrl, remoteVidUrl);

        // 2. Preview layer can read remote image fallback directly before storageKey exists
        // (second hit succeeds after first 502; check direct preview after reset)
        imageAttempts = 1; // skip simulated 502 for preview check, reset right after
        const previewCtrl = new AbortController();
        const remotePreview = await mod.acquireCanvasMediaPreview(
            { fallback: remoteImgUrl, kind: "image", scope: "local:p1", tier: 320 },
            previewCtrl.signal,
        );
        assert.ok(remotePreview && remotePreview.url, "远程未落盘图片也应立即生成预览 URL，不再返回 null");
        remotePreview.release();

        // 3. Background silent download automatically retries transient 502 and seamlessly binds storageKey
        imageAttempts = 0;
        const handoffEvents = [];
        const [archivedImg, archivedVid, archivedAud] = await Promise.all([
            mod.enqueueBackgroundMediaArchive({
                remoteUrl: remoteImgUrl,
                kind: "image",
                onArchived: (file) => handoffEvents.push(["image", file.storageKey]),
            }),
            mod.enqueueBackgroundMediaArchive({
                remoteUrl: remoteVidUrl,
                kind: "video",
                onArchived: (file) => handoffEvents.push(["video", file.storageKey]),
            }),
            mod.enqueueBackgroundMediaArchive({
                remoteUrl: remoteAudUrl,
                kind: "audio",
                onArchived: (file) => handoffEvents.push(["audio", file.storageKey]),
            }),
        ]);

        assert.equal(imageAttempts, 2, "首次 502 失败后后台应静默自动重试并成功落盘");
        assert.ok(archivedImg.storageKey.startsWith("image:sha256:"));
        assert.ok(archivedVid.storageKey.startsWith("video:sha256:"));
        assert.ok(archivedAud.storageKey.startsWith("audio:sha256:"));
        assert.equal(repo.statMedia(archivedImg.storageKey).exists, true);
        assert.equal(repo.statMedia(archivedVid.storageKey).exists, true);
        assert.equal(repo.statMedia(archivedAud.storageKey).exists, true);
        assert.equal(handoffEvents.length, 3);

        // 4. Fullscreen detail identity remains 100% stable across remote -> local storageKey handoff
        const beforeNode = {
            id: "video-node-1",
            type: "video",
            title: "视频",
            position: { x: 0, y: 0 },
            width: 320,
            height: 568,
            metadata: {
                status: "success",
                content: remoteVidUrl,
                storageKey: undefined,
                generationHistoryRecordId: "hist-vid-1",
            },
        };
        const afterNode = {
            ...beforeNode,
            metadata: {
                ...beforeNode.metadata,
                storageKey: archivedVid.storageKey,
                content: mod.durableMediaContent(archivedVid.storageKey, archivedVid.url),
            },
        };
        assert.equal(afterNode.metadata.content, undefined);
        assert.equal(
            mod.detailMediaIdentity(beforeNode),
            mod.detailMediaIdentity(afterNode),
            "后台切换为本地文件后全屏预览标识应保持不变，避免播放中断重开",
        );
    } finally {
        delete globalThis.window;
        await proxy.close();
        await upstream.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("原图下载容错回归：代理过滤本机 Cookie/客户端指纹、GET 传输异常回退原生 fetch、POST 绝不重试", async () => {
    // 1. Browser-scoped 127.0.0.1 Cookie & Electron sec-ch-ua headers must be stripped,
    //    so they neither leak upstream nor silently bypass Chromium system proxy.
    const cleanHeaders = buildUpstreamHeaders({
        headers: {
            cookie: "local_session=abc",
            cookie2: "legacy=1",
            "sec-fetch-user": "?1",
            "sec-ch-ua": '"Electron";v="36"',
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-platform": '"Windows"',
            range: "bytes=0-1023",
        },
    });
    assert.equal(cleanHeaders.cookie, undefined);
    assert.equal(cleanHeaders.cookie2, undefined);
    assert.equal(cleanHeaders["sec-fetch-user"], undefined);
    assert.equal(cleanHeaders["sec-ch-ua"], undefined);
    assert.equal(cleanHeaders["sec-ch-ua-mobile"], undefined);
    assert.equal(cleanHeaders["sec-ch-ua-platform"], undefined);
    assert.equal(cleanHeaders.range, "bytes=0-1023");

    const dummyChromiumFetch = async () => new Response("ok");
    assert.equal(
        selectProxyFetch(dummyChromiumFetch, "https://cdn.example.com/4k.png", { headers: cleanHeaders }, false),
        dummyChromiumFetch,
        "过滤本机 Cookie 后外网请求仍应走 Chromium 系统代理",
    );

    // Explicit channel Cookie passed via x-qiguang-extra-headers must still be preserved
    const extraHeaders = buildUpstreamHeaders({
        headers: {
            cookie: "local_cookie_should_drop=1",
            "x-qiguang-extra-headers": Buffer.from(JSON.stringify({ Cookie: "upstream_auth=ok" }), "utf8").toString("base64"),
        },
    });
    assert.equal(extraHeaders.Cookie, "upstream_auth=ok");
    assert.equal(
        selectProxyFetch(dummyChromiumFetch, "https://cdn.example.com/4k.png", { headers: extraHeaders }, false),
        fetch,
        "显式渠道自定义 Cookie 仍应走原生 fetch",
    );

    // 2. Transport fallback: GET retries via Node fetch once when customFetch throws; POST never retries
    const upstream = await startHttpServer((req, res) => {
        if (req.url === "/img.png" && req.method === "GET") {
            res.writeHead(200, { "content-type": "image/png", "content-length": String(VALID_1X1_PNG.length) });
            res.end(VALID_1X1_PNG);
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
    });

    let getPrimaryAttempts = 0;
    let postPrimaryAttempts = 0;
    // Use an external-looking alias? Loopback targets bypass customFetch, so test via customFetch stubbing failure
    // on a real URL that resolves to loopback isn't possible without DNS; instead verify both:
    // (a) POST to non-loopback fails immediately without fallback, and
    // (b) GET to non-loopback invokes fallback after primary transport failure.
    const failingPrimaryFetch = async (_url, init) => {
        if (init?.method === "POST") {
            postPrimaryAttempts += 1;
            throw new Error("net::ERR_HTTP2_PROTOCOL_ERROR");
        }
        getPrimaryAttempts += 1;
        throw new Error("net::ERR_HTTP2_PROTOCOL_ERROR");
    };
    const origGlobalFetch = globalThis.fetch;
    let fallbackGetCalls = 0;
    let fallbackPostCalls = 0;
    const proxy = await startLocalProxyServer({ fetchImpl: failingPrimaryFetch });
    try {
        // Intercept global fetch ONLY for the synthetic external target so local proxy calls still work
        globalThis.fetch = async (url, init) => {
            if (String(url) === "https://cdn.fake-relay.invalid/4k.png") {
                if (init?.method === "POST") {
                    fallbackPostCalls += 1;
                } else {
                    fallbackGetCalls += 1;
                }
                return origGlobalFetch(`${upstream.baseUrl}/img.png`, { method: init?.method || "GET" });
            }
            return origGlobalFetch(url, init);
        };

        const getRes = await origGlobalFetch(`${proxy.proxyBaseUrl}/https://cdn.fake-relay.invalid/4k.png`);
        assert.equal(getRes.status, 200);
        const downloaded = Buffer.from(await getRes.arrayBuffer());
        assert.equal(downloaded.equals(VALID_1X1_PNG), true);
        assert.equal(getPrimaryAttempts, 1);
        assert.equal(fallbackGetCalls, 1, "GET 遇底层传输错误应自动回退一次原生 fetch 并成功");

        const postRes = await origGlobalFetch(`${proxy.proxyBaseUrl}/https://cdn.fake-relay.invalid/4k.png`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ prompt: "test" }),
        });
        assert.equal(postRes.status, 502);
        assert.equal(postPrimaryAttempts, 1);
        assert.equal(fallbackPostCalls, 0, "POST 请求绝不能自动重试，避免重复扣费生图");
    } finally {
        globalThis.fetch = origGlobalFetch;
        await proxy.close();
        await upstream.close();
    }
});

test("原图下载容错回归：Range 被拒/预检报错/206 长度异常平滑回退普通 GET，且失败清晰提示并支持只重试下载落盘", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-img-recovery-"));
    const mediaDir = path.join(tmpDir, "media");
    const entryFile = path.join(tmpDir, "entry.ts");
    const outFile = path.join(tmpDir, "bundle.cjs");

    const memMap = new Map();
    const memStorage = {
        getItem: (k) => (memMap.has(String(k)) ? memMap.get(String(k)) : null),
        setItem: (k, v) => memMap.set(String(k), String(v)),
        removeItem: (k) => memMap.delete(String(k)),
        clear: () => memMap.clear(),
    };
    Object.defineProperty(globalThis, "localStorage", { value: memStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: memStorage, configurable: true, writable: true });

    const repo = createMediaRepository(mediaDir);
    let rejectAlways = true;
    const upstream = await startHttpServer((req, res) => {
        if (req.url === "/reject-range-403.png") {
            if (req.headers.range) {
                res.writeHead(403, { "content-type": "text/plain" });
                res.end("Range Not Allowed");
                return;
            }
            res.writeHead(200, { "content-type": "image/png", "content-length": String(VALID_1X1_PNG.length) });
            res.end(VALID_1X1_PNG);
            return;
        }
        if (req.url === "/broken-206.png") {
            if (req.headers.range) {
                // Claim bytes 0-65535/100000 but only send 10 bytes (simulating corrupted/compressed 206)
                res.writeHead(206, {
                    "content-type": "image/png",
                    "content-range": "bytes 0-65535/100000",
                    "content-length": "10",
                });
                res.end(Buffer.alloc(10));
                return;
            }
            res.writeHead(200, { "content-type": "image/png", "content-length": String(VALID_1X1_PNG.length) });
            res.end(VALID_1X1_PNG);
            return;
        }
        if (req.url === "/flaky-then-recover.png") {
            if (rejectAlways) {
                res.writeHead(403, { "content-type": "text/plain" });
                res.end("Forbidden");
                return;
            }
            res.writeHead(200, { "content-type": "image/png", "content-length": String(VALID_1X1_PNG.length) });
            res.end(VALID_1X1_PNG);
            return;
        }
        res.writeHead(404);
        res.end();
    });

    const proxy = await startLocalProxyServer();
    const desktopApiMock = {
        isDesktop: true,
        getRuntimeInfo: () => ({
            isDesktop: true,
            proxyBaseUrl: proxy.proxyBaseUrl,
            mediaUrlPrefix: "qiguang://media/",
        }),
        writeMediaFile: (payload) => repo.putMedia(payload),
        beginMediaWrite: (payload) => repo.beginWrite(payload),
        appendMediaChunk: (payload) => repo.appendChunk(payload),
        commitMediaWrite: (payload) => repo.commitWrite(payload),
        abortMediaWrite: (payload) => repo.abortWrite(payload),
        readMediaFile: (key) => repo.readMedia(key),
        hasMediaFile: (key) => repo.statMedia(key),
        findMediaByHash: (payload) => repo.findByContentHash(payload),
        listMediaKeys: () => repo.listKeys(),
        deleteMediaFiles: (keys) => repo.deleteMedia(keys),
    };
    const mockLocalforagePlugin = {
        name: "mock-localforage",
        setup(build) {
            build.onResolve({ filter: /^localforage$/ }, () => ({ path: "mock-lf", namespace: "mock-lf" }));
            build.onLoad({ filter: /.*/, namespace: "mock-lf" }, () => ({
                contents: `
                    const stores = new Map();
                    module.exports = {
                        createInstance({ name, storeName }) {
                            const key = (name || "d") + "::" + (storeName || "s");
                            if (!stores.has(key)) stores.set(key, new Map());
                            const map = stores.get(key);
                            return {
                                ready: async () => undefined,
                                getItem: async (k) => (map.has(k) ? map.get(k) : null),
                                setItem: async (k, v) => { map.set(k, v); return v; },
                                removeItem: async (k) => { map.delete(k); },
                                iterate: async (cb) => { let i = 0; for (const [k, v] of map) cb(v, k, ++i); },
                            };
                        },
                    };
                `,
                loader: "js",
            }));
        },
    };
    const p = (rel) => JSON.stringify(path.resolve(rel).replace(/\\/g, "/"));
    fs.writeFileSync(
        entryFile,
        `
        export { downloadMediaBlobSegmented } from ${p("web/src/services/segmented-media-download.ts")};
        export { uploadImage, readImageUrlMeta } from ${p("web/src/services/image-storage.ts")};
        export {
            enqueueBackgroundMediaArchive,
            retryBackgroundMediaDownload,
            useBackgroundMediaDownloadStore,
        } from ${p("web/src/services/background-media-download.ts")};
        `,
        "utf8",
    );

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
            __APP_VERSION__: '"v1.0.3"',
            __APP_RELEASES__: "[]",
        },
    });

    const prevImage = globalThis.Image;
    try {
        const mod = require(outFile);
        Object.defineProperty(globalThis, "window", {
            value: { desktopApi: desktopApiMock, setTimeout, clearTimeout },
            configurable: true,
            writable: true,
        });

        // 1. Server rejecting Range with 403 -> falls back cleanly to plain GET and succeeds
        const blobNoRange = await mod.downloadMediaBlobSegmented(`${proxy.proxyBaseUrl}/${upstream.baseUrl}/reject-range-403.png`);
        assert.equal(Buffer.from(await blobNoRange.arrayBuffer()).equals(VALID_1X1_PNG), true);

        // 2. Server returning broken/mismatched 206 byte length -> falls back cleanly to plain GET
        const blobBroken206 = await mod.downloadMediaBlobSegmented(`${proxy.proxyBaseUrl}/${upstream.baseUrl}/broken-206.png`);
        assert.equal(Buffer.from(await blobBroken206.arrayBuffer()).equals(VALID_1X1_PNG), true);

        // 3. Range probe throws CORS/network TypeError -> falls back cleanly to plain GET
        let rangeThrowsCount = 0;
        const blobCorsPreflight = await mod.downloadMediaBlobSegmented("https://cdn.cors-preflight.invalid/img.png", {
            fetchImpl: async (_url, init) => {
                if (init?.headers && "Range" in init.headers) {
                    rangeThrowsCount += 1;
                    throw new TypeError("Failed to fetch");
                }
                return new Response(VALID_1X1_PNG, { status: 200, headers: { "content-type": "image/png" } });
            },
        });
        assert.equal(rangeThrowsCount, 1);
        assert.equal(Buffer.from(await blobCorsPreflight.arrayBuffer()).equals(VALID_1X1_PNG), true);

        // 4. uploadImage surfaces clear HTTP error without hanging on unproxied <img> fallback
        await assert.rejects(
            () => mod.uploadImage(`${upstream.baseUrl}/flaky-then-recover.png`),
            (err) => err instanceof Error && err.message.includes("原图下载失败（HTTP 403）"),
        );

        // 5. readImageUrlMeta cancels in-flight Image.src on short probe timeout (no zombie 4K download)
        let clearedSrc = false;
        let removedAttr = false;
        globalThis.Image = class FakeSlowImage {
            constructor() {
                this._src = "";
                this.onload = null;
                this.onerror = null;
            }
            set src(v) {
                this._src = v;
                if (v === "") clearedSrc = true;
            }
            get src() {
                return this._src;
            }
            removeAttribute(name) {
                if (name === "src") removedAttr = true;
            }
        };
        const timedOutMeta = await mod.readImageUrlMeta("https://cdn.example.invalid/huge-4k.png", undefined, 30);
        assert.equal(timedOutMeta, null);
        assert.equal(removedAttr, true, "探针超时后必须移除 Image.src 终止后台下载");
        assert.equal(clearedSrc, true, "探针超时后必须清空 Image.src");

        // 6. Background archive fails clearly when blocked, then retryBackgroundMediaDownload succeeds without re-generating
        const flakyUrl = `${upstream.baseUrl}/flaky-then-recover.png`;
        const archivedEvents = [];
        await assert.rejects(
            () => mod.enqueueBackgroundMediaArchive({
                remoteUrl: flakyUrl,
                kind: "image",
                onArchived: (file) => archivedEvents.push(file),
            }),
            (err) => err instanceof Error && err.message.includes("HTTP 403"),
        );
        const failedEntry = mod.useBackgroundMediaDownloadStore.getState().entries[`image:${flakyUrl}`];
        assert.equal(failedEntry?.status, "error");
        assert.ok(failedEntry?.error?.includes("HTTP 403"));
        assert.equal(archivedEvents.length, 0);

        // Now upstream recovers -> retry download only (no regeneration)
        rejectAlways = false;
        const recovered = await mod.retryBackgroundMediaDownload(flakyUrl, "image");
        assert.ok(recovered?.storageKey?.startsWith("image:sha256:"));
        assert.equal(archivedEvents.length, 1, "只重试下载成功后必须触发已注册节点落盘回调");
        assert.equal(repo.statMedia(recovered.storageKey).exists, true);

        // 7. Source invariants: unified recovery UI wired into Image, Video, and Audio without legacy duplicate
        const nodeSrc = fs.readFileSync(path.resolve("web/src/components/canvas/canvas-node.tsx"), "utf8");
        const videoSrc = fs.readFileSync(path.resolve("web/src/components/canvas/canvas-hover-video.tsx"), "utf8");
        const recoverySrc = fs.readFileSync(path.resolve("web/src/components/canvas/canvas-background-download-recovery.tsx"), "utf8");
        assert.ok(nodeSrc.includes("CanvasBackgroundDownloadRecovery"));
        assert.ok(videoSrc.includes("CanvasBackgroundDownloadRecovery"));
        assert.equal(videoSrc.includes("下载失败 · 重试"), false, "旧视频单独下载失败按钮必须已清理为统一恢复组件");
        assert.ok(recoverySrc.includes("只重试下载（不生图）"));
        assert.ok(recoverySrc.includes("打开原图"));
    } finally {
        if (prevImage === undefined) delete globalThis.Image;
        else globalThis.Image = prevImage;
        delete globalThis.window;
        await proxy.close();
        await upstream.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
