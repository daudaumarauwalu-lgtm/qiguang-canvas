import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const {
    createMediaRepository,
    parseWindowsDropFilesBuffer,
    parseWindowsFileNameWBuffer,
    parseMacFilenamesPlist,
    extractClipboardMediaFiles,
} = require(path.resolve("electron/config-storage.cjs"));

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

function createFakeDesktopEnv(mediaDir) {
    const repo = createMediaRepository(mediaDir);
    const fakeDesktopApi = {
        isDesktop: true,
        getRuntimeInfo: () => ({
            isDesktop: true,
            mediaUrlPrefix: "qiguang://media/",
        }),
        writeMediaFile: (payload) => repo.putMedia(payload),
        beginMediaWrite: (payload) => repo.beginWrite(payload),
        appendMediaWriteChunk: (payload) => repo.appendChunk(payload),
        commitMediaWrite: (payload) => repo.commitWrite(payload),
        abortMediaWrite: (payload) => repo.abortWrite(payload),
        readMediaFile: (storageKey) => repo.readMedia(storageKey),
        hasMediaFile: (storageKey) => repo.statMedia(storageKey),
        listMediaKeys: () => repo.listKeys(),
        deleteMediaFiles: (storageKeys) => repo.deleteMedia(storageKeys),
    };
    return { repo, fakeDesktopApi };
}

// 1x1 transparent PNG
const TINY_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=",
    "base64",
);
// Minimal JPEG header >= 32 bytes (with valid SOI + APP0 + length so isObviouslyTruncated & file-type recognize image/jpeg)
const TINY_JPEG = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]),
    Buffer.from([0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]),
    Buffer.alloc(16, 0x00),
]);
// Minimal MP4 ftyp header (> 24 bytes so file-type recognizes video/mp4)
const TINY_MP4 = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from("ftypisom", "ascii"),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from("isomiso2mp41", "ascii"),
    Buffer.alloc(16, 0x00),
]);
// Minimal M4A ftyp header (> 24 bytes so file-type detects audio/mp4 or M4A)
const TINY_M4A = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from("ftypM4A ", "ascii"),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from("M4A mp42isom", "ascii"),
    Buffer.alloc(16, 0x00),
]);

function buildDropFilesBuffer(filePaths) {
    const header = Buffer.alloc(20);
    header.writeUInt32LE(20, 0); // pFiles
    header.writeUInt32LE(1, 16); // fWide = TRUE (UTF-16LE)
    const body = Buffer.from(filePaths.join("\0") + "\0\0", "utf16le");
    return Buffer.concat([header, body]);
}

