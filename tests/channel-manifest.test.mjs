import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

async function loadManifestModule() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-manifest-test-"));
    const outFile = path.join(tmpDir, "manifest.mjs");
    await esbuild.build({
        entryPoints: [path.resolve("web/src/lib/channel-config-manifest.ts")],
        outfile: outFile,
        bundle: true,
        format: "esm",
        platform: "node",
    });
    const mod = await import(pathToFileURL(outFile).href);
    return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

test("导入配置单时无痛增量合并：保留已有 API Key 与私人渠道，同时升级模型模板", async () => {
    const { mod, cleanup } = await loadManifestModule();
    try {
        const current = {
            channels: [
                {
                    id: "qiguang-official",
                    name: "栖光官方渠道（筹备中）",
                    builtIn: true,
                    enabled: true,
                    baseUrl: "https://old.example.com",
                    apiKey: "sk-user-existing-official-key",
                    apiFormat: "openai",
                    headers: {
                        "X-API-Key": "sk-existing-header-secret",
                    },
                    models: [
                        { name: "gpt-image-1", displayName: "旧名字", capability: "image", protocol: "openai" },
                        { name: "user-custom-model", displayName: "用户自己加的模型", capability: "text", protocol: "openai" },
                    ],
                },
                {
                    id: "user-private-relay",
                    name: "用户自己的私人中转站",
                    enabled: true,
                    baseUrl: "https://private-relay.example.com",
                    apiKey: "sk-user-private-key-999",
                    apiFormat: "openai",
                    models: [{ name: "flux-dev", capability: "image", protocol: "openai" }],
                },
            ],
            updateSettings: { githubRepo: "owner/repo", fallbackDownloadUrl: "", fallbackNotice: "" },
            defaultModels: { imageModel: "qiguang-official::gpt-image-1", videoModel: "", textModel: "", audioModel: "" },
        };

        const importedJsonc = `{
          // 群主发布的新版本配置单（含注释和尾随逗号）
          "schemaVersion": 1,
          "name": "2026新版配置单",
          "updateSettings": {
            "fallbackDownloadUrl": "https://pan.example.com/s/demo",
          },
          "channels": [
            {
              "id": "qiguang-official",
              "name": "栖光官方渠道（已上线）",
              "builtIn": true,
              "baseUrl": "https://new-official.example.com",
              "apiKey": "",
              "apiFormat": "openai",
              "headers": {
                "X-API-Key": ""
              },
              "models": [
                { "name": "gpt-image-1", "displayName": "栖光官方生图", "capability": "image", "protocol": "openai" },
                {
                  "name": "kling-video-pro",
                  "displayName": "可灵视频",
                  "capability": "video",
                  "protocol": "custom",
                  "template": {
                    "mode": "async",
                    "submit": { "method": "POST", "url": "/v1/videos", "body": { "prompt": "{{prompt}}" } },
                    "extract": { "taskIdPath": "data.task_id" },
                    "poll": { "url": "/v1/tasks/{{taskId}}", "statusPath": "status", "resultUrlPath": "url" }
                  }
                },
              ]
            },
            {
              "id": "bonus-relay",
              "name": "新推荐中转站",
              "baseUrl": "https://bonus.example.com",
              "apiKey": "",
              "apiFormat": "openai",
              "models": [{ "name": "sora-2", "capability": "video", "protocol": "openai" }]
            }
          ]
        }`;

        const { manifest, stats } = mod.mergeImportedManifest(current, importedJsonc);

        assert.equal(stats.updatedChannels, 1);
        assert.equal(stats.addedChannels, 1);
        assert.equal(stats.preservedApiKeys, 1);
        assert.equal(stats.preservedPrivateChannels, 1);

        const official = manifest.channels.find((c) => c.id === "qiguang-official");
        assert.ok(official);
        assert.equal(official.baseUrl, "https://new-official.example.com");
        assert.equal(official.apiKey, "sk-user-existing-official-key");
        assert.equal(official.headers["X-API-Key"], "sk-existing-header-secret");
        assert.equal(official.models.length, 3);
        assert.equal(official.models.find((m) => m.name === "gpt-image-1")?.displayName, "栖光官方生图");
        assert.ok(official.models.find((m) => m.name === "user-custom-model"));
        assert.equal(official.models.find((m) => m.name === "kling-video-pro")?.template?.mode, "async");

        const priv = manifest.channels.find((c) => c.id === "user-private-relay");
        assert.ok(priv);
        assert.equal(priv.apiKey, "sk-user-private-key-999");

        assert.ok(manifest.channels.find((c) => c.id === "bonus-relay"));
        assert.equal(manifest.updateSettings.fallbackDownloadUrl, "https://pan.example.com/s/demo");
    } finally {
        cleanup();
    }
});

test("导出配置单时强制自动脱敏：清空全部 API Key 与密钥类请求头", async () => {
    const { mod, cleanup } = await loadManifestModule();
    try {
        const exported = mod.exportDesensitizedManifest([
            {
                id: "ch-1",
                name: "测试渠道",
                baseUrl: "https://relay.example.com",
                apiKey: "sk-super-secret-123456",
                apiFormat: "custom",
                headers: {
                    Authorization: "Bearer sk-raw-header-secret",
                    "X-API-Key": "sk-another-secret",
                    "X-Client-Tag": "qiguang-desktop",
                },
                models: [
                    {
                        name: "demo-video",
                        capability: "video",
                        protocol: "custom",
                        template: {
                            mode: "async",
                            submit: {
                                url: "/submit",
                                headers: {
                                    Authorization: "Bearer {{apiKey}}",
                                    "X-Auth-Token": "sk-hardcoded-leak",
                                },
                                body: { prompt: "{{prompt}}" },
                            },
                            extract: { taskIdPath: "id" },
                            poll: {
                                url: "/poll/{{taskId}}",
                                statusPath: "status",
                                resultUrlPath: "url",
                            },
                        },
                    },
                ],
            },
        ]);

        const json = JSON.stringify(exported);
        assert.equal(exported.channels[0].apiKey, "");
        assert.equal(exported.channels[0].headers.Authorization, "");
        assert.equal(exported.channels[0].headers["X-API-Key"], "");
        assert.equal(exported.channels[0].headers["X-Client-Tag"], "qiguang-desktop");
        assert.equal(exported.channels[0].models[0].template.submit.headers.Authorization, "Bearer {{apiKey}}");
        assert.equal(exported.channels[0].models[0].template.submit.headers["X-Auth-Token"], "");
        assert.equal(json.includes("sk-"), false);
    } finally {
        cleanup();
    }
});
