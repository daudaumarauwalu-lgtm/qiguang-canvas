const { Readable } = require("node:stream");

const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Convert any HTTP header value decoded by Chromium (which may contain UTF-8
 * characters > 255 such as Chinese filenames in Content-Disposition) back into
 * a WebIDL-safe Latin-1 ByteString (0..255) without losing raw UTF-8 bytes,
 * while stripping CR/LF/NUL control characters.
 */
function sanitizeHeaderByteString(rawValue) {
    const str = String(rawValue ?? "").replace(/[\r\n\0]+/g, " ").trim();
    if (!str) return "";
    let hasNonLatin1 = false;
    for (let i = 0; i < str.length; i += 1) {
        if (str.charCodeAt(i) > 255) {
            hasNonLatin1 = true;
            break;
        }
    }
    return hasNonLatin1 ? Buffer.from(str, "utf8").toString("latin1") : str;
}

function isValidHeaderName(name) {
    return typeof name === "string" && VALID_HEADER_NAME_RE.test(name);
}

function buildSafeWebHeaders(rawHeaders) {
    const headers = new Headers();
    if (!rawHeaders || typeof rawHeaders !== "object") return headers;

    for (const [rawKey, rawVal] of Object.entries(rawHeaders)) {
        const key = String(rawKey || "").trim();
        if (!isValidHeaderName(key) || rawVal === undefined || rawVal === null) continue;
        // Node/Chromium merges Set-Cookie as an array; other multi-value headers join with ", "
        const values = Array.isArray(rawVal) ? rawVal : [rawVal];
        for (const item of values) {
            const safeVal = sanitizeHeaderByteString(item);
            try {
                headers.append(key, safeVal);
            } catch {
                // Skip individual malformed upstream header rather than crashing main process
            }
        }
    }
    return headers;
}

