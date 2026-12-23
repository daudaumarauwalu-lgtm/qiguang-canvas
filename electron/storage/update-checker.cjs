function parseSemverParts(version) {
    const match = String(version || "").trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isNewerVersion(latest, current) {
    const a = parseSemverParts(latest);
    const b = parseSemverParts(current);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i += 1) {
        if (a[i] > b[i]) return true;
        if (a[i] < b[i]) return false;
    }
    return false;
}

function findReleaseAssets(release) {
    const assets = Array.isArray(release?.assets) ? release.assets : [];
    const installerAsset = assets.find((item) => /\.exe$/i.test(String(item?.name || ""))) || null;
    const portableAsset = assets.find((item) => /\.zip$/i.test(String(item?.name || ""))) || null;
    return {
        installerUrl: installerAsset ? String(installerAsset.browser_download_url || "").trim() : "",
        installerName: installerAsset ? String(installerAsset.name || "").trim() : "",
        installerSize: installerAsset && typeof installerAsset.size === "number" ? installerAsset.size : 0,
        portableUrl: portableAsset ? String(portableAsset.browser_download_url || "").trim() : "",
        portableName: portableAsset ? String(portableAsset.name || "").trim() : "",
    };
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("UPDATE_TIMEOUT")), timeoutMs);
    try {
        return await fetchImpl(url, {
            ...init,
            signal: controller.signal,
        });
    } finally {
        clearTimeout(timer);
    }
}

function isGithubRateLimited(response, bodyText) {
    if (response?.status === 429) return true;
    if (response?.status !== 403) return false;
    const remaining = String(response?.headers?.get?.("x-ratelimit-remaining") || "").trim();
    if (remaining === "0") return true;
    return /rate limit/i.test(String(bodyText || ""));
}

function parseExpandedAssetsHtml(html, webBaseUrl) {
    const result = {
        installerUrl: "",
        installerName: "",
        installerSize: 0,
        portableUrl: "",
        portableName: "",
    };
    const source = String(html || "");
    const anchorRe = /<a\b[^>]*href="([^"]*\/releases\/download\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = anchorRe.exec(source)) !== null) {
        const rawHref = String(match[1] || "").trim();
        if (!rawHref) continue;
        let fullUrl = "";
        try {
            fullUrl = new URL(rawHref, webBaseUrl).toString();
        } catch {
            continue;
        }
        const strippedText = String(match[2] || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
        let fallbackName = "";
        try {
            fallbackName = decodeURIComponent(rawHref.split("/").pop() || "").trim();
        } catch {
            fallbackName = String(rawHref.split("/").pop() || "").trim();
        }
        const displayName = strippedText || fallbackName;
        if (!result.installerUrl && (/\.exe$/i.test(rawHref) || /\.exe$/i.test(displayName))) {
            result.installerUrl = fullUrl;
            result.installerName = displayName;
            result.installerSize = 0;
        } else if (!result.portableUrl && (/\.zip$/i.test(rawHref) || /\.zip$/i.test(displayName))) {
            result.portableUrl = fullUrl;
            result.portableName = displayName;
        }
    }
    return result;
}

