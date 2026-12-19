import { useCallback, useMemo } from "react";
import { App } from "antd";

import { APP_VERSION } from "@/constant/env";
import type { ReleaseInfo } from "@/lib/release";
import { useConfigStore } from "@/stores/use-config-store";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import { isNewerVersion, useVersionStore } from "@/stores/use-version-store";

function readLocalReleases(): ReleaseInfo[] {
    return __APP_RELEASES__ || [];
}

export function useVersionCheck() {
    const currentVersion = APP_VERSION;
    const { message } = App.useApp();
    const updateSettings = useConfigStore((state) => state.updateSettings);
    const localReleases = useMemo(readLocalReleases, []);

    const latestVersion = useVersionStore((state) => state.latestVersion);
    const checking = useVersionStore((state) => state.checking);
    const updateResult = useVersionStore((state) => state.updateResult);
    const lastCheckedAt = useVersionStore((state) => state.lastCheckedAt);
    const autoCheckOnStartup = useVersionStore((state) => state.autoCheckOnStartup);
    const dismissedVersion = useVersionStore((state) => state.dismissedVersion);
    const runCheck = useVersionStore((state) => state.checkLatestRelease);
    const setAutoCheckOnStartup = useVersionStore((state) => state.setAutoCheckOnStartup);
    const dismissVersion = useVersionStore((state) => state.dismissVersion);
    const clearDismissedVersion = useVersionStore((state) => state.clearDismissedVersion);

    const hasNewVersion = Boolean(updateResult?.hasUpdate) || isNewerVersion(latestVersion, currentVersion);

    const checkLatestRelease = useCallback(
        async (showMessage = false) => {
            if (typeof window === "undefined" || !window.desktopApi?.isDesktop) {
                if (showMessage) {
                    message.info("当前为浏览器开发模式，请在桌面端软件中使用检查更新功能");
                }
                return false;
            }
            const res = await runCheck(updateSettings);
            if (!res) return false;
            if (showMessage) {
                if (res.status === "has-update") {
                    message.info(`发现新版本 ${res.latestVersion}，可按需下载更新（不更新也可继续使用）`);
                } else if (res.status === "up-to-date") {
                    message.success(`当前已是最新版本（${currentVersion}）`);
                } else {
                    message.warning(res.message);
                }
            }
            return res.status === "has-update" || res.status === "up-to-date";
        },
        [currentVersion, message, runCheck, updateSettings],
    );

    const openReleaseModal = useCallback(() => {
        useSettingsDialogStore.getState().open({ category: "update" });
    }, []);

    return {
        openReleaseModal,
        currentVersion,
        latestVersion,
        releases: localReleases,
        checking,
        hasNewVersion,
        updateResult,
        lastCheckedAt,
        autoCheckOnStartup,
        dismissedVersion,
        checkLatestRelease,
        setAutoCheckOnStartup,
        dismissVersion,
        clearDismissedVersion,
    };
}
