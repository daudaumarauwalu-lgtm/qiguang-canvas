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

test("发现 GitHub 新版本时正确提取安装包与绿色版下载链接及备用地址", async () => {
    const server = http.createServer((req, res) => {
        if (req.url === "/repos/demo-owner/qiguang-canvas/releases/latest") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    tag_name: "v1.2.0",
                    published_at: "2026-12-20T08:00:00Z",
                    html_url: "https://github.com/demo-owner/qiguang-canvas/releases/tag/v1.2.0",
                    body: "新增更多视频模板",
                    assets: [
                        {
                            name: "qiguang-1.2.0-win-x64.exe",
                            size: 125829120,
                            browser_download_url: "https://github.com/demo-owner/qiguang-canvas/releases/download/v1.2.0/qiguang-1.2.0-win-x64.exe",
                        },
                        {
                            name: "qiguang-1.2.0-win-x64.zip",
                            size: 136314880,
                            browser_download_url: "https://github.com/demo-owner/qiguang-canvas/releases/download/v1.2.0/qiguang-1.2.0-win-x64.zip",
                        },
                    ],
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
            platform: "win32",
            arch: "x64",
        });

        assert.equal(result.status, "has-update");
        assert.equal(result.hasUpdate, true);
        assert.equal(result.repo, "demo-owner/qiguang-canvas");
        assert.equal(result.latestVersion, "v1.2.0");
        assert.equal(result.publishedAt, "2026-12-20T08:00:00Z");
        assert.equal(result.installerName, "qiguang-1.2.0-win-x64.exe");
        assert.equal(result.installerSize, 125829120);
        assert.match(result.installerUrl, /\.exe$/);
        assert.equal(result.portableName, "qiguang-1.2.0-win-x64.zip");
        assert.match(result.portableUrl, /\.zip$/);
        assert.equal(result.fallbackDownloadUrl, "https://pan.example.com/s/qiguang");
        assert.match(result.message, /v1\.2\.0/);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("GitHub 仓库尚未发布 Release（404）时友好返回已是最新版本", async () => {
    const result = await checkGithubReleaseUpdate({
        currentVersion: "v1.0.0",
        updateConfig: { githubRepo: "demo-owner/new-repo" },
        fetchImpl: async () => ({ ok: false, status: 404 }),
    });
    assert.equal(result.status, "up-to-date");
    assert.equal(result.hasUpdate, false);
    assert.equal(result.repo, "demo-owner/new-repo");
    assert.equal(result.htmlUrl, "https://github.com/demo-owner/new-repo/releases");
});

test("ensureInitialConfigFiles 为旧配置补全内置仓库地址且不覆盖用户自定义值", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-update-seed-"));
    try {
        const bundledRoot = path.join(tmpRoot, "bundled");
        const dataDir = path.join(tmpRoot, "data");
        fs.mkdirSync(path.join(bundledRoot, "config"), { recursive: true });
        fs.mkdirSync(path.join(dataDir, "config"), { recursive: true });
        fs.writeFileSync(
            path.join(bundledRoot, "config", "app-update.json"),
            JSON.stringify({ githubRepo: "official/qiguang-canvas", fallbackNotice: "官方备用提示" }),
        );

        // 空 githubRepo 自动补全
        const updatePath = path.join(dataDir, "config", "app-update.json");
        fs.writeFileSync(updatePath, JSON.stringify({ githubRepo: "", fallbackNotice: "" }));
        ensureInitialConfigFiles(dataDir, bundledRoot);
        const seeded = JSON.parse(fs.readFileSync(updatePath, "utf8"));
        assert.equal(seeded.githubRepo, "official/qiguang-canvas");
        assert.equal(seeded.fallbackNotice, "官方备用提示");

        // 已有自定义 githubRepo 绝不覆盖
        fs.writeFileSync(updatePath, JSON.stringify({ githubRepo: "custom/my-fork", fallbackNotice: "我的提示" }));
        ensureInitialConfigFiles(dataDir, bundledRoot);
        const preserved = JSON.parse(fs.readFileSync(updatePath, "utf8"));
        assert.equal(preserved.githubRepo, "custom/my-fork");
        assert.equal(preserved.fallbackNotice, "我的提示");
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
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

test("GitHub API 限流(403)时自动回退网页版发布入口并正确提取安装包与绿色版（忽略源码包）", async () => {
    const apiServer = http.createServer((_req, res) => {
        res.writeHead(403, {
            "content-type": "application/json",
            "x-ratelimit-remaining": "0",
        });
        res.end(JSON.stringify({ message: "API rate limit exceeded for 1.2.3.4." }));
    });
    const webServer = http.createServer((req, res) => {
        if (req.url === "/demo-owner/qiguang-canvas/releases/latest") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({
                tag_name: "v1.3.0",
                update_url: "/demo-owner/qiguang-canvas/releases/tag/v1.3.0",
            }));
            return;
        }
        if (req.url === "/demo-owner/qiguang-canvas/releases/expanded_assets/v1.3.0") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(`
                <ul>
                    <li><a href="/demo-owner/qiguang-canvas/releases/download/v1.3.0/qiguang-1.3.0-win-x64.exe"><span>栖光画境-1.3.0-win-x64.exe</span></a></li>
                    <li><a href="/demo-owner/qiguang-canvas/releases/download/v1.3.0/qiguang-1.3.0-win-x64.zip"><span>栖光画境-1.3.0-win-x64.zip</span></a></li>
                    <li><a href="/demo-owner/qiguang-canvas/archive/refs/tags/v1.3.0.zip"><span>Source code (zip)</span></a></li>
                </ul>
            `);
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve) => webServer.listen(0, "127.0.0.1", resolve));
    const apiPort = apiServer.address().port;
    const webPort = webServer.address().port;

    try {
        const result = await checkGithubReleaseUpdate({
            currentVersion: "v1.0.5",
            updateConfig: { githubRepo: "demo-owner/qiguang-canvas" },
            apiBaseUrl: `http://127.0.0.1:${apiPort}`,
            webBaseUrl: `http://127.0.0.1:${webPort}`,
            platform: "win32",
            arch: "x64",
        });

        assert.equal(result.status, "has-update");
        assert.equal(result.hasUpdate, true);
        assert.equal(result.latestVersion, "v1.3.0");
        assert.equal(result.htmlUrl, `http://127.0.0.1:${webPort}/demo-owner/qiguang-canvas/releases/tag/v1.3.0`);
        assert.equal(result.installerName, "栖光画境-1.3.0-win-x64.exe");
        assert.equal(result.installerUrl, `http://127.0.0.1:${webPort}/demo-owner/qiguang-canvas/releases/download/v1.3.0/qiguang-1.3.0-win-x64.exe`);
        assert.equal(result.portableName, "栖光画境-1.3.0-win-x64.zip");
        assert.equal(result.portableUrl, `http://127.0.0.1:${webPort}/demo-owner/qiguang-canvas/releases/download/v1.3.0/qiguang-1.3.0-win-x64.zip`);
        assert.doesNotMatch(result.portableUrl, /\/archive\/refs\/tags\//);
    } finally {
        await new Promise((resolve) => apiServer.close(resolve));
        await new Promise((resolve) => webServer.close(resolve));
    }
});

test("GitHub API 限流(403)且网页版返回相同版本时判定为已是最新版", async () => {
    const result = await checkGithubReleaseUpdate({
        currentVersion: "v1.0.5",
        updateConfig: { githubRepo: "demo-owner/qiguang-canvas" },
        fetchImpl: async (url) => {
            if (url.includes("/repos/")) {
                return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
                    status: 403,
                    headers: { "x-ratelimit-remaining": "0" },
                });
            }
            return new Response(JSON.stringify({ tag_name: "v1.0.5" }), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        },
    });
    assert.equal(result.status, "up-to-date");
    assert.equal(result.hasUpdate, false);
    assert.equal(result.latestVersion, "v1.0.5");
});

test("GitHub API 限流(403)且网页版回退也失败时返回 unreachable 与 rate-limited 原因", async () => {
    const result = await checkGithubReleaseUpdate({
        currentVersion: "v1.0.5",
        updateConfig: { githubRepo: "demo-owner/qiguang-canvas" },
        fetchImpl: async (url) => {
            if (url.includes("/repos/")) {
                return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
                    status: 403,
                    headers: { "x-ratelimit-remaining": "0" },
                });
            }
            return new Response("Service Unavailable", { status: 503 });
        },
    });
    assert.equal(result.status, "unreachable");
    assert.equal(result.reason, "rate-limited");
    assert.match(result.message, /上限|限流|代理/);
});

