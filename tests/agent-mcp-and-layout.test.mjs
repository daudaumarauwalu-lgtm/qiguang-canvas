import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));
const { createAgentMcpServerManager } = require(path.resolve("electron/agent-mcp-server.cjs"));
const { AGENT_TOOLS, isToolRequiringConfirmation, scrubModelsManifest } = require(path.resolve("electron/agent-mcp-tools.cjs"));
const { installAgentSkillFiles } = require(path.resolve("electron/config-storage.cjs"));

async function loadLayoutModule() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-layout-test-"));
    const outFile = path.join(tmpDir, "layout.cjs");
    await esbuild.build({
        entryPoints: [path.resolve("web/src/lib/canvas/canvas-agent-layout.ts")],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        alias: { "@": path.resolve("web/src") },
    });
    const mod = require(outFile);
    return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function rectsOverlap(a, b) {
    return (
        a.position.x < b.position.x + b.width &&
        a.position.x + a.width > b.position.x &&
        a.position.y < b.position.y + b.height &&
        a.position.y + a.height > b.position.y
    );
}

test("1. 自动排版与工作流建图：同级分列不重叠、下游右推并正确连线", async (t) => {
    const { mod, cleanup } = await loadLayoutModule();
    t.after(cleanup);

    const existing = [
        { id: "src-1", type: "image", title: "角色图", position: { x: 0, y: 0 }, width: 320, height: 320, metadata: {} },
    ];
    const workflow = mod.buildAgentWorkflowOps(
        { nodes: existing, connections: [], viewport: { x: 0, y: 0, k: 1 } },
        {
            gap: 40,
            nodes: [
                { key: "shot_a", nodeType: "text", title: "分镜A", prompt: "林间清晨", referenceNodeIds: ["src-1"] },
                { key: "shot_b", nodeType: "text", title: "分镜B", prompt: "河畔黄昏", referenceNodeIds: ["src-1"] },
                { key: "final_video", nodeType: "video", title: "合成视频", prompt: "转场动态", fromKeys: ["shot_a", "shot_b"], aspectRatio: "16:9", autoRun: true },
            ],
        },
        40,
    );

    assert.equal(workflow.createdNodes.length, 3);
    assert.equal(workflow.createdConnections.length, 4);

    const shotA = workflow.createdNodes.find((n) => n.key === "shot_a");
    const shotB = workflow.createdNodes.find((n) => n.key === "shot_b");
    const finalVideo = workflow.createdNodes.find((n) => n.key === "final_video");

    // 同级两个分支应在同一列（x 相同）、纵向错开不重叠
    assert.equal(shotA.position.x, 320 + 40);
    assert.equal(shotB.position.x, 320 + 40);
    assert.ok(shotB.position.y >= shotA.position.y + shotA.height + 40);

    // 下游视频节点应在最右侧列，且尺寸按 16:9 保留比例
    assert.equal(finalVideo.position.x, shotA.position.x + shotA.width + 40);
    assert.equal(finalVideo.width, 480);
    assert.equal(finalVideo.height, 270);

    // 确认 run_generation 操作已生成
    assert.ok(workflow.ops.some((op) => op.type === "run_generation" && op.nodeId === finalVideo.id));

    // 测试乱序画布一键重排
    const messyNodes = [
        { id: "n1", type: "text", title: "A", position: { x: 500, y: 200 }, width: 300, height: 200 },
        { id: "n2", type: "image", title: "B", position: { x: 510, y: 210 }, width: 400, height: 300 },
        { id: "n3", type: "video", title: "C", position: { x: 520, y: 220 }, width: 480, height: 270 },
    ];
    const relayout = mod.buildCanvasAutoLayoutOps(
        {
            nodes: messyNodes,
            connections: [
                { id: "c1", fromNodeId: "n1", toNodeId: "n2" },
                { id: "c2", fromNodeId: "n1", toNodeId: "n3" },
            ],
        },
        { horizontalGap: 60, verticalGap: 40 },
    );
    assert.equal(relayout.movedCount, 2);
    const posMap = Object.fromEntries(relayout.layout.map((item) => [item.id, item]));
    assert.deepEqual(posMap.n1.position, { x: 500, y: 200 });
    assert.ok(posMap.n2.position.x > posMap.n1.position.x + 300);
    assert.equal(posMap.n2.position.x, posMap.n3.position.x);
    assert.equal(
        rectsOverlap(
            { position: posMap.n2.position, width: 400, height: 300 },
            { position: posMap.n3.position, width: 480, height: 270 },
        ),
        false,
    );
});

test("2. 模型脱敏校验：list_models 绝不泄露 API Key 与私密请求头", () => {
    const rawManifest = {
        defaultModels: { imageModel: "relay-1::flux-pro" },
        channels: [
            {
                id: "relay-1",
                name: "测试中转站",
                enabled: true,
                baseUrl: "https://relay.example.com",
                apiKey: "sk-super-secret-do-not-leak",
                headers: { "X-Secret-Auth": "secret-token" },
                apiFormat: "openai",
                models: [{ name: "flux-pro", displayName: "Flux Pro", capability: "image" }],
            },
        ],
    };
    const safe = scrubModelsManifest(rawManifest);
    const serialized = JSON.stringify(safe);
    assert.equal(serialized.includes("sk-super-secret-do-not-leak"), false);
    assert.equal(serialized.includes("secret-token"), false);
    assert.equal(safe.models.length, 1);
    assert.equal(safe.models[0].id, "relay-1::flux-pro");
    assert.equal(safe.models[0].ready, true);
});

