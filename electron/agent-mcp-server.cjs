const crypto = require("node:crypto");
const http = require("node:http");

const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { SSEServerTransport } = require("@modelcontextprotocol/sdk/server/sse.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const {
    CallToolRequestSchema,
    ListPromptsRequestSchema,
    ListResourcesRequestSchema,
    ListToolsRequestSchema,
    isInitializeRequest,
} = require("@modelcontextprotocol/sdk/types.js");

const { readJsonSafe, writeJsonSafe } = require("./config-storage.cjs");
const { AGENT_INSTRUCTIONS, AGENT_SERVER_INFO, AGENT_TOOLS } = require("./agent-mcp-tools.cjs");

const DEFAULT_AGENT_MCP_PORT = 17371;
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MAX_STREAM_SESSIONS = 200;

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

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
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

function applyCorsHeaders(res, corsHeaders) {
    for (const [key, value] of Object.entries(corsHeaders)) {
        res.setHeader(key, value);
    }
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

function ensureStreamableAcceptHeader(req) {
    if (req.method === "GET") {
        if (!String(req.headers.accept || "").includes("text/event-stream")) {
            req.headers.accept = "text/event-stream";
        }
        return;
    }
    if (req.method === "POST") {
        const current = String(req.headers.accept || "");
        if (!current.includes("application/json") || !current.includes("text/event-stream")) {
            req.headers.accept = "application/json, text/event-stream";
        }
    }
}

function containsInitializeMessage(body) {
    if (Array.isArray(body)) return body.some((item) => isInitializeRequest(item));
    return isInitializeRequest(body);
}

function createAgentMcpServerManager({ agentMcpFile, dispatchTool, stdioScriptPath = "", skillDirPath = "" }) {
    let server = null;
    let listeningPort = 0;
    let lastError = "";
    let settings = readAgentMcpSettings(agentMcpFile);
    let lifecycleLock = Promise.resolve();

    // Active official MCP SDK session transports
    const streamSessions = new Map(); // sessionId -> { mcpServer, transport }
    const sseSessions = new Map(); // sessionId -> { mcpServer, transport, keepalive }

    function createConfiguredMcpServer() {
        const mcpServer = new Server(
            AGENT_SERVER_INFO,
            {
                capabilities: {
                    tools: { listChanged: false },
                    resources: {},
                    prompts: {},
                },
                instructions: AGENT_INSTRUCTIONS,
            },
        );

        mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: AGENT_TOOLS,
        }));

        mcpServer.setRequestHandler(ListResourcesRequestSchema, async () => ({
            resources: [],
        }));

        mcpServer.setRequestHandler(ListPromptsRequestSchema, async () => ({
            prompts: [],
        }));

        mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
            const params = request.params || {};
            const toolName = typeof params.name === "string" ? params.name.trim() : "";
            const toolArgs = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
                ? params.arguments
                : {};
            const toolDef = AGENT_TOOLS.find((item) => item.name === toolName);
            if (!toolDef) {
                const err = new Error(`Unknown tool: ${toolName}`);
                err.code = -32602;
                throw err;
            }
            try {
                const rawResult = await dispatchTool(toolName, toolArgs, { settings });
                return formatMcpToolResult(rawResult);
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error || "工具执行失败");
                return {
                    isError: true,
                    content: [{ type: "text", text: JSON.stringify({ error: msg }, null, 2) }],
                    structuredContent: { error: msg },
                };
            }
        });

        return mcpServer;
    }

    function registerStreamSession(sessionId, entry) {
        if (streamSessions.size >= MAX_STREAM_SESSIONS && !streamSessions.has(sessionId)) {
            const oldestKey = streamSessions.keys().next().value;
                if (oldestKey) {
                    const oldest = streamSessions.get(oldestKey);
                    streamSessions.delete(oldestKey);
                    void oldest?.mcpServer.close().catch(() => {});
                }
        }
        streamSessions.set(sessionId, entry);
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

    async function handleStreamableMcpRequest(req, res, corsHeaders) {
        applyCorsHeaders(res, corsHeaders);
        ensureStreamableAcceptHeader(req);
        const sessionId = String(req.headers["mcp-session-id"] || "").trim();

        if (req.method === "GET") {
            if (sessionId && streamSessions.has(sessionId)) {
                await streamSessions.get(sessionId).transport.handleRequest(req, res);
                return;
            }
            // Lightweight standalone SSE keep-alive stream for clients probing GET /mcp before session init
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
            if (sessionId && streamSessions.has(sessionId)) {
                const entry = streamSessions.get(sessionId);
                streamSessions.delete(sessionId);
                await entry.transport.handleRequest(req, res);
                await entry.mcpServer.close().catch(() => {});
                return;
            }
            res.writeHead(204, corsHeaders);
            res.end();
            return;
        }

        if (req.method !== "POST") {
            writeJson(res, 405, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Method not allowed" } }, corsHeaders);
            return;
        }

        let body;
        try {
            body = await readJsonBody(req);
        } catch (err) {
            writeJson(res, err.statusCode || 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: err.message } }, corsHeaders);
            return;
        }

        if (sessionId && streamSessions.has(sessionId)) {
            await streamSessions.get(sessionId).transport.handleRequest(req, res, body);
            return;
        }

        if (!sessionId && containsInitializeMessage(body)) {
            const mcpServer = createConfiguredMcpServer();
            let transport;
            transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: () => crypto.randomUUID(),
                enableJsonResponse: true,
                maxRequestBodySize: MAX_BODY_BYTES,
                onsessioninitialized: (sid) => {
                    registerStreamSession(sid, { mcpServer, transport });
                },
                onsessionclosed: (sid) => {
                    streamSessions.delete(sid);
                },
            });
            transport.onclose = () => {
                if (transport.sessionId) streamSessions.delete(transport.sessionId);
            };
            await mcpServer.connect(transport);
            await transport.handleRequest(req, res, body);
            return;
        }

        // Stateless one-shot fallback (e.g. direct JSON-RPC ping/tools/call without prior initialize session)
        const oneShotServer = createConfiguredMcpServer();
        const oneShotTransport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
            maxRequestBodySize: MAX_BODY_BYTES,
        });
        await oneShotServer.connect(oneShotTransport);
        try {
            await oneShotTransport.handleRequest(req, res, body);
        } finally {
            await oneShotServer.close().catch(() => {});
        }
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
            void handleStreamableMcpRequest(req, res, corsHeaders).catch((err) => {
                if (!res.writableEnded) {
                    writeJson(res, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } }, corsHeaders);
                }
            });
            return;
        }

        if (pathname === "/sse" && req.method === "GET") {
            void (async () => {
                applyCorsHeaders(res, corsHeaders);
                const queryToken = settings.requireToken && urlObj.searchParams.get("token")
                    ? `?token=${encodeURIComponent(urlObj.searchParams.get("token"))}`
                    : "";
                const mcpServer = createConfiguredMcpServer();
                const transport = new SSEServerTransport(`/messages${queryToken}`, res);
                const keepalive = setInterval(() => {
                    if (!res.writableEnded) res.write(": ping\n\n");
                }, 25000);
                const sid = transport.sessionId;
                sseSessions.set(sid, { mcpServer, transport, keepalive });
                transport.onclose = () => {
                    clearInterval(keepalive);
                    sseSessions.delete(sid);
                };
                await mcpServer.connect(transport);
            })().catch(() => {
                if (!res.writableEnded) res.end();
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
                applyCorsHeaders(res, corsHeaders);
                let body;
                try {
                    body = await readJsonBody(req);
                } catch (err) {
                    writeJson(res, err.statusCode || 400, { ok: false, error: err.message }, corsHeaders);
                    return;
                }
                await sse.transport.handlePostMessage(req, res, body);
            })().catch((err) => {
                if (!res.writableEnded) {
                    writeJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }, corsHeaders);
                }
            });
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
        for (const { mcpServer, keepalive } of sseSessions.values()) {
            clearInterval(keepalive);
            await mcpServer.close().catch(() => {});
        }
        sseSessions.clear();

        for (const { mcpServer } of streamSessions.values()) {
            await mcpServer.close().catch(() => {});
        }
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
