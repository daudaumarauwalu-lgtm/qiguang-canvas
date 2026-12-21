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
const { startLocalProxyServer } = require(path.resolve("electron/local-proxy.cjs"));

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
