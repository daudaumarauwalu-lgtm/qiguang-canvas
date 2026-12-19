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

async function checkGithubReleaseUpdate({ currentVersion, updateConfig, channelsConfig, fetchImpl = fetch, apiBaseUrl = "https://api.github.com" }) {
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("UPDATE_TIMEOUT")), timeoutMs);

    try {
        const endpoint = `${apiBaseUrl.replace(/\/+$/, "")}/repos/${repo}/releases/latest`;
        const response = await fetchImpl(endpoint, {
            method: "GET",
            headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": "qiguang-huajing-desktop",
            },
            signal: controller.signal,
        });

        if (response.status === 404) {
            return {
                status: "up-to-date",
                currentVersion,
                latestVersion: currentVersion,
                hasUpdate: false,
                repo,
                htmlUrl: `https://github.com/${repo}/releases`,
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
            return {
                status: "unreachable",
                currentVersion,
                latestVersion: currentVersion,
                hasUpdate: false,
                repo,
                htmlUrl: `https://github.com/${repo}/releases`,
                publishedAt: "",
                releaseNotes: "",
                installerUrl: "",
                installerName: "",
                installerSize: 0,
                portableUrl: "",
                portableName: "",
                fallbackDownloadUrl,
                fallbackNotice,
                message: `暂时无法从 GitHub 获取版本信息（HTTP ${response.status}）。国内网络可前往群文件或备用网盘查看新版本。`,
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
            htmlUrl: String(release?.html_url || `https://github.com/${repo}/releases`),
            publishedAt: String(release?.published_at || ""),
            releaseNotes: String(release?.body || ""),
            ...assetInfo,
            fallbackDownloadUrl,
            fallbackNotice,
            message: hasUpdate
                ? `发现新版本 ${latestVersion}！如直接从 GitHub 下载较慢，可前往群文件或备用网盘下载。`
                : `当前已是最新版本（${currentVersion}）`,
        };
    } catch {
        return {
            status: "unreachable",
            currentVersion,
            latestVersion: currentVersion,
            hasUpdate: false,
            repo,
            htmlUrl: `https://github.com/${repo}/releases`,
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
    } finally {
        clearTimeout(timer);
    }
}

module.exports = {
    isNewerVersion,
    checkGithubReleaseUpdate,
};