// Explicit fallback for external GitHub REST API unauthenticated rate-limiting (60/hour per IP,
// commonly exhausted on shared proxy nodes) or transient API errors; falls back to GitHub web release JSON.
async function checkGithubWebReleaseFallback({
    repo,
    currentVersion,
    fallbackDownloadUrl,
    fallbackNotice,
    fetchImpl,
    webBaseUrl,
    timeoutMs,
}) {
    const cleanWebBase = String(webBaseUrl || "https://github.com").replace(/\/+$/, "");
    try {
        const latestResponse = await fetchWithTimeout(
            fetchImpl,
            `${cleanWebBase}/${repo}/releases/latest`,
            {
                method: "GET",
                headers: {
                    Accept: "application/json",
                    "User-Agent": "qiguang-huajing-desktop",
                },
            },
            timeoutMs,
        );

        if (latestResponse.status === 404) {
            return {
                ok: true,
                result: {
                    status: "up-to-date",
                    currentVersion,
                    latestVersion: currentVersion,
                    hasUpdate: false,
                    repo,
                    htmlUrl: `${cleanWebBase}/${repo}/releases`,
                    publishedAt: "",
                    releaseNotes: "",
                    installerUrl: "",
                    installerName: "",
                    installerSize: 0,
                    portableUrl: "",
                    portableName: "",
                    fallbackDownloadUrl,
                    fallbackNotice,
                    message: `当前已是最新版本（${currentVersion}）`,
                },
            };
        }

        if (!latestResponse.ok) {
            return { ok: false };
        }

        const payload = await latestResponse.json();
        const latestVersion = String(payload?.tag_name || "").trim();
        if (!latestVersion) {
            return {
                ok: true,
                result: {
                    status: "up-to-date",
                    currentVersion,
                    latestVersion: currentVersion,
                    hasUpdate: false,
                    repo,
                    htmlUrl: `${cleanWebBase}/${repo}/releases`,
                    publishedAt: "",
                    releaseNotes: "",
                    installerUrl: "",
                    installerName: "",
                    installerSize: 0,
                    portableUrl: "",
                    portableName: "",
                    fallbackDownloadUrl,
                    fallbackNotice,
                    message: `当前已是最新版本（${currentVersion}）`,
                },
            };
        }

        const hasUpdate = isNewerVersion(latestVersion, currentVersion);
        const rawUpdateUrl = String(payload?.update_url || "").trim();
        const htmlUrl = rawUpdateUrl.startsWith("/")
            ? `${cleanWebBase}${rawUpdateUrl}`
            : `${cleanWebBase}/${repo}/releases/tag/${encodeURIComponent(latestVersion)}`;

        let assetInfo = {
            installerUrl: "",
            installerName: "",
            installerSize: 0,
            portableUrl: "",
            portableName: "",
        };

        if (hasUpdate) {
            try {
                const assetsResponse = await fetchWithTimeout(
                    fetchImpl,
                    `${cleanWebBase}/${repo}/releases/expanded_assets/${encodeURIComponent(latestVersion)}`,
                    {
                        method: "GET",
                        headers: {
                            Accept: "text/html",
                            "User-Agent": "qiguang-huajing-desktop",
                        },
                    },
                    timeoutMs,
                );
                if (assetsResponse.ok) {
                    const html = await assetsResponse.text();
                    assetInfo = parseExpandedAssetsHtml(html, cleanWebBase);
                }
            } catch {
                // Keep has-update result with htmlUrl even if expanded asset list fetch fails.
            }
        }

        return {
            ok: true,
            result: {
                status: hasUpdate ? "has-update" : "up-to-date",
                currentVersion,
                latestVersion,
                hasUpdate,
                repo,
                htmlUrl,
                publishedAt: "",
                releaseNotes: "",
                ...assetInfo,
                fallbackDownloadUrl,
                fallbackNotice,
                message: hasUpdate
                    ? `发现新版本 ${latestVersion}！如直接从 GitHub 下载较慢，可前往群文件或备用网盘下载。`
                    : `当前已是最新版本（${currentVersion}）`,
            },
        };
    } catch {
        return { ok: false };
    }
}

