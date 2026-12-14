import type { ChannelConfigManifest, ModelChannel } from "@/lib/channel-config-manifest";

export type DesktopRuntimeInfo = {
    isDesktop: boolean;
    appName: string;
    appVersion: string;
    proxyBaseUrl: string;
    dataDir: string;
    configDir: string;
    projectsDir: string;
    configFilePath: string;
    initialChannelsConfig?: ChannelConfigManifest;
};

export type DesktopChannelTestResult = {
    ok: boolean;
    status: number;
    latencyMs: number;
    message: string;
    models: string[];
};

export type DesktopUpdateCheckResult = {
    status: "up-to-date" | "has-update" | "unreachable" | "unconfigured";
    currentVersion: string;
    latestVersion: string;
    hasUpdate: boolean;
    htmlUrl: string;
    releaseNotes: string;
    fallbackDownloadUrl: string;
    fallbackNotice: string;
    message: string;
};

export type DesktopApi = {
    isDesktop: boolean;
    getRuntimeInfo: () => DesktopRuntimeInfo;
    readChannelsConfig: () => Promise<ChannelConfigManifest>;
    writeChannelsConfig: (manifest: ChannelConfigManifest) => Promise<{ ok: boolean; configFilePath: string }>;
    importConfigDialog: () => Promise<{ canceled: true } | { canceled: false; filePath: string; fileName: string; content: string }>;
    exportConfigDialog: (jsonContent: string, defaultFileName?: string) => Promise<{ canceled: true } | { canceled: false; filePath: string }>;
    testChannelConnection: (channel: Partial<ModelChannel>) => Promise<DesktopChannelTestResult>;
    saveProjectBackupJson: (project: unknown) => Promise<{ ok: boolean; filePath?: string }>;
    deleteProjectBackupJson: (projectId: string) => Promise<{ ok: boolean }>;
    checkAppUpdate: (overrideSettings?: ChannelConfigManifest["updateSettings"]) => Promise<DesktopUpdateCheckResult>;
    openDataDir: () => Promise<{ ok: boolean; error?: string }>;
    openConfigDir: () => Promise<{ ok: boolean }>;
    chooseDataDir: () => Promise<{ canceled: true } | { canceled: false; dataDir: string; restartRequired: boolean }>;
    openExternalUrl: (url: string) => Promise<{ ok: boolean }>;
};

declare global {
    interface Window {
        desktopApi?: DesktopApi;
    }
}
export {};
