import { useCallback, useEffect, useMemo, useState } from "react";
import { App } from "antd";
import { APP_VERSION } from "@/constant/env";
import { parseChangelog, type ReleaseInfo } from "@/lib/release";
import { useConfigStore } from "@/stores/use-config-store";
import type { DesktopUpdateCheckResult } from "@/types/desktop";

function readLocalReleases(): ReleaseInfo[] {
    return __APP_RELEASES__ || [];
}

function toVersionParts(version: string) {
    const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
    return match ? match.slice(1).map(Number) : null;
}

function isNewerVersion(latestVersion: string, currentVersion: string) {
    const latest = toVersionParts(latestVersion);
    const current = toVersionParts(currentVersion);
    if (!latest || !current) return false;
    return latest.some((value, index) => value > current[index] && latest.slice(0, index).every((part, prevIndex) => part === current[prevIndex]));
}

export function useVersionCheck() {
    const currentVersion = APP_VERSION;
    const { message } = App.useApp();
    const updateSettings = useConfigStore((state) => state.updateSettings);
    const localReleases = useMemo(readLocalReleases, []);
    const [latestVersion, setLatestVersion] = useState(currentVersion);
    const [releases] = useState<ReleaseInfo[]>(localReleases);
    const [checking, setChecking] = useState(false);
    const [open, setOpen] = useState(false);
    const [updateResult, setUpdateResult] = useState<DesktopUpdateCheckResult | null>(null);
    const hasNewVersion = Boolean(updateResult?.hasUpdate) || isNewerVersion(latestVersion, currentVersion);

    const checkLatestRelease = useCallback(
        async (showMessage = false) => {
            setChecking(true);
            try {
                if (typeof window !== "undefined" && window.desktopApi?.isDesktop) {
                    const res = await window.desktopApi.checkAppUpdate(updateSettings);
                    setUpdateResult(res);
                    if (res.latestVersion) {
                        setLatestVersion(res.latestVersion);
                    }
                    if (showMessage) {
                        if (res.status === "has-update") {
                            message.info(`发现新版本 ${res.latestVersion}，可点击弹窗内链接下载`);
                        } else if (res.status === "up-to-date") {
                            message.success(`当前已是最新版本（${currentVersion}）`);
                        } else {
                            message.warning(res.message);
                        }
                    }
                    return res.status === "has-update" || res.status === "up-to-date";
                }
                if (showMessage) {
                    message.info("当前为浏览器开发模式，请在桌面端安装包中使用自动检查更新");
                }
                return false;
            } catch {
                if (showMessage) {
                    message.warning("当前直连 GitHub 超时（国内网络常见情况），请使用群文件或备用网盘下载。");
                }
                return false;
            } finally {
                setChecking(false);
            }
        },
        [currentVersion, message, updateSettings],
    );

    useEffect(() => {
        if (typeof window === "undefined" || !window.desktopApi?.isDesktop) return;
        const timer = window.setTimeout(() => {
            void checkLatestRelease(false);
        }, 3000);
        return () => window.clearTimeout(timer);
    }, [checkLatestRelease]);

    const openReleaseModal = useCallback(() => {
        setOpen(true);
        void checkLatestRelease(false);
    }, [checkLatestRelease]);

    return {
        open,
        setOpen,
        openReleaseModal,
        latestVersion,
        releases: releases.length ? releases : localReleases,
        checking,
        hasNewVersion,
        updateResult,
        checkLatestRelease,
    };
}
