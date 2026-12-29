const http = require("node:http");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const { isValidHeaderName, sanitizeHeaderByteString } = require("./chromium-fetch.cjs");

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
    "cookie",
    "cookie2",
    "sec-fetch-dest",
    "sec-fetch-mode",
    "sec-fetch-site",
    "sec-fetch-user",
    "sec-ch-ua",
    "sec-ch-ua-mobile",
    "sec-ch-ua-platform",
    "x-qiguang-timeout-ms",
    "x-qiguang-extra-headers",
]);

const SKIP_RESPONSE_HEADERS = new Set([
    "content-encoding",
    "transfer-encoding",
    "connection",
    "keep-alive",
]);

const MAX_BUFFERED_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_UPLOAD_BODY_BYTES = 250 * 1024 * 1024;
const EARLY_POST_TRANSPORT_RETRY_MAX_MS = 1200;
const CONNECTION_CLOSED_FORMAT_RE = /(?:net::)?(ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_CONNECTION_ABORTED|ERR_SOCKET_NOT_CONNECTED|ERR_HTTP2_PROTOCOL_ERROR|ERR_EMPTY_RESPONSE|ECONNRESET|UND_ERR_SOCKET)/i;
const EARLY_POST_TRANSPORT_ERROR_RE = /ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_CONNECTION_ABORTED|ERR_SOCKET_NOT_CONNECTED|ECONNRESET/i;

function isEarlyPreConnectTransportError(error) {
    if (!error) return false;
    const candidates = [
        error?.message,
        error?.code,
        error?.cause?.message,
        error?.cause?.code,
    ];
    return candidates.some((item) => item && EARLY_POST_TRANSPORT_ERROR_RE.test(String(item)));
}

function formatProxyTransportError(reason) {
    const raw = String(reason || "").trim();
    const matched = raw.match(CONNECTION_CLOSED_FORMAT_RE);
    if (matched) {
        return `网络连接中途断开（${matched[0]}）：如开着梯子/代理，建议关闭代理直连或切换稳定节点后重试；若已等待较长时间，请先查看后台任务记录避免重复提交`;
    }
    return `中转站请求失败：${raw}`;
}

function readBody(req, maxBytes = MAX_UPLOAD_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let settled = false;
        const fail = (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        };
        req.on("data", (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                req.destroy();
                fail(Object.assign(new Error("请求体超过大小限制"), { statusCode: 413 }));
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            if (settled) return;
            settled = true;
            resolve(Buffer.concat(chunks));
        });
        req.on("aborted", () => fail(Object.assign(new Error("客户端中断了请求上传"), { name: "AbortError" })));
        req.on("error", fail);
    });
}