test("桌面端导入/粘贴 PNG、JPEG、无 MIME 扩展名 MP4 视频和 M4A 音频不请求 /api/ 并成功落盘", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-import-local-"));
    const mediaDir = path.join(tmpDir, "media");
    const importBundle = await bundleTsModule("web/src/pages/canvas/canvas-file-import.ts", "qg-imp-mod-");
    const helpersBundle = await bundleTsModule("web/src/lib/canvas/canvas-generation-helpers.ts", "qg-help-mod-");

    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;

    try {
        const { repo, fakeDesktopApi } = createFakeDesktopEnv(mediaDir);
        globalThis.window = { desktopApi: fakeDesktopApi };
        const apiRequests = [];
        globalThis.fetch = async (input) => {
            const url = typeof input === "string" ? input : input?.url || "";
            apiRequests.push(url);
            if (url.includes("/api/")) {
                throw new Error(`桌面端不应发起云端 API 请求：${url}`);
            }
            return new Response(null, { status: 404 });
        };

        const { prepareCanvasFile } = importBundle.mod;
        const { isImportableCanvasMediaFile, isAudioFile, isVideoFile, isImageFile } = helpersBundle.mod;

        const pngFile = new File([TINY_PNG], "shot.png", { type: "image/png" });
        const jpgFile = new File([TINY_JPEG], "photo.jpg", { type: "image/jpeg" });
        const mp4NoMime = new File([TINY_MP4], "clip.mp4", { type: "" });
        const m4aNoMime = new File([TINY_M4A], "voice.m4a", { type: "" });

        assert.equal(isImageFile(pngFile), true);
        assert.equal(isVideoFile(mp4NoMime), true);
        assert.equal(isAudioFile(m4aNoMime), true);
        assert.equal(isImportableCanvasMediaFile(pngFile), true);
        assert.equal(isImportableCanvasMediaFile(jpgFile), true);
        assert.equal(isImportableCanvasMediaFile(mp4NoMime), true);
        assert.equal(isImportableCanvasMediaFile(m4aNoMime), true);

        const signal = new AbortController().signal;
        const page = { projectId: "proj-local-1", userId: "local" };

        const applyPng = await prepareCanvasFile(pngFile, signal, page);
        const applyJpg = await prepareCanvasFile(jpgFile, signal, page);
        const applyMp4 = await prepareCanvasFile(mp4NoMime, signal, page);
        const applyM4a = await prepareCanvasFile(m4aNoMime, signal, page);

        const nodePng = applyPng({ x: 100, y: 100 });
        const nodeJpg = applyJpg({ x: 200, y: 100 });
        const nodeMp4 = applyMp4({ x: 300, y: 100 });
        const nodeM4a = applyM4a({ x: 400, y: 100 });

        assert.equal(nodePng.type, "image");
        assert.equal(nodeJpg.type, "image");
        assert.equal(nodeMp4.type, "video");
        assert.equal(nodeM4a.type, "audio");
        assert.ok(nodePng.metadata?.storageKey?.startsWith("image:"));
        assert.ok(nodeMp4.metadata?.storageKey?.startsWith("video:"));
        assert.ok(nodeM4a.metadata?.storageKey?.startsWith("audio:"));

        assert.equal(repo.statMedia(nodePng.metadata.storageKey).exists, true);
        assert.equal(repo.statMedia(nodeJpg.metadata.storageKey).exists, true);
        assert.equal(repo.statMedia(nodeMp4.metadata.storageKey).exists, true);
        assert.equal(repo.statMedia(nodeM4a.metadata.storageKey).exists, true);
        assert.equal(apiRequests.some((u) => u.includes("/api/")), false, `不应请求 /api/，实际: ${apiRequests.join(",")}`);
    } finally {
        globalThis.window = prevWindow;
        globalThis.fetch = prevFetch;
        importBundle.cleanup();
        helpersBundle.cleanup();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("右键「复制到剪贴板」支持桌面端 PNG / JPEG / WebP（含 PNG 转码兜底），自定义 runtime 保留契约", async () => {
    const copyBundle = await bundleTsModule("web/src/lib/canvas/canvas-node-copy.ts", "qg-copy-mod-");
    const prevWindow = globalThis.window;
    const prevCreateImageBitmap = globalThis.createImageBitmap;
    const prevOffscreenCanvas = globalThis.OffscreenCanvas;

    try {
        const { copyCanvasImageToSystemClipboard } = copyBundle.mod;

        const writtenPayloads = [];
        globalThis.window = {
            desktopApi: {
                isDesktop: true,
                writeClipboardImage: async (payload) => {
                    writtenPayloads.push(payload);
                    if (payload.mimeType === "image/webp") {
                        return { ok: false };
                    }
                    return { ok: true };
                },
            },
        };

        const outPng = await copyCanvasImageToSystemClipboard({
            mimeType: "image/png",
            readOriginal: async () => new Blob([TINY_PNG], { type: "image/png" }),
        });
        assert.equal(outPng, "copied");

        const outJpeg = await copyCanvasImageToSystemClipboard({
            mimeType: "image/jpeg",
            readOriginal: async () => new Blob([TINY_JPEG], { type: "image/jpeg" }),
        });
        assert.equal(outJpeg, "copied");

        // Mock WebP -> PNG transcoding fallback when nativeImage returns { ok: false } for image/webp
        globalThis.createImageBitmap = async () => ({ width: 2, height: 2, close: () => {} });
        globalThis.OffscreenCanvas = class {
            constructor() {}
            getContext() {
                return { drawImage: () => {} };
            }
            async convertToBlob() {
                return new Blob([TINY_PNG], { type: "image/png" });
            }
        };

        const outWebp = await copyCanvasImageToSystemClipboard({
            mimeType: "image/webp",
            readOriginal: async () => new Blob([Buffer.from("RIFF1234WEBPVP8 ")], { type: "image/webp" }),
        });
        assert.equal(outWebp, "copied");
        assert.equal(writtenPayloads.at(-1).mimeType, "image/png");

        // Custom injected browser test runtime keeps original contract for unsupported mime
        const unsupportedOutcome = await copyCanvasImageToSystemClipboard(
            {
                mimeType: "image/jpeg",
                readOriginal: async () => new Blob([TINY_JPEG], { type: "image/jpeg" }),
            },
            {
                supports: (t) => t === "image/png",
                createItem: (d) => d,
                write: async () => {},
            },
        );
        assert.equal(unsupportedOutcome, "unsupported");
    } finally {
        globalThis.window = prevWindow;
        globalThis.createImageBitmap = prevCreateImageBitmap;
        globalThis.OffscreenCanvas = prevOffscreenCanvas;
        copyBundle.cleanup();
    }
});

test("Windows 资源管理器 CF_HDROP / FileNameW 与 macOS plist 剪贴板媒体文件提取与截图回退", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-clip-files-"));
    try {
        const imgPath = path.join(tmpDir, "茶杯.jpg");
        const vidPath = path.join(tmpDir, "片段.mp4");
        const txtPath = path.join(tmpDir, "notes.txt");
        fs.writeFileSync(imgPath, TINY_JPEG);
        fs.writeFileSync(vidPath, TINY_MP4);
        fs.writeFileSync(txtPath, "ignore non-media text file");

        const dropBuf = buildDropFilesBuffer([imgPath, vidPath, txtPath, path.join(tmpDir, "missing.png")]);
        assert.deepEqual(parseWindowsDropFilesBuffer(dropBuf), [imgPath, vidPath, txtPath, path.join(tmpDir, "missing.png")]);

        const singleBuf = Buffer.from(imgPath + "\0", "utf16le");
        assert.equal(parseWindowsFileNameWBuffer(singleBuf), imgPath);

        const plist = `<plist><array><string>${imgPath}</string><string>${vidPath}</string></array></plist>`;
        assert.deepEqual(parseMacFilenamesPlist(plist), [imgPath, vidPath]);

        const extracted = await extractClipboardMediaFiles({
            readBuffer: (fmt) => (fmt === "CF_HDROP" ? dropBuf : Buffer.alloc(0)),
            readText: () => "",
            readImage: () => null,
        });
        assert.equal(extracted.length, 2);
        assert.equal(extracted[0].fileName, "茶杯.jpg");
        assert.equal(extracted[0].mimeType, "image/jpeg");
        assert.equal(extracted[1].fileName, "片段.mp4");
        assert.equal(extracted[1].mimeType, "video/mp4");

        // No files -> fallback to readImage().toPNG()
        const extractedImg = await extractClipboardMediaFiles({
            readBuffer: () => Buffer.alloc(0),
            readText: () => "",
            readImage: () => ({
                isEmpty: () => false,
                toPNG: () => TINY_PNG,
            }),
        });
        assert.equal(extractedImg.length, 1);
        assert.equal(extractedImg[0].fileName, "clipboard-image.png");
        assert.equal(extractedImg[0].mimeType, "image/png");
        assert.equal(Buffer.from(extractedImg[0].bytes).equals(TINY_PNG), true);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("画布节点数据包识别与分组/@引用重映射及 .zip 旧协议地址清理", async () => {
    const clipBundle = await bundleTsModule("web/src/pages/canvas/canvas-clipboard.ts", "qg-clip-ts-");
    const copyBundle = await bundleTsModule("web/src/lib/canvas/canvas-node-copy.ts", "qg-clone-ts-");
    const exportBundle = await bundleTsModule("web/src/lib/canvas/canvas-export.ts", "qg-exp-ts-");

    try {
        const { encodeCanvasClipboard, readCanvasPaste, isCanvasClipboardNodePacket } = clipBundle.mod;
        const { cloneCanvasNodeForUser } = copyBundle.mod;
        const { remapBackupKeys } = exportBundle.mod;

        const packet = encodeCanvasClipboard(
            {
                nodes: [
                    {
                        id: "group-1",
                        type: "group",
                        title: "场景组",
                        position: { x: 0, y: 0 },
                        width: 400,
                        height: 300,
                    },
                    {
                        id: "img-1",
                        type: "image",
                        title: "参考图",
                        position: { x: 20, y: 20 },
                        width: 200,
                        height: 200,
                        metadata: { storageKey: "image:abc", groupId: "group-1", status: "success" },
                    },
                    {
                        id: "img-2",
                        type: "image",
                        title: "生成图",
                        position: { x: 240, y: 20 },
                        width: 200,
                        height: 200,
                        metadata: {
                            groupId: "group-1",
                            imageTaskId: "old-task",
                            generationHistoryRecordId: "old-hist",
                            promptDocument: {
                                parts: [
                                    { type: "text", value: "参照 " },
                                    { type: "reference", nodeId: "img-1", label: "图1" },
                                ],
                            },
                        },
                    },
                ],
                connections: [{ id: "c1", fromNodeId: "img-1", toNodeId: "img-2" }],
            },
            "local",
            "proj-1",
        );

        assert.equal(isCanvasClipboardNodePacket(packet), true);

        const pasteNodesRes = readCanvasPaste(
            {
                items: [],
                files: [],
                getData: (t) => (t === "text/plain" ? packet : ""),
            },
            "local",
        );
        assert.equal(pasteNodesRes.kind, "nodes");
        assert.equal(pasteNodesRes.clipboard.nodes.length, 3);
        assert.equal(pasteNodesRes.clipboard.connections.length, 1);

        const pasteVideoNoMime = readCanvasPaste(
            {
                items: [],
                files: [new File([TINY_MP4], "video.mp4", { type: "" })],
                getData: () => "",
            },
            "local",
        );
        assert.equal(pasteVideoNoMime.kind, "images");
        assert.equal(pasteVideoNoMime.files.length, 1);

        const idMap = new Map([
            ["group-1", "group-new"],
            ["img-1", "img-new-1"],
            ["img-2", "img-new-2"],
        ]);
        const clonedTarget = cloneCanvasNodeForUser(pasteNodesRes.clipboard.nodes[2], "img-new-2", {
            preserveGroupId: true,
            idMap,
        });
        assert.equal(clonedTarget.metadata.groupId, "group-new");
        assert.equal(clonedTarget.metadata.imageTaskId, undefined);
        assert.equal(clonedTarget.metadata.generationHistoryRecordId, undefined);
        assert.equal(clonedTarget.metadata.promptDocument.parts[1].nodeId, "img-new-1");

        const remapped = remapBackupKeys(
            {
                nodes: [
                    {
                        id: "n1",
                        metadata: {
                            storageKey: "image:oldKey",
                            content: "qiguang://media/image%3AoldKey",
                            dataUrl: "blob:http://localhost/123",
                        },
                    },
                ],
            },
            new Map([["image:oldKey", "image:newKey"]]),
        );
        assert.equal(remapped.nodes[0].metadata.storageKey, "image:newKey");
        assert.equal(remapped.nodes[0].metadata.content, "");
        assert.equal(remapped.nodes[0].metadata.dataUrl, undefined);
    } finally {
        clipBundle.cleanup();
        copyBundle.cleanup();
        exportBundle.cleanup();
    }
});

function buildPngWithSize(width, height) {
    // 1x1 tiny PNG with modified IHDR width/height bytes & dummy trailing IEND (matches PNG signature + length >= 45 + IEND)
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdrLen = Buffer.from([0, 0, 0, 13]);
    const ihdrType = Buffer.from("IHDR", "ascii");
    const ihdrData = Buffer.alloc(13);
    ihdrData.writeUInt32BE(width, 0);
    ihdrData.writeUInt32BE(height, 4);
    ihdrData[8] = 8; // bit depth
    ihdrData[9] = 6; // RGBA
    const ihdrCrc = Buffer.alloc(4);
    const idat = Buffer.from([0, 0, 0, 4, 73, 68, 65, 84, 0, 0, 0, 0, 0, 0, 0, 0]);
    const iend = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
    return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, idat, iend]);
}

function buildJpegWithSizeAndExif(width, height, orientation = 1) {
    const soi = Buffer.from([0xff, 0xd8]);
    // APP1 Exif (little-endian TIFF with IFD0 orientation tag 0x0112)
    const tiff = Buffer.alloc(26);
    tiff.write("II", 0, "ascii");
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4); // IFD0 offset
    tiff.writeUInt16LE(1, 8); // 1 tag
    tiff.writeUInt16LE(0x0112, 10); // Orientation
    tiff.writeUInt16LE(3, 12); // SHORT
    tiff.writeUInt32LE(1, 14); // count
    tiff.writeUInt16LE(orientation, 18); // value
    const app1Payload = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
    const app1Header = Buffer.alloc(4);
    app1Header.writeUInt8(0xff, 0);
    app1Header.writeUInt8(0xe1, 1);
    app1Header.writeUInt16BE(app1Payload.length + 2, 2);

    // SOF0 segment: precision(1), height(2), width(2), components(1)
    const sof0 = Buffer.alloc(11);
    sof0[0] = 0xff;
    sof0[1] = 0xc0;
    sof0.writeUInt16BE(9, 2);
    sof0[4] = 8;
    sof0.writeUInt16BE(height, 5);
    sof0.writeUInt16BE(width, 7);
    sof0[9] = 3;
    const eoi = Buffer.from([0xff, 0xd9]);
    return Buffer.concat([soi, app1Header, app1Payload, sof0, eoi]);
}

test("上传不同比例图片（1:1 / 9:16 / 3:4 / EXIF 竖拍）及替换空白 16:9 节点均保留原图比例", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-aspect-local-"));
    const mediaDir = path.join(tmpDir, "media");
    const importBundle = await bundleTsModule("web/src/pages/canvas/canvas-file-import.ts", "qg-aspect-mod-");
    const prevWindow = globalThis.window;

    try {
        const { fakeDesktopApi } = createFakeDesktopEnv(mediaDir);
        globalThis.window = { desktopApi: fakeDesktopApi };
        const { prepareCanvasFile } = importBundle.mod;
        const signal = new AbortController().signal;
        const page = { projectId: "proj-aspect-1", userId: "local" };

        const cases = [
            { name: "square.png", buf: buildPngWithSize(800, 800), type: "image/png", expectedW: 420, expectedH: 420 },
            { name: "portrait.png", buf: buildPngWithSize(1080, 1920), type: "image/png", expectedW: 236.25, expectedH: 420 },
            { name: "card34.jpg", buf: buildJpegWithSizeAndExif(900, 1200, 1), type: "image/jpeg", expectedW: 315, expectedH: 420 },
            { name: "rotated.jpg", buf: buildJpegWithSizeAndExif(1200, 900, 6), type: "image/jpeg", expectedW: 315, expectedH: 420 },
        ];

        for (const item of cases) {
            const file = new File([item.buf], item.name, { type: item.type });
            const apply = await prepareCanvasFile(file, signal, page);
            const node = apply({ x: 500, y: 400 });
            assert.ok(Math.abs(node.width - item.expectedW) < 0.05, `${item.name} width=${node.width}, expected=${item.expectedW}`);
            assert.ok(Math.abs(node.height - item.expectedH) < 0.05, `${item.name} height=${node.height}, expected=${item.expectedH}`);
            assert.ok(Math.abs(node.position.x + node.width / 2 - 500) < 0.05);
            assert.ok(Math.abs(node.position.y + node.height / 2 - 400) < 0.05);
        }

        // Replacing an empty 16:9 image node with a 3:4 portrait image should resize frame to 315x420 keeping center
        const replaceFile = new File([buildJpegWithSizeAndExif(900, 1200, 1)], "replace34.jpg", { type: "image/jpeg" });
        const applyReplace = await prepareCanvasFile(replaceFile, signal, page);
        const blank169Node = {
            id: "img-blank",
            type: "image",
            title: "图片",
            position: { x: 100, y: 100 },
            width: 420,
            height: 236.25,
            metadata: { content: "", status: "idle" },
        };
        const replaced = applyReplace({ x: 0, y: 0 }, blank169Node);
        assert.ok(Math.abs(replaced.width - 315) < 0.05);
        assert.ok(Math.abs(replaced.height - 420) < 0.05);
        assert.ok(Math.abs((replaced.position.x + replaced.width / 2) - (100 + 420 / 2)) < 0.05);
        assert.ok(Math.abs((replaced.position.y + replaced.height / 2) - (100 + 236.25 / 2)) < 0.05);
    } finally {
        globalThis.window = prevWindow;
        importBundle.cleanup();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