test("检查更新网络超时返回 unreachable 与 timeout 原因", async () => {
    const result = await checkGithubReleaseUpdate({
        currentVersion: "v1.0.5",
        updateConfig: { githubRepo: "demo-owner/qiguang-canvas", checkTimeoutMs: 1500 },
        fetchImpl: async () => {
            const err = new Error("UPDATE_TIMEOUT");
            err.name = "AbortError";
            throw err;
        },
    });
    assert.equal(result.status, "unreachable");
    assert.equal(result.reason, "timeout");
});

test("混合 Win/Mac 发布产物时按系统与芯片架构精准匹配安装包与压缩包（REST 与 HTML 回退一致）", async () => {
    const assets = [
        { name: "栖光画境-1.0.10-win-x64.exe", size: 100000000, browser_download_url: "https://github.com/demo/repo/releases/download/v1.0.10/win.exe" },
        { name: "栖光画境-1.0.10-win-x64.zip", size: 130000000, browser_download_url: "https://github.com/demo/repo/releases/download/v1.0.10/win.zip" },
        { name: "qiguang-huajing-1.0.10-mac-arm64.dmg", size: 110000000, browser_download_url: "https://github.com/demo/repo/releases/download/v1.0.10/mac-arm64.dmg" },
        { name: "qiguang-huajing-1.0.10-mac-arm64.zip", size: 108000000, browser_download_url: "https://github.com/demo/repo/releases/download/v1.0.10/mac-arm64.zip" },
        { name: "qiguang-huajing-1.0.10-mac-x64.dmg", size: 115000000, browser_download_url: "https://github.com/demo/repo/releases/download/v1.0.10/mac-x64.dmg" },
        { name: "qiguang-huajing-1.0.10-mac-x64.zip", size: 112000000, browser_download_url: "https://github.com/demo/repo/releases/download/v1.0.10/mac-x64.zip" },
    ];
    const html = `<ul>${assets.map((a) => `<li><a href="${a.browser_download_url.replace("https://github.com", "")}"><span>${a.name}</span></a></li>`).join("")}</ul>`;

    const restFetch = async () => new Response(JSON.stringify({ tag_name: "v1.0.10", assets }), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
    const fallbackFetch = async (url) => {
        if (url.includes("/repos/")) return new Response("rate limit", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
        if (url.includes("/expanded_assets/")) return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
        return new Response(JSON.stringify({ tag_name: "v1.0.10" }), { status: 200, headers: { "content-type": "application/json" } });
    };

    for (const fetchImpl of [restFetch, fallbackFetch]) {
        const win = await checkGithubReleaseUpdate({ currentVersion: "v1.0.9", updateConfig: { githubRepo: "demo/repo" }, fetchImpl, platform: "win32", arch: "x64" });
        assert.equal(win.installerName, "栖光画境-1.0.10-win-x64.exe");
        assert.equal(win.portableName, "栖光画境-1.0.10-win-x64.zip");

        const arm = await checkGithubReleaseUpdate({ currentVersion: "v1.0.9", updateConfig: { githubRepo: "demo/repo" }, fetchImpl, platform: "darwin", arch: "arm64" });
        assert.equal(arm.installerName, "qiguang-huajing-1.0.10-mac-arm64.dmg");
        assert.equal(arm.portableName, "qiguang-huajing-1.0.10-mac-arm64.zip");

        const intel = await checkGithubReleaseUpdate({ currentVersion: "v1.0.9", updateConfig: { githubRepo: "demo/repo" }, fetchImpl, platform: "darwin", arch: "x64" });
        assert.equal(intel.installerName, "qiguang-huajing-1.0.10-mac-x64.dmg");
        assert.equal(intel.portableName, "qiguang-huajing-1.0.10-mac-x64.zip");
    }

    // DMG-only macOS release must never leak Windows .zip to Mac users
    const dmgOnlyAssets = assets.filter((a) => !/-mac-.*\.zip$/i.test(a.name));
    const dmgOnlyFetch = async () => new Response(JSON.stringify({ tag_name: "v1.0.11", assets: dmgOnlyAssets }), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
    const macDmgOnly = await checkGithubReleaseUpdate({ currentVersion: "v1.0.10", updateConfig: { githubRepo: "demo/repo" }, fetchImpl: dmgOnlyFetch, platform: "darwin", arch: "arm64" });
    assert.equal(macDmgOnly.installerName, "qiguang-huajing-1.0.10-mac-arm64.dmg");
    assert.equal(macDmgOnly.portableName, "");
    assert.equal(macDmgOnly.portableUrl, "");
});

test("macOS POSIX 开发路径 node_modules/electron 不会被误判为便携安装", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qg-mac-portable-"));
    try {
        const fakeDevExecDir = path.join(tmpRoot, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS");
        fs.mkdirSync(fakeDevExecDir, { recursive: true });
        fs.writeFileSync(path.join(fakeDevExecDir, "portable.flag"), "", "utf8");
        const resolved = resolveDataDir({
            appDataDir: path.join(tmpRoot, "Library", "Application Support"),
            documentsDir: path.join(tmpRoot, "Documents"),
            execPath: path.join(fakeDevExecDir, "Electron"),
            isPackaged: true,
        });
        assert.equal(resolved, path.resolve(path.join(tmpRoot, "Documents", "栖光画境数据")));
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
