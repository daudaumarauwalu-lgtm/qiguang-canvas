const crypto = require("node:crypto");
const http = require("node:http");
const path = require("node:path");

const { readJsonSafe, writeJsonSafe } = require("./config-storage.cjs");
const { AGENT_INSTRUCTIONS, AGENT_SERVER_INFO, AGENT_TOOLS } = require("./agent-mcp-tools.cjs");

const DEFAULT_AGENT_MCP_PORT = 17371;
const SUPPORTED_MCP_PROTOCOLS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

function createDefaultAgentMcpSettings() {
    return {
        schemaVersion: 1,
        enabled: true,
        port: DEFAULT_AGENT_MCP_PORT,
        requireToken: false,
        token: crypto.randomBytes(16).toString("hex"),
        executionMode: "auto",
    };
}

function normalizeExecutionMode(value) {
    if (value === "confirm_generation" || value === "confirm_all_writes") return value;
    return "auto";
}

function normalizePort(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) return DEFAULT_AGENT_MCP_PORT;
    return n;
}

function readAgentMcpSettings(agentMcpFile) {
    const fallback = createDefaultAgentMcpSettings();
    const raw = readJsonSafe(agentMcpFile, null);
    if (!raw || typeof raw !== "object") {
        writeJsonSafe(agentMcpFile, fallback);
        return fallback;
    }
    const merged = {
        schemaVersion: 1,
        enabled: raw.enabled !== false,
        port: normalizePort(raw.port),
        requireToken: Boolean(raw.requireToken),
        token: typeof raw.token === "string" && raw.token.trim().length >= 8 ? raw.token.trim() : fallback.token,
        executionMode: normalizeExecutionMode(raw.executionMode),
    };
    if (merged.token !== raw.token || raw.port !== merged.port || raw.executionMode !== merged.executionMode) {
        writeJsonSafe(agentMcpFile, merged);
    }
    return merged;
}

function saveAgentMcpSettings(agentMcpFile, patch) {
    const current = readAgentMcpSettings(agentMcpFile);
    const next = {
        ...current,
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
        port: patch.port !== undefined ? normalizePort(patch.port) : current.port,
        requireToken: patch.requireToken !== undefined ? Boolean(patch.requireToken) : current.requireToken,
        executionMode: patch.executionMode !== undefined ? normalizeExecutionMode(patch.executionMode) : current.executionMode,
        token: patch.regenerateToken ? crypto.randomBytes(16).toString("hex") : current.token,
    };
    writeJsonSafe(agentMcpFile, next);
    return next;
}

function isAllowedHostHeader(hostHeader) {
    if (!hostHeader) return true;
    const lower = String(hostHeader).trim().toLowerCase();
    return (
        /^127\.0\.0\.1(?::\d+)?$/.test(lower) ||
        /^localhost(?::\d+)?$/.test(lower) ||
        /^\[::1\](?::\d+)?$/.test(lower)
    );
}

function isAllowedOriginHeader(originHeader) {
    if (!originHeader) return true; // Native CLI/desktop Agents do not send browser Origin
    const origin = String(originHeader).trim();
    if (!origin || origin === "null") return false;
    if (origin === "qiguang://app") return true;
    try {
        const parsed = new URL(origin);
        return (
            (parsed.protocol === "http:" || parsed.protocol === "https:") &&
            (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
        );
    } catch {
        return false;
    }
}

function extractRequestToken(req, urlObj) {
    const auth = String(req.headers.authorization || "");
    if (/^Bearer\s+/i.test(auth)) {
        return auth.replace(/^Bearer\s+/i, "").trim();
    }
    const headerToken = req.headers["x-qiguang-agent-token"] || req.headers["x-canvas-agent-token"];
    if (typeof headerToken === "string" && headerToken.trim()) {
        return headerToken.trim();
    }
    const queryToken = urlObj.searchParams.get("token");
    return typeof queryToken === "string" ? queryToken.trim() : "";
}

function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on("data", (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(Object.assign(new Error("请求体过大"), { statusCode: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8").trim();
            if (!text) {
                resolve(null);
                return;
            }
            try {
                resolve(JSON.parse(text));
            } catch {
                reject(Object.assign(new Error("无效的 JSON 请求体"), { statusCode: 400 }));
            }
        });
        req.on("error", reject);
    });
}

function writeJson(res, status, data, extraHeaders = {}) {
    if (res.writableEnded) return;
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...extraHeaders,
    });
    res.end(JSON.stringify(data));
}