function parseProxyTarget(rawUrl, expectedToken) {
    const clean = rawUrl || "/";
    const prefix = `/proxy/${expectedToken}/`;
    if (!clean || !clean.startsWith(prefix)) return "";
    const rest = clean.slice(prefix.length);
    let target = rest;
    // Only decode if the scheme itself was percent-encoded (e.g. https%3A%2F%2F...);
    // never decodeURI() arbitrary presigned query strings (which corrupts %25 signatures).
    if (/^https?%3a/i.test(rest)) {
        try {
            target = decodeURIComponent(rest);
        } catch {
            // Keep raw form when percent-encoding is already partial
        }
    }
    target = target.replace(/^(https?:)\/*/i, "$1//");
    return /^https?:\/\/[^/]/i.test(target) ? target : "";
}

function buildUpstreamHeaders(req, options = {}) {
    const headers = {};
    const lowerToKey = new Map();
    const setCaseInsensitive = (rawKey, rawVal) => {
        const key = String(rawKey || "").trim();
        if (!isValidHeaderName(key)) return;
        const lower = key.toLowerCase();
        const prevKey = lowerToKey.get(lower);
        if (prevKey && prevKey !== key) {
            delete headers[prevKey];
        }
        lowerToKey.set(lower, key);
        headers[key] = sanitizeHeaderByteString(rawVal);
    };

    for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (lower === "content-length" && options.preserveContentLength && value !== undefined) {
            setCaseInsensitive(key, Array.isArray(value) ? value.join(", ") : value);
            continue;
        }
        if (SKIP_REQUEST_HEADERS.has(lower) || value === undefined) continue;
        setCaseInsensitive(key, Array.isArray(value) ? value.join(", ") : value);
    }

    const extraEncoded = req.headers["x-qiguang-extra-headers"];
    if (typeof extraEncoded === "string" && extraEncoded.trim()) {
        try {
            const decoded = JSON.parse(Buffer.from(extraEncoded.trim(), "base64").toString("utf8"));
            if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
                for (const [k, v] of Object.entries(decoded)) {
                    if (typeof k === "string" && k.trim() && v !== undefined && v !== null) {
                        setCaseInsensitive(k, String(v));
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
    const contentEncoding = String(upstream.headers.get("content-encoding") || "").trim().toLowerCase();
    const skipCompressedContentLength = Boolean(contentEncoding && contentEncoding !== "identity");
    upstream.headers.forEach((value, key) => {
        const cleanKey = String(key || "").trim();
        if (!isValidHeaderName(cleanKey)) return;
        const lower = cleanKey.toLowerCase();
        if (SKIP_RESPONSE_HEADERS.has(lower) || lower.startsWith("access-control-")) return;
        if (lower === "content-length" && skipCompressedContentLength) return;
        headers[cleanKey] = sanitizeHeaderByteString(value);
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

function isLoopbackTargetUrl(rawUrl) {
    try {
        const host = new URL(rawUrl).hostname.toLowerCase();
        return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
    } catch {
        return false;
    }
}

const RESTRICTED_CHROMIUM_FETCH_HEADERS = new Set(["cookie", "cookie2", "origin", "referer", "host"]);

function hasRestrictedChromiumHeaders(headersObj) {
    if (!headersObj || typeof headersObj !== "object") return false;
    for (const key of Object.keys(headersObj)) {
        if (RESTRICTED_CHROMIUM_FETCH_HEADERS.has(String(key).toLowerCase())) {
            return true;
        }
    }
    return false;
}

function selectProxyFetch(customFetchImpl, targetUrl, fetchInit, shouldStreamUpload) {
    if (
        typeof customFetchImpl === "function" &&
        !shouldStreamUpload &&
        !isLoopbackTargetUrl(targetUrl) &&
        !hasRestrictedChromiumHeaders(fetchInit?.headers)
    ) {
        return customFetchImpl;
    }
    return fetch;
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

async function testChannelConnection(channel, options = {}) {
    const startedAt = Date.now();
    const baseUrl = normalizeBaseUrl(channel?.baseUrl);
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
        return { ok: false, status: 0, latencyMs: 0, message: "接口地址格式不对，请填写 http:// 或 https:// 开头的网址", models: [] };
    }

    const apiKey = String(channel?.apiKey || "").trim();
    const apiFormat = channel?.apiFormat === "gemini"
        ? "gemini"
        : channel?.apiFormat === "midjourney"
            ? "midjourney"
            : channel?.apiFormat === "custom"
                ? "custom"
                : "openai";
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
    } else if (apiFormat === "midjourney") {
        const mjRoot = baseUrl.replace(/\/v1$/i, "");
        targetUrl = joinChannelUrl(mjRoot, "/mj/task/list-by-condition");
        if (apiKey && !headers["mj-api-secret"] && !headers["Mj-Api-Secret"]) {
            headers["mj-api-secret"] = apiKey;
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
        const testFetch = selectProxyFetch(options?.fetchImpl, targetUrl, { headers }, false);
        const res = await testFetch(targetUrl, {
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
            if (apiFormat === "midjourney" && !channel?.testEndpoint) {
                return {
                    ok: true,
                    status: res.status,
                    latencyMs,
                    message: `渠道地址已连通（耗时 ${latencyMs}ms）。Midjourney 专用异步通道无模型列表接口，可直接在图片节点使用`,
                    models: [],
                };
            }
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

async function startLocalProxyServer(options = {}) {
    const token = crypto.randomBytes(16).toString("hex");
    const customFetchImpl = typeof options?.fetchImpl === "function" ? options.fetchImpl : null;
    const customFallbackFetchImpl = typeof options?.fallbackFetchImpl === "function" ? options.fallbackFetchImpl : null;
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
            const hasRequestBody = req.method !== "GET" && req.method !== "HEAD";
            const contentLengthNum = Number(req.headers["content-length"]);
            const shouldStreamUpload = hasRequestBody && (
                (Number.isFinite(contentLengthNum) && contentLengthNum > MAX_BUFFERED_REQUEST_BYTES)
                || (!Number.isFinite(contentLengthNum) && Boolean(req.headers["transfer-encoding"]))
            );
            const fetchInit = {
                method: req.method,
                headers: buildUpstreamHeaders(req, { preserveContentLength: shouldStreamUpload && Number.isFinite(contentLengthNum) && contentLengthNum > 0 }),
                redirect: "follow",
                signal: controller.signal,
            };
            if (hasRequestBody) {
                if (shouldStreamUpload) {
                    fetchInit.body = Readable.toWeb(req);
                    fetchInit.duplex = "half";
                } else if (contentLengthNum !== 0) {
                    fetchInit.body = await readBody(req);
                }
            }
            const fallbackFetch = customFallbackFetchImpl || fetch;
            const selectedFetch = selectProxyFetch(customFetchImpl, target, fetchInit, shouldStreamUpload);
            const activeFetch = selectedFetch === fetch ? fallbackFetch : selectedFetch;
            const fetchStartedAt = Date.now();
            let upstream;
            try {
                upstream = await activeFetch(target, fetchInit);
            } catch (primaryError) {
                const elapsedMs = Date.now() - fetchStartedAt;
                const isAbortOrTimeout =
                    controller.signal.aborted
                    || primaryError?.name === "AbortError"
                    || String(primaryError?.message || "").includes("PROXY_UPSTREAM_TIMEOUT");
                const canRetryGet = !hasRequestBody;
                const canRetryEarlyPost =
                    hasRequestBody
                    && !shouldStreamUpload
                    && elapsedMs <= EARLY_POST_TRANSPORT_RETRY_MAX_MS
                    && isEarlyPreConnectTransportError(primaryError);
                if (activeFetch !== fallbackFetch && !isAbortOrTimeout && (canRetryGet || canRetryEarlyPost)) {
                    // Fallback to Node fetch once on idempotent GET/HEAD errors or immediate pre-connect socket resets on buffered POSTs
                    try {
                        upstream = await fallbackFetch(target, fetchInit);
                    } catch (fallbackError) {
                        throw canRetryEarlyPost ? primaryError : fallbackError;
                    }
                } else {
                    throw primaryError;
                }
            }
            clearTimeout(timer);
            res.writeHead(upstream.status, buildResponseHeaders(upstream));
            if (req.method === "HEAD" || !upstream.body) {
                if (upstream.body && typeof upstream.body.cancel === "function") {
                    await upstream.body.cancel().catch(() => {});
                }
                res.end();
                return;
            }
            const stream = Readable.fromWeb(upstream.body);
            // Guard against silent mid-stream stalls without cutting off slow active downloads
            let bodyIdleTimer = null;
            const clearBodyIdleTimer = () => {
                if (bodyIdleTimer) {
                    clearTimeout(bodyIdleTimer);
                    bodyIdleTimer = null;
                }
            };
            const resetBodyIdleTimer = () => {
                clearBodyIdleTimer();
                bodyIdleTimer = setTimeout(() => {
                    stream.destroy(new Error("PROXY_UPSTREAM_TIMEOUT"));
                }, timeoutMs);
            };
            resetBodyIdleTimer();
            stream.on("data", resetBodyIdleTimer);
            stream.on("end", clearBodyIdleTimer);
            stream.on("close", clearBodyIdleTimer);
            res.on("close", () => {
                clearBodyIdleTimer();
                if (!res.writableEnded) stream.destroy();
            });
            stream.on("error", () => {
                clearBodyIdleTimer();
                if (!res.headersSent) sendJson(res, 502, { error: "上游响应流中断" });
                else res.destroy();
            });
            stream.pipe(res);
        } catch (error) {
            clearTimeout(timer);
            if (error?.statusCode === 413 && !res.headersSent) {
                sendJson(res, 413, { error: error.message || "请求体过大" });
                return;
            }
            const isTimeout = error?.name === "AbortError" || String(error?.message || "").includes("PROXY_UPSTREAM_TIMEOUT");
            if (res.headersSent) {
                res.destroy();
                return;
            }
            if (isTimeout) {
                sendJson(res, 504, { error: `请求中转站超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络或调大渠道超时时间` });
            } else {
                const reason = error instanceof Error ? error.message : String(error);
                sendJson(res, 502, { error: formatProxyTransportError(reason) });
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
    buildResponseHeaders,
    selectProxyFetch,
    formatProxyTransportError,
    isEarlyPreConnectTransportError,
};
