#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

function parseArgs(argv) {
    let url = process.env.QIGUANG_MCP_URL || "";
    let token = process.env.QIGUANG_MCP_TOKEN || "";
    let configPath = process.env.QIGUANG_MCP_CONFIG || "";
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === "--url" && argv[i + 1]) {
            url = argv[++i];
        } else if (argv[i] === "--token" && argv[i + 1]) {
            token = argv[++i];
        } else if (argv[i] === "--config" && argv[i + 1]) {
            configPath = argv[++i];
        }
    }
    if (!url && configPath && fs.existsSync(configPath)) {
        try {
            const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
            const port = Number(cfg.port) || 17371;
            url = `http://127.0.0.1:${port}/mcp`;
            if (!token && cfg.requireToken && cfg.token) {
                token = cfg.token;
            }
        } catch {
            // Fall back to default port below
        }
    }
    return {
        url: (url || "http://127.0.0.1:17371/mcp").trim(),
        token: token.trim(),
    };
}

const target = parseArgs(process.argv.slice(2));
let sessionId = "";

const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
});

async function forwardMessage(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let payload;
    try {
        payload = JSON.parse(trimmed);
    } catch (error) {
        process.stdout.write(
            JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32700, message: `Parse error: ${error instanceof Error ? error.message : String(error)}` },
            }) + "\n",
        );
        return;
    }

    try {
        const headers = {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
        };
        if (target.token) {
            headers.authorization = `Bearer ${target.token}`;
        }
        if (sessionId) {
            headers["mcp-session-id"] = sessionId;
        }
        const res = await fetch(target.url, {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
        });
        const sid = res.headers.get("mcp-session-id");
        if (sid) sessionId = sid;
        if (res.status === 202 || res.status === 204) return;
        const text = await res.text();
        if (!text.trim()) return;
        process.stdout.write(text.trim() + "\n");
    } catch (error) {
        if (payload && typeof payload === "object" && "id" in payload && payload.id !== undefined) {
            process.stdout.write(
                JSON.stringify({
                    jsonrpc: "2.0",
                    id: payload.id,
                    error: {
                        code: -32000,
                        message: `无法连接到「栖光画境」本地服务 (${target.url})，请先打开栖光画境桌面软件并确认已开启 Agent MCP 接口。详情: ${
                            error instanceof Error ? error.message : String(error)
                        }`,
                    },
                }) + "\n",
            );
        }
    }
}

rl.on("line", (line) => {
    void forwardMessage(line);
});