function normalizeRequestHeaders(initHeaders) {
    const out = [];
    if (!initHeaders) return out;
    if (typeof initHeaders.forEach === "function") {
        initHeaders.forEach((value, key) => {
            const cleanKey = String(key || "").trim();
            if (isValidHeaderName(cleanKey) && value !== undefined && value !== null) {
                out.push([cleanKey, sanitizeHeaderByteString(value)]);
            }
        });
        return out;
    }
    if (Array.isArray(initHeaders)) {
        for (const pair of initHeaders) {
            if (!Array.isArray(pair) || pair.length < 2) continue;
            const cleanKey = String(pair[0] || "").trim();
            if (isValidHeaderName(cleanKey) && pair[1] !== undefined && pair[1] !== null) {
                out.push([cleanKey, sanitizeHeaderByteString(pair[1])]);
            }
        }
        return out;
    }
    if (typeof initHeaders === "object") {
        for (const [key, value] of Object.entries(initHeaders)) {
            const cleanKey = String(key || "").trim();
            if (!isValidHeaderName(cleanKey) || value === undefined || value === null) continue;
            const joined = Array.isArray(value) ? value.join(", ") : String(value);
            out.push([cleanKey, sanitizeHeaderByteString(joined)]);
        }
    }
    return out;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * Safe replacement for Electron's `net.fetch` built directly on `net.request`.
 * Preserves Chromium's system proxy, certificate store, and redirect handling,
 * while preventing uncaught ByteString exceptions on non-ASCII upstream headers.
 */
function createChromiumFetch(electronNet) {
    if (!electronNet || typeof electronNet.request !== "function") {
        throw new Error("createChromiumFetch requires Electron net module");
    }

    return function chromiumFetch(input, init = {}) {
        return new Promise((resolve, reject) => {
            const signal = init?.signal;
            if (signal?.aborted) {
                reject(signal.reason instanceof Error ? signal.reason : Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
                return;
            }

            let url;
            try {
                url = typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input?.url || "");
                if (!url) throw new Error("Invalid request URL");
            } catch (err) {
                reject(err);
                return;
            }

            const method = String(init?.method || "GET").toUpperCase();
            const redirectMode = init?.redirect || "follow";
            let req = null;
            let settled = false;
            let responseBodyCleanup = null;

            const cleanupAbort = () => {
                if (signal) {
                    signal.removeEventListener("abort", onAbort);
                }
            };

            const fail = (err) => {
                if (settled) return;
                settled = true;
                cleanupAbort();
                reject(err instanceof Error ? err : new Error(String(err || "Network request failed")));
            };

            const onAbort = () => {
                const abortErr = signal?.reason instanceof Error
                    ? signal.reason
                    : Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
                if (responseBodyCleanup) {
                    responseBodyCleanup(abortErr);
                }
                if (req) {
                    try {
                        req.abort();
                    } catch {}
                }
                fail(abortErr);
            };

            if (signal) {
                signal.addEventListener("abort", onAbort, { once: true });
            }

            try {
                req = electronNet.request({
                    url,
                    method,
                    redirect: redirectMode === "manual" ? "manual" : redirectMode === "error" ? "error" : "follow",
                });

                for (const [k, v] of normalizeRequestHeaders(init?.headers)) {
                    try {
                        req.setHeader(k, v);
                    } catch {
                        // Ignore restricted or rejected header names on Chromium ClientRequest
                    }
                }

                req.on("error", (err) => {
                    if (responseBodyCleanup) {
                        responseBodyCleanup(err);
                    }
                    fail(err);
                });

                req.on("abort", () => {
                    const abortErr = signal?.reason instanceof Error
                        ? signal.reason
                        : Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
                    if (responseBodyCleanup) {
                        responseBodyCleanup(abortErr);
                    }
                    fail(abortErr);
                });

                req.on("response", (resp) => {
                    try {
                        const status = Number(resp.statusCode) || 200;
                        const statusText = sanitizeHeaderByteString(resp.statusMessage || "");
                        const headers = buildSafeWebHeaders(resp.headers);

                        if (method === "HEAD" || NULL_BODY_STATUSES.has(status)) {
                            settled = true;
                            cleanupAbort();
                            resp.resume();
                            resolve(new Response(null, { status, statusText, headers }));
                            return;
                        }

                        let streamClosed = false;
                        const webBody = new ReadableStream({
                            start(controller) {
                                responseBodyCleanup = (err) => {
                                    if (streamClosed) return;
                                    streamClosed = true;
                                    try {
                                        controller.error(err);
                                    } catch {}
                                };

                                resp.on("data", (chunk) => {
                                    if (streamClosed) return;
                                    try {
                                        const view = Buffer.isBuffer(chunk)
                                            ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                                            : new Uint8Array(Buffer.from(chunk));
                                        controller.enqueue(view);
                                        if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                                            resp.pause();
                                        }
                                    } catch {
                                        streamClosed = true;
                                        try {
                                            req.abort();
                                        } catch {}
                                    }
                                });

                                resp.on("end", () => {
                                    cleanupAbort();
                                    if (streamClosed) return;
                                    streamClosed = true;
                                    try {
                                        controller.close();
                                    } catch {}
                                });

                                resp.on("aborted", () => {
                                    cleanupAbort();
                                    if (streamClosed) return;
                                    streamClosed = true;
                                    const abortErr = signal?.reason instanceof Error
                                        ? signal.reason
                                        : new Error("Upstream response stream aborted");
                                    try {
                                        controller.error(abortErr);
                                    } catch {}
                                });

                                resp.on("error", (err) => {
                                    cleanupAbort();
                                    if (streamClosed) return;
                                    streamClosed = true;
                                    try {
                                        controller.error(err);
                                    } catch {}
                                });
                            },
                            pull() {
                                if (!streamClosed) {
                                    try {
                                        resp.resume();
                                    } catch {}
                                }
                            },
                            cancel() {
                                streamClosed = true;
                                cleanupAbort();
                                try {
                                    req.abort();
                                } catch {}
                            },
                        });

                        settled = true;
                        resolve(new Response(webBody, { status, statusText, headers }));
                    } catch (err) {
                        try {
                            req.abort();
                        } catch {}
                        fail(err);
                    }
                });

                const body = init?.body;
                if (body === undefined || body === null || method === "GET" || method === "HEAD") {
                    req.end();
                } else if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
                    req.write(Buffer.isBuffer(body) ? body : Buffer.from(body.buffer, body.byteOffset, body.byteLength));
                    req.end();
                } else if (body instanceof ArrayBuffer) {
                    req.write(Buffer.from(body));
                    req.end();
                } else if (typeof body === "string") {
                    req.write(Buffer.from(body, "utf8"));
                    req.end();
                } else if (typeof body.getReader === "function") {
                    const nodeReadable = Readable.fromWeb(body);
                    nodeReadable.on("data", (chunk) => {
                        try {
                            req.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                        } catch (writeErr) {
                            nodeReadable.destroy(writeErr);
                        }
                    });
                    nodeReadable.on("end", () => {
                        try {
                            req.end();
                        } catch {}
                    });
                    nodeReadable.on("error", (streamErr) => {
                        try {
                            req.abort();
                        } catch {}
                        fail(streamErr);
                    });
                } else {
                    req.write(Buffer.from(String(body), "utf8"));
                    req.end();
                }
            } catch (err) {
                fail(err);
            }
        });
    };
}

module.exports = {
    sanitizeHeaderByteString,
    isValidHeaderName,
    buildSafeWebHeaders,
    normalizeRequestHeaders,
    createChromiumFetch,
};
