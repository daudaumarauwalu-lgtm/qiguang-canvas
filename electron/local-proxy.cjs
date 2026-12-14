const http = require("node:http");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");

const CORS_HEADERS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "*",
    "access-control-allow-headers": "*",
    "access-control-expose-headers": "*",
    "access-control-max-age": "86400",
};

const SKIP_REQUEST_HEADERS = new Set([
    "host",
    "connection",
    "content-length",
    "accept-encoding",
    "origin",
    "referer",
    "sec-fetch-dest",
    "sec-fetch-mode",
    "sec-fetch-site",
    "x-qiguang-timeout-ms",
    "x-qiguang-extra-headers",
]);

const SKIP_RESPONSE_HEADERS = new Set([
    "content-encoding",
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
]);

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
    });
}

function parseProxyTarget(rawUrl, expectedToken) {
    const clean = (rawUrl || "/").split("?")[0] === rawUrl ? rawUrl : rawUrl;
    const prefix = `/proxy/${expectedToken}/`;
    if (!clean || !clean.startsWith(prefix)) return "";
    const rest = clean.slice(prefix.length);
    let target = rest;
    try {
        target = decodeURI(rest);
    } catch {
        // Keep raw form when percent-encoding is already partial
    }
    target = target.replace(/^(https?:)\/*/i, "$1//");
    return /^https?:\/\/[^/]/i.test(target) ? target : "";
}

function buildUpstreamHeaders(req) {
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (SKIP_REQUEST_HEADERS.has(lower) || value === undefined) continue;
        headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }

    const extraEncoded = req.headers["x-qiguang-extra-headers"];
    if (typeof extraEncoded === "string" && extraEncoded.trim()) {
        try {
            const decoded = JSON.parse(Buffer.from(extraEncoded.trim(), "base64").toString("utf8"));
            if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
                for (const [k, v] of Object.entries(decoded)) {
                    if (typeof k === "string" && k.trim() && v !== undefined && v !== null) {
                        headers[k.trim()] = String(v);
                    }
                }
            }
        } catch {
            // Ignore malformed custom header envelope
        }
    }
    return headers;
}

function buildResponseHeaders(upstream) {
    const headers = { ...CORS_HEADERS };
    upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (SKIP_RESPONSE_HEADERS.has(lower) || lower.startsWith("access-control-")) return;
        headers[key] = value;
    });
    return headers;
}

function sendJson(res, status, payload) {
    res.writeHead(status, { ...CORS_HEADERS, "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(payload));
}

function normalizeBaseUrl(baseUrl) {
    return String(baseUrl || "").trim().replace(/\/+$/, "");
}

function joinChannelUrl(baseUrl, pathOrUrl) {
    const raw = String(pathOrUrl || "").trim();
    if (/^https?:\/\//i.test(raw)) return raw;
    const base = normalizeBaseUrl(baseUrl);
    if (!base) return "";
    const cleanPath = raw.startsWith("/") ? raw : `/${raw}`;
    if (base.toLowerCase().endsWith("/v1") && cleanPath.toLowerCase().startsWith("/v1/")) {
        return `${base}${cleanPath.slice(3)}`;
    }
    return `${base}${cleanPath}`;
}

async function testChannelConnection(channel) {
    const startedAt = Date.now();
    const baseUrl = normalizeBaseUrl(channel?.baseUrl);
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
        return { ok: false, status: 0, latencyMs: 0, message: "接口地址格式不对，请填写 http:// 或 https:// 开头的网址", models: [] };
    }

    const apiKey = String(channel?.apiKey || "").trim();
    const apiFormat = channel?.apiFormat === "gemini" ? "gemini" : channel?.apiFormat === "custom" ? "custom" : "openai";
    const timeoutMs = Math.max(3000, Math.min(Number(channel?.timeoutMs) || 30000, 60000));
    const headers = { ...(channel?.headers && typeof channel.headers === "object" ? channel.headers : {}) };

    let targetUrl = "";
    if (channel?.testEndpoint && String(channel.testEndpoint).trim()) {
        targetUrl = joinChannelUrl(baseUrl, String(channel.testEndpoint).trim());
    } else if (apiFormat === "gemini") {
        targetUrl = joinChannelUrl(baseUrl, "/v1beta/models");
        if (apiKey && !headers["x-goog-api-key"] && !headers["X-Goog-Api-Key"]) {
            headers["x-goog-api-key"] = apiKey;
        }
    } else {
        targetUrl = joinChannelUrl(baseUrl, "/v1/models");
    }

    if (apiKey && apiFormat !== "gemini" && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) {
        headers.Authorization = `Bearer ${apiKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("TIMEOUT")), timeoutMs);

    try {
        const res = await fetch(targetUrl, {
            method: "GET",
            headers,
            signal: controller.signal,
            redirect: "follow",
        });
        const latencyMs = Date.now() - startedAt;
        const text = await res.text().catch(() => "");
        let parsed = null;
        try {
            parsed = text ? JSON.parse(text) : null;
        } catch {
            parsed = null;
        }

        if (res.status === 401 || res.status === 403) {
            return {
                ok: false,
                status: res.status,
                latencyMs,
                message: `连接成功但密钥被拒绝（HTTP ${res.status}），请检查 API Key 是否填写正确或额度是否充足`,
                models: [],
            };
        }
        if (res.status === 404) {
            return {
                ok: false,
                status: res.status,
                latencyMs,
                message: `渠道地址可连通，但测试路径返回 404（${targetUrl}）。部分专用中转站没有 /v1/models 列表接口，不影响直接使用模型`,
                models: [],
            };
        }
        if (!res.ok) {
            const detail = parsed?.error?.message || parsed?.message || parsed?.msg || text.slice(0, 120);
            return {
                ok: false,
                status: res.status,
                latencyMs,
                message: `中转站返回异常（HTTP ${res.status}）${detail ? `：${detail}` : ""}`,
                models: [],
            };
        }

        const models = [];
        if (Array.isArray(parsed?.data)) {
            for (const item of parsed.data) {
                if (item && typeof item.id === "string" && item.id.trim()) models.push(item.id.trim());
            }
        } else if (Array.isArray(parsed?.models)) {
            for (const item of parsed.models) {
                const rawName = typeof item === "string" ? item : item?.name || item?.id;
                if (typeof rawName === "string" && rawName.trim()) {
                    models.push(rawName.trim().replace(/^models\//, ""));
                }
            }
        }

        const uniqueModels = Array.from(new Set(models));
        return {
            ok: true,
            status: res.status,
            latencyMs,
            message: uniqueModels.length
                ? `连接成功（耗时 ${latencyMs}ms），识别到 ${uniqueModels.length} 个可用模型`
                : `连接成功（耗时 ${latencyMs}ms），接口响应正常`,
            models: uniqueModels,
        };
    } catch (error) {
        const latencyMs = Date.now() - startedAt;
        const reason = error instanceof Error ? error.message : String(error);
        if (reason.includes("TIMEOUT") || error?.name === "AbortError") {
            return { ok: false, status: 504, latencyMs, message: `连接超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或中转站地址`, models: [] };
        }
        return { ok: false, status: 0, latencyMs, message: `无法连接到中转站：${reason}`, models: [] };
    } finally {
        clearTimeout(timer);
    }
}

async function startLocalProxyServer() {
    const token = crypto.randomBytes(16).toString("hex");
    const server = http.createServer(async (req, res) => {
        if (req.method === "OPTIONS") {
            res.writeHead(204, CORS_HEADERS);
            res.end();
            return;
        }

        if (req.url === "/health") {
            sendJson(res, 200, { ok: true, app: "qiguang-huajing-desktop" });
            return;
        }

        const target = parseProxyTarget(req.url || "/", token);
        if (!target) {
            sendJson(res, 403, { error: "Invalid proxy path or token" });
            return;
        }

        const rawTimeout = Number(req.headers["x-qiguang-timeout-ms"]);
        const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 1000 ? Math.min(rawTimeout, 900000) : 120000;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error("PROXY_UPSTREAM_TIMEOUT")), timeoutMs);
        res.on("close", () => {
            if (!res.writableEnded) controller.abort();
        });

        try {
            const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req);
            const upstream = await fetch(target, {
                method: req.method,
                headers: buildUpstreamHeaders(req),
                body,
                redirect: "follow",
                signal: controller.signal,
            });
            clearTimeout(timer);
            res.writeHead(upstream.status, buildResponseHeaders(upstream));
            if (!upstream.body) {
                res.end();
                return;
            }
            const stream = Readable.fromWeb(upstream.body);
            res.on("close", () => stream.destroy());
            stream.on("error", () => {
                if (!res.headersSent) sendJson(res, 502, { error: "上游响应流中断" });
                else res.destroy();
            });
            stream.pipe(res);
        } catch (error) {
            clearTimeout(timer);
            const isTimeout = error?.name === "AbortError" || String(error?.message || "").includes("PROXY_UPSTREAM_TIMEOUT");
            if (res.headersSent) {
                res.destroy();
                return;
            }
            if (isTimeout) {
                sendJson(res, 504, { error: `请求中转站超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络或调大渠道超时时间` });
            } else {
                const reason = error instanceof Error ? error.message : String(error);
                sendJson(res, 502, { error: `中转站请求失败：${reason}` });
            }
        }
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });

    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
        server,
        port,
        token,
        proxyBaseUrl: `http://127.0.0.1:${port}/proxy/${token}`,
        close: () =>
            new Promise((resolve) => {
                if (typeof server.closeAllConnections === "function") server.closeAllConnections();
                server.close(() => resolve());
            }),
    };
}

module.exports = {
    startLocalProxyServer,
    testChannelConnection,
    parseProxyTarget,
    buildUpstreamHeaders,
};