test("3. 内置通用 MCP 服务（HTTP + SSE + 安全边界 + 技能安装）集成测试", async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-mcp-srv-"));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const agentMcpFile = path.join(tmpDir, "config", "agent-mcp.json");
    const recordedCalls = [];

    const manager = createAgentMcpServerManager({
        agentMcpFile,
        stdioScriptPath: path.resolve("scripts/qiguang-mcp-stdio.mjs"),
        skillDirPath: path.resolve("skills/qiguang-canvas"),
        dispatchTool: async (name, args) => {
            recordedCalls.push({ name, args });
            if (name === "canvas_get_node_media") {
                return {
                    nodeId: args.nodeId,
                    kind: "image",
                    localFilePath: path.join(tmpDir, "demo.png"),
                    _mcpImageBlock: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
                };
            }
            return { ok: true, echoTool: name, args };
        },
    });

    // 写入随机空闲端口 0，避免测试碰撞用户正在运行的主程序端口 17371
    fs.mkdirSync(path.dirname(agentMcpFile), { recursive: true });
    fs.writeFileSync(agentMcpFile, JSON.stringify({ schemaVersion: 1, enabled: true, port: 17371, requireToken: false, token: "test-token-123456", executionMode: "auto" }));
    // 使用 port: 0 测试随机端口启动，或者由 manager 的 updateSettings 启动到空闲端口
    await manager.updateSettings({ port: 18991 });
    t.after(() => manager.stop());

    const status = manager.getStatus();
    assert.equal(status.running, true);
    assert.ok(status.mcpUrl.endsWith("/mcp"));

    // A. 测试健康检查与说明文档
    const healthRes = await fetch(`${status.restUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.app, "栖光画境");

    const helpMdRes = await fetch(`${status.helpUrl}?format=markdown`);
    assert.equal(helpMdRes.status, 200);
    assert.ok((await helpMdRes.text()).includes("canvas_create_workflow"));

    // B. 安全校验：第三方浏览器跨域请求必须拦截
    const evilRes = await fetch(status.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil-site.example" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(evilRes.status, 403);

    // C. Streamable HTTP MCP 完整握手 + tools/list + tools/call
    const initRes = await fetch(status.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-agent", version: "1.0" } },
        }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get("mcp-session-id");
    assert.ok(sessionId);
    const initBody = await initRes.json();
    assert.equal(initBody.result.serverInfo.name, "qiguang-canvas");

    const notifyRes = await fetch(status.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.equal(notifyRes.status, 202);

    const listRes = await fetch(status.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listBody = await listRes.json();
    assert.equal(listBody.result.tools.length, AGENT_TOOLS.length);

    const mediaCallRes = await fetch(status.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "canvas_get_node_media", arguments: { nodeId: "img-1" } },
        }),
    });
    const mediaBody = await mediaCallRes.json();
    assert.equal(mediaBody.result.content.length, 2);
    assert.equal(mediaBody.result.content[1].type, "image");

    // D. 测试传统 SSE MCP 握手与调用
    await new Promise((resolve, reject) => {
        const req = http.get(status.sseUrl, (res) => {
            assert.equal(res.statusCode, 200);
            let buffer = "";
            let posted = false;
            res.setEncoding("utf8");
            res.on("data", async (chunk) => {
                buffer += chunk;
                if (!posted && buffer.includes("event: endpoint")) {
                    posted = true;
                    const match = buffer.match(/data:\s*(\/messages\?sessionId=[^\r\n]+)/);
                    assert.ok(match);
                    const msgUrl = `http://127.0.0.1:${status.port}${match[1]}`;
                    const postRes = await fetch(msgUrl, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "ping" }),
                    });
                    assert.equal(postRes.status, 202);
                }
                if (buffer.includes('"id":99')) {
                    req.destroy();
                    resolve();
                }
            });
        });
        req.on("error", reject);
        setTimeout(() => {
            req.destroy();
            reject(new Error("SSE timeout"));
        }, 4000);
    });

    // E. 开启访问口令校验与确认模式判定
    const tokenStatus = await manager.updateSettings({ requireToken: true, executionMode: "confirm_generation" });
    const unauthRes = await fetch(tokenStatus.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
    });
    assert.equal(unauthRes.status, 401);

    const authRes = await fetch(tokenStatus.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tokenStatus.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping" }),
    });
    assert.equal(authRes.status, 200);

    assert.equal(isToolRequiringConfirmation("canvas_auto_layout", {}, "confirm_generation"), false);
    assert.equal(isToolRequiringConfirmation("canvas_generate_image", {}, "confirm_generation"), true);

    // F. 测试技能安装（仅写入临时隔离目录）
    const skillTarget = path.join(tmpDir, "installed-skills");
    const installed = installAgentSkillFiles({
        sourceSkillDir: path.resolve("skills/qiguang-canvas"),
        targetRootDirs: [skillTarget],
    });
    assert.equal(installed.length, 1);
    assert.ok(fs.existsSync(path.join(skillTarget, "qiguang-canvas", "SKILL.md")));
    assert.ok(recordedCalls.length >= 1);
});