async function checkGithubReleaseUpdate({
    currentVersion,
    updateConfig,
    channelsConfig,
    fetchImpl = fetch,
    apiBaseUrl = "https://api.github.com",
    webBaseUrl = "https://github.com",
}) {
    const repoFromChannels = channelsConfig?.updateSettings?.githubRepo;
    const repo = String(repoFromChannels || updateConfig?.githubRepo || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    const fallbackDownloadUrl = String(channelsConfig?.updateSettings?.fallbackDownloadUrl || updateConfig?.fallbackDownloadUrl || "").trim();
    const fallbackNotice = String(
        channelsConfig?.updateSettings?.fallbackNotice
        || updateConfig?.fallbackNotice
        || "国内直连 GitHub 较慢或超时时，可前往群文件或备用网盘下载最新版本。"
    ).trim();

    if (!repo || !repo.includes("/")) {
        return {
            status: "unconfigured",
            currentVersion,
            latestVersion: currentVersion,
            hasUpdate: false,
            repo: "",
            htmlUrl: "",
            publishedAt: "",
            releaseNotes: "",
            installerUrl: "",
            installerName: "",
            installerSize: 0,
            portableUrl: "",
            portableName: "",
            fallbackDownloadUrl,
            fallbackNotice,
            message: "尚未配置 GitHub 更新仓库地址，可直接使用备用下载地址或等待后续版本配置。",
        };
    }

    const timeoutMs = Math.max(1500, Math.min(Number(updateConfig?.checkTimeoutMs) || 6000, 20000));
    const cleanWebBase = String(webBaseUrl || "https://github.com").replace(/\/+$/, "");

    try {
        const endpoint = `${apiBaseUrl.replace(/\/+$/, "")}/repos/${repo}/releases/latest`;
        const response = await fetchWithTimeout(
            fetchImpl,
            endpoint,
            {
                method: "GET",
                headers: {
                    Accept: "application/vnd.github+json",
                    "User-Agent": "qiguang-huajing-desktop",
                },
            },
            timeoutMs,
        );

        if (response.status === 404) {
            return {
                status: "up-to-date",
                currentVersion,
                latestVersion: currentVersion,
                hasUpdate: false,
                repo,
                htmlUrl: `${cleanWebBase}/${repo}/releases`,
                publishedAt: "",
                releaseNotes: "",
                installerUrl: "",
                installerName: "",
                installerSize: 0,
                portableUrl: "",
                portableName: "",
                fallbackDownloadUrl,
                fallbackNotice,
                message: `当前已是最新版本（${currentVersion}）`,
            };
        }

        if (!response.ok) {
            const bodyText = typeof response.text === "function" ? await response.text().catch(() => "") : "";
            const rateLimited = isGithubRateLimited(response, bodyText);
            const fallback = await checkGithubWebReleaseFallback({
                repo,
                currentVersion,
                fallbackDownloadUrl,
                fallbackNotice,
                fetchImpl,
                webBaseUrl: cleanWebBase,
                timeoutMs,
            });
            if (fallback.ok) {
                return fallback.result;
            }
            return {
                status: "unreachable",
                reason: rateLimited ? "rate-limited" : "http-error",
                currentVersion,
                latestVersion: currentVersion,
                hasUpdate: false,
                repo,
                htmlUrl: `${cleanWebBase}/${repo}/releases`,
                publishedAt: "",
                releaseNotes: "",
                installerUrl: "",
                installerName: "",
                installerSize: 0,
                portableUrl: "",
                portableName: "",
                fallbackDownloadUrl,
                fallbackNotice,
                message: rateLimited
                    ? "当前代理或网络出口查询 GitHub 次数已达上限（常见于共享代理节点），不影响本地画布正常使用。可切换代理节点重试，或直接打开 GitHub 下载页查看。"
                    : `GitHub 服务暂时异常（HTTP ${response.status}），不影响本地画布正常使用。可稍后重试或直接打开 GitHub 下载页查看。`,
            };
        }

        const release = await response.json();
        const latestVersion = String(release?.tag_name || release?.name || currentVersion).trim();
        const hasUpdate = isNewerVersion(latestVersion, currentVersion);
        const assetInfo = findReleaseAssets(release);
        return {
            status: hasUpdate ? "has-update" : "up-to-date",
            currentVersion,
            latestVersion,
            hasUpdate,
            repo,
            htmlUrl: String(release?.html_url || `${cleanWebBase}/${repo}/releases`),
            publishedAt: String(release?.published_at || ""),
            releaseNotes: String(release?.body || ""),
            ...assetInfo,
            fallbackDownloadUrl,
            fallbackNotice,
            message: hasUpdate
                ? `发现新版本 ${latestVersion}！如直接从 GitHub 下载较慢，可前往群文件或备用网盘下载。`
                : `当前已是最新版本（${currentVersion}）`,
        };
    } catch (err) {
        const isTimeout = err?.name === "AbortError" || /UPDATE_TIMEOUT|ETIMEDOUT|timeout/i.test(String(err?.message || ""));
        return {
            status: "unreachable",
            reason: isTimeout ? "timeout" : "network-error",
            currentVersion,
            latestVersion: currentVersion,
            hasUpdate: false,
            repo,
            htmlUrl: `${cleanWebBase}/${repo}/releases`,
            publishedAt: "",
            releaseNotes: "",
            installerUrl: "",
            installerName: "",
            installerSize: 0,
            portableUrl: "",
            portableName: "",
            fallbackDownloadUrl,
            fallbackNotice,
            message: "当前直连 GitHub 超时（国内无代理常见情况），不影响本地画布正常使用。如需更新可前往群文件或备用网盘查看。",
        };
    }
}

module.exports = {
    isNewerVersion,
    checkGithubReleaseUpdate,
};
