import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
    checkGithubReleaseUpdate,
    ensureInitialConfigFiles,
    resolveDataDir,
} = require(path.resolve("electron/config-storage.cjs"));

test("国内直连 GitHub 超时或不可达时不报错崩溃，友好返回备用网盘提示", async () => {
    const result = await checkGithubReleaseUpdate({
        currentVersion: "v1.0.0",
        updateConfig: {
            githubRepo: "demo-owner/qiguang-canvas",
            checkTimeoutMs: 1500,
            fallbackDownloadUrl: "https://pan.example.com/s/qiguang",
            fallbackNotice: "国内用户可前往 QQ 群文件或夸克网盘下载",
        },
        fetchImpl: async () => {
            throw new Error("ETIMEDOUT connect api.github.com");
        },
    });

    assert.equal(result.status, "unreachable");
    assert.equal(result.hasUpdate, false);
    assert.equal(result.fallbackDownloadUrl, "https://pan.example.com/s/qiguang");
    assert.match(result.fallbackNotice, /夸克网盘|群文件/);
});

test("发现 GitHub 新版本时正确提示版本号与备用下载地址", async () => {
    const server = http.createServer((req, res) => {
        if (req.url === "/repos/demo-owner/qiguang-canvas/releases/latest") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    tag_name: "v1.2.0",
                    html_url: "https://github.com/demo-owner/qiguang-canvas/releases/tag/v1.2.0",
                    body: "新增更多视频模板",
                }),
            );
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    try {
        const result = await checkGithubReleaseUpdate({
            currentVersion: "v1.0.0",
            updateConfig: {
                githubRepo: "demo-owner/qiguang-canvas",
                fallbackDownloadUrl: "https://pan.example.com/s/qiguang",
            },
            apiBaseUrl: `http://127.0.0.1:${port}`,
        });

        assert.equal(result.status, "has-update");
        assert.equal(result.hasUpdate, true);
        assert.equal(result.latestVersion, "v1.2.0");
        assert.equal(result.fallbackDownloadUrl, "https://pan.example.com/s/qiguang");
        assert.match(result.message, /v1\.2\.0/);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("本地数据目录初始化自动生成含官方预留渠道的配置文件", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-storage-test-"));
    try {
        const dataDir = resolveDataDir({
            envDataDir: path.join(tmpRoot, "my-data"),
            appDataDir: tmpRoot,
            documentsDir: tmpRoot,
            execPath: "C:\\Program Files\\qiguang\\栖光画境.exe",
            isPackaged: true,
            projectRoot: path.resolve("."),
        });
        const { channelsFile } = ensureInitialConfigFiles(dataDir, path.resolve("."));
        assert.equal(fs.existsSync(channelsFile), true);
        const parsed = JSON.parse(fs.readFileSync(channelsFile, "utf8"));
        assert.equal(parsed.channels[0].id, "qiguang-official");
        assert.equal(parsed.channels[0].apiKey, "");
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
