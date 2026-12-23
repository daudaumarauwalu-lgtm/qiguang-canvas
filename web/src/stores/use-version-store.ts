import { create } from "zustand";

import { APP_VERSION } from "@/constant/env";
import type { UpdateSettings } from "@/lib/channel-config-manifest";
import { useConfigStore } from "@/stores/use-config-store";
import type { DesktopUpdateCheckResult } from "@/types/desktop";

const AUTO_CHECK_KEY = "qiguang:update:autoCheck";
const DISMISSED_VERSION_KEY = "qiguang:update:dismissedVersion";

function readAutoCheckPref(): boolean {
    if (typeof window === "undefined") return true;
    try {
        const raw = window.localStorage.getItem(AUTO_CHECK_KEY);
        if (raw === null) return true;
        return raw !== "false";
    } catch {
        return true;
    }
}

function readDismissedVersionPref(): string {
    if (typeof window === "undefined") return "";
    try {
        return window.localStorage.getItem(DISMISSED_VERSION_KEY) || "";
    } catch {
        return "";
    }
}

export function getEffectiveGithubRepo(updateSettings?: UpdateSettings, updateResult?: DesktopUpdateCheckResult | null): string {
    const fromSettings = String(updateSettings?.githubRepo || "").trim();
    if (fromSettings) return fromSettings.replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    const fromResult = String(updateResult?.repo || "").trim();
    if (fromResult) return fromResult;
    if (typeof window !== "undefined" && window.desktopApi?.isDesktop) {
        try {
            const fromRuntime = String(window.desktopApi.getRuntimeInfo()?.defaultUpdateConfig?.githubRepo || "").trim();
            if (fromRuntime) return fromRuntime.replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
        } catch {
            // ignore
        }
    }
    return "";
}

function toVersionParts(version: string) {
    const match = String(version || "").trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
    return match ? match.slice(1).map(Number) : null;
}

export function isNewerVersion(latestVersion: string, currentVersion: string) {
    const latest = toVersionParts(latestVersion);
    const current = toVersionParts(currentVersion);
    if (!latest || !current) return false;
    return latest.some((value, index) => value > current[index] && latest.slice(0, index).every((part, prevIndex) => part === current[prevIndex]));
}

type VersionStore = {
    latestVersion: string;
    checking: boolean;
    updateResult: DesktopUpdateCheckResult | null;
    lastCheckedAt: number | null;
    autoCheckOnStartup: boolean;
    dismissedVersion: string;
    startupCheckTriggered: boolean;
    startupNoticeShownForVersion: string;
    checkLatestRelease: (overrideSettings?: UpdateSettings) => Promise<DesktopUpdateCheckResult | null>;
    setAutoCheckOnStartup: (enabled: boolean) => void;
    dismissVersion: (version: string) => void;
    clearDismissedVersion: () => void;
    markStartupCheckTriggered: () => void;
    markStartupNoticeShown: (version: string) => void;
};

let inFlightCheck: Promise<DesktopUpdateCheckResult | null> | null = null;

export const useVersionStore = create<VersionStore>((set, get) => ({
    latestVersion: APP_VERSION,
    checking: false,
    updateResult: null,
    lastCheckedAt: null,
    autoCheckOnStartup: readAutoCheckPref(),
    dismissedVersion: readDismissedVersionPref(),
    startupCheckTriggered: false,
    startupNoticeShownForVersion: "",
    checkLatestRelease: async (overrideSettings) => {
        if (inFlightCheck) return inFlightCheck;
        if (typeof window === "undefined" || !window.desktopApi?.isDesktop) {
            return null;
        }
        set({ checking: true });
        const settingsToUse = overrideSettings ?? useConfigStore.getState().updateSettings;
        const task = window.desktopApi
            .checkAppUpdate(settingsToUse)
            .then((res) => {
                set({
                    updateResult: res,
                    latestVersion: res.latestVersion || APP_VERSION,
                    lastCheckedAt: Date.now(),
                });
                return res;
            })
            .catch(() => {
                const fallbackRepo = getEffectiveGithubRepo(settingsToUse, get().updateResult);
                const fallbackResult: DesktopUpdateCheckResult = {
                    status: "unreachable",
                    reason: "network-error",
                    currentVersion: APP_VERSION,
                    latestVersion: get().latestVersion || APP_VERSION,
                    hasUpdate: false,
                    repo: fallbackRepo,
                    htmlUrl: fallbackRepo ? `https://github.com/${fallbackRepo}/releases` : "",
                    releaseNotes: "",
                    fallbackDownloadUrl: String(settingsToUse?.fallbackDownloadUrl || "").trim(),
                    fallbackNotice:
                        String(settingsToUse?.fallbackNotice || "").trim() ||
                        "国内直连 GitHub 超时时，不影响本地画布正常使用。如需更新可前往群文件或备用网盘查看。",
                    message: "当前直连 GitHub 超时（国内无代理常见情况），不影响本地画布正常使用。",
                };
                set({ updateResult: fallbackResult, lastCheckedAt: Date.now() });
                return fallbackResult;
            })
            .finally(() => {
                if (inFlightCheck === task) inFlightCheck = null;
                set({ checking: false });
            });
        inFlightCheck = task;
        return task;
    },
    setAutoCheckOnStartup: (enabled) => {
        try {
            window.localStorage.setItem(AUTO_CHECK_KEY, String(enabled));
        } catch {
            // ignore
        }
        set({ autoCheckOnStartup: enabled });
    },
    dismissVersion: (version) => {
        const clean = String(version || "").trim();
        try {
            window.localStorage.setItem(DISMISSED_VERSION_KEY, clean);
        } catch {
            // ignore
        }
        set({ dismissedVersion: clean });
    },
    clearDismissedVersion: () => {
        try {
            window.localStorage.removeItem(DISMISSED_VERSION_KEY);
        } catch {
            // ignore
        }
        set({ dismissedVersion: "" });
    },
    markStartupCheckTriggered: () => set({ startupCheckTriggered: true }),
    markStartupNoticeShown: (version) => set({ startupNoticeShownForVersion: String(version || "").trim() }),
}));
