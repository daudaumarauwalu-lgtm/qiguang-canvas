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

function isMacAsset(name) {
    return /\.(dmg|pkg)$/i.test(name) || /(?:^|[-_.])(mac|darwin|osx)(?:[-_.]|$)/i.test(name);
}

function isWinAsset(name) {
    return /\.(exe|msi)$/i.test(name) || /(?:^|[-_.])(win|win32|win64)(?:[-_.]|$)/i.test(name);
}

function matchesArch(name, targetArch) {
    const cleanArch = String(targetArch || "").toLowerCase();
    if (cleanArch === "arm64") {
        return /(?:^|[-_.])(arm64|aarch64|apple[-_]?silicon)(?:[-_.]|$)/i.test(name);
    }
    if (cleanArch === "x64" || cleanArch === "x86_64" || cleanArch === "amd64") {
        return /(?:^|[-_.])(x64|x86_64|amd64|intel)(?:[-_.]|$)/i.test(name);
    }
    return false;
}

function isUniversalAsset(name) {
    return /(?:^|[-_.])universal(?:[-_.]|$)/i.test(name);
}

function selectReleaseAssets(rawAssets, { platform = process.platform, arch = process.arch } = {}) {
    const entries = (Array.isArray(rawAssets) ? rawAssets : [])
        .map((item) => ({
            name: String(item?.name || "").trim(),
            url: String(item?.url || item?.browser_download_url || "").trim(),
            size: typeof item?.size === "number" ? item.size : 0,
        }))
        .filter((item) => item.name && item.url);

    let installerAsset = null;
    let portableAsset = null;

    if (platform === "darwin") {
        const dmgAssets = entries.filter((item) => /\.dmg$/i.test(item.name) || /\.dmg$/i.test(item.url));
        installerAsset = dmgAssets.find((item) => matchesArch(item.name, arch))
            || dmgAssets.find((item) => isUniversalAsset(item.name))
            || dmgAssets[0]
            || null;

        const macZips = entries.filter((item) => isMacAsset(item.name) && (/\.zip$/i.test(item.name) || /\.zip$/i.test(item.url)));
        portableAsset = macZips.find((item) => matchesArch(item.name, arch))
            || macZips.find((item) => isUniversalAsset(item.name))
            || macZips[0]
            || null;
    } else {
        const exeAssets = entries.filter((item) => /\.exe$/i.test(item.name) || /\.exe$/i.test(item.url));
        installerAsset = exeAssets.find((item) => isWinAsset(item.name))
            || exeAssets[0]
            || null;

        const winZips = entries.filter((item) => !isMacAsset(item.name) && (/\.zip$/i.test(item.name) || /\.zip$/i.test(item.url)));
        portableAsset = winZips.find((item) => isWinAsset(item.name))
            || winZips[0]
            || null;
    }

    return {
        installerUrl: installerAsset ? installerAsset.url : "",
        installerName: installerAsset ? installerAsset.name : "",
        installerSize: installerAsset ? installerAsset.size : 0,
        portableUrl: portableAsset ? portableAsset.url : "",
        portableName: portableAsset ? portableAsset.name : "",
    };
}

function findReleaseAssets(release, options) {
    return selectReleaseAssets(release?.assets, options);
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

function parseExpandedAssetsHtml(html, webBaseUrl, options) {
    const candidates = [];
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
        candidates.push({
            name: displayName || fallbackName,
            url: fullUrl,
            size: 0,
        });
    }
    return selectReleaseAssets(candidates, options);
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
    platform,
    arch,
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
                    assetInfo = parseExpandedAssetsHtml(html, cleanWebBase, { platform, arch });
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
    platform = process.platform,
    arch = process.arch,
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
                platform,
                arch,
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
        const assetInfo = findReleaseAssets(release, { platform, arch });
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
