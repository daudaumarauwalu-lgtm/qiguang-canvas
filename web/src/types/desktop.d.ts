import type { ChannelConfigManifest, ModelChannel } from "@/lib/channel-config-manifest";

export type DesktopRuntimeInfo = {
    isDesktop: boolean;
    appName: string;
    appVersion: string;
    proxyBaseUrl: string;
    dataDir: string;
    configDir: string;
    projectsDir: string;
    agentExportsDir?: string;
    configFilePath: string;
    agentMcpFilePath?: string;
    initialChannelsConfig?: ChannelConfigManifest;
    agentMcpStatus?: DesktopAgentMcpStatus | null;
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

export type AgentExecutionMode = "auto" | "confirm_generation" | "confirm_all_writes";

export type DesktopAgentMcpStatus = {
    enabled: boolean;
    running: boolean;
    port: number;
    configuredPort: number;
    mcpUrl: string;
    sseUrl: string;
    restUrl: string;
    helpUrl: string;
    stdioScriptPath: string;
    skillDirPath: string;
    requireToken: boolean;
    token: string;
    executionMode: AgentExecutionMode;
    error: string;
};

export type DesktopAgentToolRequest = {
    requestId: string;
    name: string;
    args: Record<string, unknown>;
    executionMode: AgentExecutionMode;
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
    getAgentMcpStatus: () => Promise<DesktopAgentMcpStatus | null>;
    updateAgentMcpSettings: (patch: {
        enabled?: boolean;
        port?: number;
        requireToken?: boolean;
        regenerateToken?: boolean;
        executionMode?: AgentExecutionMode;
    }) => Promise<DesktopAgentMcpStatus | null>;
    installAgentSkill: (targetRootDirs?: string[]) => Promise<{ ok: boolean; installedPaths: string[] }>;
    openAgentSkillDir: () => Promise<{ ok: boolean; error?: string }>;
    readLocalFileForAgent: (filePath: string) => Promise<{
        ok: boolean;
        filePath: string;
        fileName: string;
        mimeType: string;
        bytes: number;
        bufferBase64: string;
    }>;
    exportAgentMediaFile: (payload: {
        bytesBase64: string;
        mimeType: string;
        suggestedName?: string;
        outputDir?: string;
    }) => Promise<{ ok: boolean; localFilePath: string; bytes: number; mimeType: string }>;
    notifyAgentBridgeReady: () => void;
    onAgentToolRequest: (handler: (request: DesktopAgentToolRequest) => Promise<unknown> | unknown) => () => void;
};

declare global {
    interface Window {
        desktopApi?: DesktopApi;
    }
}
export {};
