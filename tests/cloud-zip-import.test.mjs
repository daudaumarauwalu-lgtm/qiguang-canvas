import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

async function bundleCjs(entryRelPath) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-cloud-zip-"));
    const outFile = path.join(tmpDir, "mod.cjs");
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
    const map = new Map();
    Object.defineProperty(globalThis, "localStorage", {
        value: {
            getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
            setItem: (k, v) => map.set(String(k), String(v)),
            removeItem: (k) => map.delete(String(k)),
            clear: () => map.clear(),
        },
        configurable: true,
        writable: true,
    });
    const mod = require(outFile);
    return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

test("云端导出画布ZIP导入后自动剥离旧 /api/ 路径并保留本地映射 key", async () => {
    const exportMod = await bundleCjs("web/src/lib/canvas/canvas-export.ts");
    const previewMod = await bundleCjs("web/src/services/canvas-media-preview-source.ts");

    try {
        const cloudImgKey = "image:cloud-media:proj1:media1";
        const cloudVidKey = "video:cloud-media:proj1:vid1";
        const keyMap = new Map([
            [cloudImgKey, "image:local-img-1"],
            [cloudVidKey, "video:local-vid-1"],
        ]);

        const project = {
            id: "proj-1",
            nodes: [
                {
                    id: "n-img",
                    type: "image",
                    metadata: {
                        storageKey: cloudImgKey,
                        content: "/api/v1/canvas-projects/proj1/media/media1",
                        dataUrl: "/api/v1/canvas-projects/proj1/media/media1",
                        generationHistoryRecordId: "old-hist-1",
                    },
                },
                {
                    id: "n-vid",
                    type: "video",
                    metadata: {
                        storageKey: cloudVidKey,
                        content: "/api/v1/media-files/vid1/content",
                    },
                },
            ],
        };

        const remapped = exportMod.mod.remapBackupKeys(structuredClone(project), keyMap);
        assert.equal(remapped.nodes[0].metadata.storageKey, "image:local-img-1");
        assert.equal(remapped.nodes[0].metadata.content, "");
        assert.equal(remapped.nodes[0].metadata.dataUrl, undefined);
        assert.equal(remapped.nodes[0].metadata.generationHistoryRecordId, undefined);
        assert.equal(remapped.nodes[1].metadata.storageKey, "video:local-vid-1");
        assert.equal(remapped.nodes[1].metadata.content, "");

        const resolvedImg = await previewMod.mod.resolveCanvasPreviewContent({
            scope: "local:proj-1",
            storageKey: cloudImgKey,
            fallback: "/api/v1/canvas-projects/proj1/media/media1",
            kind: "image",
        });
        assert.equal(resolvedImg, undefined);
        assert.equal(previewMod.mod.canvasMediaPreviewPath("/api/v1/media-files/vid1/content", "video-preview"), undefined);
    } finally {
        exportMod.cleanup();
        previewMod.cleanup();
    }
});