function formatMcpToolResult(rawResult) {
    if (rawResult && typeof rawResult === "object" && rawResult._mcpImageBlock) {
        const { _mcpImageBlock, ...rest } = rawResult;
        return {
            content: [
                { type: "text", text: JSON.stringify(rest, null, 2) },
                _mcpImageBlock,
            ],
            structuredContent: rest,
        };
    }
    return {
        content: [{ type: "text", text: JSON.stringify(rawResult ?? {}, null, 2) }],
        ...(rawResult && typeof rawResult === "object" && !Array.isArray(rawResult)
            ? { structuredContent: rawResult }
            : {}),
    };
}

function createAgentMcpServerManager({ agentMcpFile, dispatchTool, stdioScriptPath = "", skillDirPath = "" }) {
    let server = null;
    let listeningPort = 0;
    let lastError = "";
    let settings = readAgentMcpSettings(agentMcpFile);
    let lifecycleLock = Promise.resolve();
    const sseSessions = new Map(); // sessionId -> { res, keepalive }
    const streamSessions = new Set();
    const MAX_STREAM_SESSIONS = 500;
    const trackStreamSession = (sid) => {
        if (streamSessions.size >= MAX_STREAM_SESSIONS) {
            const oldest = streamSessions.values().next().value;
            if (oldest) streamSessions.delete(oldest);
        }
        streamSessions.add(sid);
    };

    async function handleJsonRpcEnvelope(envelope) {
        if (!envelope || typeof envelope !== "object" || envelope.jsonrpc !== "2.0" || typeof envelope.method !== "string") {
            return {
                status: 400,
                body: { jsonrpc: "2.0", id: envelope?.id ?? null, error: { code: -32600, message: "Invalid Request" } },
            };
        }

        const hasId = Object.prototype.hasOwnProperty.call(envelope, "id") && envelope.id !== undefined;
        const id = hasId ? envelope.id : null;
        const method = envelope.method;

        // Notifications require no response payload
        if (!hasId) {
            return { status: 202, body: null };
        }

        if (method === "initialize") {
            const requestedProtocol = String(envelope.params?.protocolVersion || "").trim();
            const protocolVersion = SUPPORTED_MCP_PROTOCOLS.has(requestedProtocol) ? requestedProtocol : "2025-06-18";
            const sessionId = crypto.randomUUID();
            trackStreamSession(sessionId);
            return {
                status: 200,
                sessionId,
                body: {
                    jsonrpc: "2.0",
                    id,
                    result: {
                        protocolVersion,
                        capabilities: {
                            tools: { listChanged: false },
                        },
                        serverInfo: AGENT_SERVER_INFO,
                        instructions: AGENT_INSTRUCTIONS,
                    },
                },
            };
        }

        if (method === "ping") {
            return { status: 200, body: { jsonrpc: "2.0", id, result: {} } };
        }

        if (method === "tools/list") {
            return {
                status: 200,
                body: {
                    jsonrpc: "2.0",
                    id,
                    result: { tools: AGENT_TOOLS },
                },
            };
        }

        if (method === "resources/list") {
            return { status: 200, body: { jsonrpc: "2.0", id, result: { resources: [] } } };
        }

        if (method === "prompts/list") {
            return { status: 200, body: { jsonrpc: "2.0", id, result: { prompts: [] } } };
        }

        if (method !== "tools/call") {
            return {
                status: 200,
                body: { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } },
            };
        }

        const params = envelope.params && typeof envelope.params === "object" ? envelope.params : {};
        const toolName = typeof params.name === "string" ? params.name.trim() : "";
        const toolArgs = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
        const toolDef = AGENT_TOOLS.find((item) => item.name === toolName);
        if (!toolDef) {
            return {
                status: 200,
                body: { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${toolName}` } },
            };
        }

        try {
            const rawResult = await dispatchTool(toolName, toolArgs, { settings });
            return {
                status: 200,
                body: {
                    jsonrpc: "2.0",
                    id,
                    result: formatMcpToolResult(rawResult),
                },
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error || "工具执行失败");
            return {
                status: 200,
                body: {
                    jsonrpc: "2.0",
                    id,
                    result: {
                        isError: true,
                        content: [{ type: "text", text: JSON.stringify({ error: msg }, null, 2) }],
                        structuredContent: { error: msg },
                    },
                },
            };
        }
    }

    function buildHelpPayload() {
        const base = listeningPort ? `http://127.0.0.1:${listeningPort}` : `http://127.0.0.1:${settings.port}`;
        return {
            ok: true,
            app: "栖光画境",
            version: AGENT_SERVER_INFO.version,
            mcpUrl: `${base}/mcp`,
            sseUrl: `${base}/sse`,
            restBaseUrl: `${base}/api/agent`,
            requireToken: settings.requireToken,
            executionMode: settings.executionMode,
            stdioScriptPath,
            skillDirPath,
            instructions: AGENT_INSTRUCTIONS,
            tools: AGENT_TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description })),
        };
    }

    function handleHttpRequest(req, res) {
        if (!isAllowedHostHeader(req.headers.host)) {
            writeJson(res, 403, { ok: false, error: "Forbidden host header" });
            return;
        }
        if (!isAllowedOriginHeader(req.headers.origin)) {
            writeJson(res, 403, { ok: false, error: "Forbidden browser origin" });
            return;
        }

        const originHeader = req.headers.origin;
        const corsHeaders = originHeader
            ? {
                  "access-control-allow-origin": String(originHeader),
                  "access-control-allow-headers": "content-type, authorization, x-qiguang-agent-token, x-canvas-agent-token, mcp-session-id, mcp-protocol-version",
                  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
                  "access-control-expose-headers": "mcp-session-id",
              }
            : {};

        if (req.method === "OPTIONS") {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
        }

        let urlObj;
        try {
            urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
        } catch {
            writeJson(res, 400, { ok: false, error: "Invalid request URL" }, corsHeaders);
            return;
        }
        const pathname = urlObj.pathname;

        if (pathname === "/api/agent/health" && req.method === "GET") {
            const base = listeningPort ? `http://127.0.0.1:${listeningPort}` : "";
            writeJson(
                res,
                200,
                {
                    ok: true,
                    app: "栖光画境",
                    version: AGENT_SERVER_INFO.version,
                    running: Boolean(server),
                    port: listeningPort,
                    mcpUrl: base ? `${base}/mcp` : "",
                    sseUrl: base ? `${base}/sse` : "",
                    restUrl: base ? `${base}/api/agent` : "",
                    requireToken: settings.requireToken,
                    executionMode: settings.executionMode,
                },
                corsHeaders,
            );
            return;
        }

        if ((pathname === "/mcp/help" || pathname === "/api/agent/help") && req.method === "GET") {
            const help = buildHelpPayload();
            if (urlObj.searchParams.get("format") === "markdown") {
                const lines = [
                    `# ${AGENT_SERVER_INFO.title} (${AGENT_SERVER_INFO.version})`,
                    "",
                    `- Streamable HTTP MCP URL: \`${help.mcpUrl}\``,
                    `- Legacy SSE MCP URL: \`${help.sseUrl}\``,
                    `- REST API Base: \`${help.restBaseUrl}\``,
                    `- 需要访问口令: ${help.requireToken ? "是（请在栖光画境设置中查看）" : "否"}`,
                    "",
                    "## 使用规范",
                    help.instructions,
                    "",
                    "## 可用工具",
                    ...help.tools.map((t) => `- \`${t.name}\` (${t.title}): ${t.description}`),
                ];
                res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", ...corsHeaders });
                res.end(lines.join("\n"));
                return;
            }
            writeJson(res, 200, help, corsHeaders);
            return;
        }

        if (settings.requireToken) {
            const incoming = extractRequestToken(req, urlObj);
            if (!incoming || incoming !== settings.token) {
                writeJson(res, 401, { ok: false, error: "unauthorized: 请提供有效的本机访问口令 (Bearer Token)" }, corsHeaders);
                return;
            }
        }

        if (pathname === "/mcp") {
            if (req.method === "GET") {
                res.writeHead(200, {
                    "content-type": "text/event-stream; charset=utf-8",
                    "cache-control": "no-cache",
                    connection: "keep-alive",
                    ...corsHeaders,
                });
                res.write(": connected\n\n");
                const keepalive = setInterval(() => {
                    if (!res.writableEnded) res.write(": ping\n\n");
                }, 25000);
                req.on("close", () => clearInterval(keepalive));
                return;
            }
            if (req.method === "DELETE") {
                const sid = String(req.headers["mcp-session-id"] || "").trim();
                if (sid) streamSessions.delete(sid);
                res.writeHead(204, corsHeaders);
                res.end();
                return;
            }
            if (req.method === "POST") {
                void (async () => {
                    let body;
                    try {
                        body = await readJsonBody(req);
                    } catch (err) {
                        writeJson(res, err.statusCode || 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: err.message } }, corsHeaders);
                        return;
                    }
                    if (Array.isArray(body)) {
                        const replies = [];
                        let sessionId = "";
                        for (const item of body) {
                            const reply = await handleJsonRpcEnvelope(item);
                            if (reply.sessionId) sessionId = reply.sessionId;
                            if (reply.body !== null) replies.push(reply.body);
                        }
                        if (!replies.length) {
                            res.writeHead(202, corsHeaders);
                            res.end();
                            return;
                        }
                        writeJson(res, 200, replies, {
                            ...corsHeaders,
                            ...(sessionId ? { "mcp-session-id": sessionId } : {}),
                        });
                        return;
                    }
                    const reply = await handleJsonRpcEnvelope(body);
                    if (reply.body === null) {
                        res.writeHead(reply.status || 202, corsHeaders);
                        res.end();
                        return;
                    }
                    writeJson(res, reply.status || 200, reply.body, {
                        ...corsHeaders,
                        ...(reply.sessionId ? { "mcp-session-id": reply.sessionId } : {}),
                    });
                })();
                return;
            }
        }

        if (pathname === "/sse" && req.method === "GET") {
            const sessionId = crypto.randomUUID();
            res.writeHead(200, {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-cache",
                connection: "keep-alive",
                ...corsHeaders,
            });
            const tokenParam = settings.requireToken && urlObj.searchParams.get("token")
                ? `&token=${encodeURIComponent(urlObj.searchParams.get("token"))}`
                : "";
            res.write(`event: endpoint\ndata: /messages?sessionId=${encodeURIComponent(sessionId)}${tokenParam}\n\n`);
            const keepalive = setInterval(() => {
                if (!res.writableEnded) res.write(": ping\n\n");
            }, 25000);
            sseSessions.set(sessionId, { res, keepalive });
            req.on("close", () => {
                clearInterval(keepalive);
                sseSessions.delete(sessionId);
            });
            return;
        }

        if (pathname === "/messages" && req.method === "POST") {
            const sessionId = String(urlObj.searchParams.get("sessionId") || "").trim();
            const sse = sseSessions.get(sessionId);
            if (!sse) {
                writeJson(res, 404, { ok: false, error: "SSE 会话不存在或已断开" }, corsHeaders);
                return;
            }
            void (async () => {
                let body;
                try {
                    body = await readJsonBody(req);
                } catch (err) {
                    writeJson(res, err.statusCode || 400, { ok: false, error: err.message }, corsHeaders);
                    return;
                }
                res.writeHead(202, corsHeaders);
                res.end();
                const items = Array.isArray(body) ? body : [body];
                for (const item of items) {
                    const reply = await handleJsonRpcEnvelope(item);
                    if (reply.body !== null && !sse.res.writableEnded) {
                        sse.res.write(`event: message\ndata: ${JSON.stringify(reply.body)}\n\n`);
                    }
                }
            })();
            return;
        }

        if (pathname === "/api/agent/tools" && req.method === "GET") {
            writeJson(res, 200, { ok: true, tools: AGENT_TOOLS }, corsHeaders);
            return;
        }

        if ((pathname.startsWith("/api/agent/tools/") || pathname === "/api/tools") && req.method === "POST") {
            void (async () => {
                let body;
                try {
                    body = (await readJsonBody(req)) || {};
                } catch (err) {
                    writeJson(res, err.statusCode || 400, { ok: false, error: err.message }, corsHeaders);
                    return;
                }
                let toolName = "";
                try {
                    toolName = pathname === "/api/tools"
                        ? String(body.name || "").trim()
                        : decodeURIComponent(pathname.slice("/api/agent/tools/".length)).trim();
                } catch {
                    writeJson(res, 400, { ok: false, error: "无效的工具路径编码" }, corsHeaders);
                    return;
                }
                const toolArgs = pathname === "/api/tools"
                    ? (body.input && typeof body.input === "object" ? body.input : {})
                    : body;
                if (!AGENT_TOOLS.some((item) => item.name === toolName)) {
                    writeJson(res, 404, { ok: false, error: `未知工具：${toolName}` }, corsHeaders);
                    return;
                }
                try {
                    const result = await dispatchTool(toolName, toolArgs, { settings });
                    writeJson(res, 200, { ok: true, result }, corsHeaders);
                } catch (error) {
                    writeJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }, corsHeaders);
                }
            })();
            return;
        }

        writeJson(res, 404, { ok: false, error: "Not found" }, corsHeaders);
    }

    async function listenOnPort(portToBind) {
        const srv = http.createServer(handleHttpRequest);
        await new Promise((resolve, reject) => {
            srv.once("error", reject);
            srv.listen(portToBind, "127.0.0.1", () => {
                srv.removeListener("error", reject);
                resolve();
            });
        });
        return srv;
    }

    async function stop() {
        for (const { res, keepalive } of sseSessions.values()) {
            clearInterval(keepalive);
            try {
                res.end();
            } catch {}
        }
        sseSessions.clear();
        streamSessions.clear();
        if (server) {
            const closing = server;
            server = null;
            listeningPort = 0;
            await new Promise((resolve) => {
                closing.close(() => resolve());
                if (typeof closing.closeAllConnections === "function") {
                    closing.closeAllConnections();
                }
            });
        }
    }

    function runSerialized(task) {
        const next = lifecycleLock.catch(() => {}).then(task);
        lifecycleLock = next.catch(() => {});
        return next;
    }

    async function startOrSync(nextSettings) {
        return runSerialized(async () => {
            settings = nextSettings || readAgentMcpSettings(agentMcpFile);
            lastError = "";
            await stop();
            if (!settings.enabled) {
                return getStatus();
            }
            try {
                server = await listenOnPort(settings.port);
                listeningPort = server.address().port;
            } catch (err) {
                if (err && err.code === "EADDRINUSE") {
                    try {
                        server = await listenOnPort(0);
                        listeningPort = server.address().port;
                        lastError = `默认端口 ${settings.port} 已被其他程序占用，已自动改用空闲端口 ${listeningPort}`;
                    } catch (fallbackErr) {
                        lastError = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
                    }
                } else {
                    lastError = err instanceof Error ? err.message : String(err);
                }
            }
            return getStatus();
        });
    }

    async function updateSettings(patch) {
        const prev = settings;
        const updated = saveAgentMcpSettings(agentMcpFile, patch || {});
        const needRestart =
            updated.enabled !== prev.enabled ||
            updated.port !== prev.port ||
            (updated.enabled && !server);
        settings = updated;
        if (needRestart) {
            return startOrSync(updated);
        }
        return getStatus();
    }

    function getStatus() {
        const activePort = listeningPort || (server ? settings.port : 0);
        const base = activePort ? `http://127.0.0.1:${activePort}` : "";
        return {
            enabled: settings.enabled,
            running: Boolean(server),
            port: activePort,
            configuredPort: settings.port,
            mcpUrl: base ? `${base}/mcp` : "",
            sseUrl: base ? `${base}/sse` : "",
            restUrl: base ? `${base}/api/agent` : "",
            helpUrl: base ? `${base}/mcp/help` : "",
            stdioScriptPath,
            skillDirPath,
            requireToken: settings.requireToken,
            token: settings.token,
            executionMode: settings.executionMode,
            error: lastError,
        };
    }

    return {
        start: () => startOrSync(readAgentMcpSettings(agentMcpFile)),
        stop,
        updateSettings,
        getStatus,
        getSettings: () => settings,
    };
}

module.exports = {
    DEFAULT_AGENT_MCP_PORT,
    createAgentMcpServerManager,
    readAgentMcpSettings,
    saveAgentMcpSettings,
    isAllowedHostHeader,
    isAllowedOriginHeader,
};
