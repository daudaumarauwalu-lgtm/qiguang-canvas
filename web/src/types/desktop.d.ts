import type { ChannelConfigManifest, ModelChannel } from "@/lib/channel-config-manifest";

export type DesktopRuntimeInfo = {
    isDesktop: boolean;
    appName: string;
    appVersion: string;
    proxyBaseUrl: string;
    dataDir: string;
    configDir: string;
    projectsDir: string;
    mediaDir?: string;
    stateDir?: string;
    assistantDir?: string;
    agentExportsDir?: string;
    configFilePath: string;
    agentMcpFilePath?: string;
    mediaUrlPrefix?: string;
    initialPreferences?: Record<string, string>;
    isAutomationRun?: boolean;
    initialChannelsConfig?: ChannelConfigManifest;
    defaultUpdateConfig?: ChannelConfigManifest["updateSettings"];
    agentMcpStatus?: DesktopAgentMcpStatus | null;
};

export type DesktopMediaWriteResult = {
    ok: boolean;
    storageKey: string;
    fileName: string;
    filePath: string;
    mimeType: string;
    bytes: number;
};

export type DesktopMediaReadResult =
    | { exists: false }
    | {
          exists: true;
          storageKey: string;
          fileName: string;
          filePath: string;
          mimeType: string;
          bytes: number;
          data: Uint8Array;
      };

export type DesktopMediaStatResult =
    | { exists: false }
    | {
          exists: true;
          storageKey: string;
          fileName: string;
          filePath: string;
          mimeType: string;
          bytes: number;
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
    repo?: string;
    htmlUrl: string;
    publishedAt?: string;
    releaseNotes: string;
    installerUrl?: string;
    installerName?: string;
    installerSize?: number;
    portableUrl?: string;
    portableName?: string;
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
    listProjectBackupJsons: () => Promise<unknown[]>;
    deleteProjectBackupJson: (projectId: string) => Promise<{ ok: boolean }>;
    writeMediaFile?: (payload: { storageKey: string; bytes: Uint8Array; mimeType: string }) => Promise<DesktopMediaWriteResult>;
    beginMediaWrite?: (payload: { storageKey: string; mimeType: string }) => Promise<{ ok: boolean; uploadId: string }>;
    appendMediaWriteChunk?: (payload: { uploadId: string; chunk: Uint8Array }) => Promise<{ ok: boolean; writtenBytes: number }>;
    commitMediaWrite?: (payload: { uploadId: string }) => Promise<DesktopMediaWriteResult>;
    abortMediaWrite?: (payload: { uploadId: string }) => Promise<{ ok: boolean }>;
    readMediaFile?: (storageKey: string) => Promise<DesktopMediaReadResult>;
    hasMediaFile?: (storageKey: string) => Promise<DesktopMediaStatResult>;
    findMediaByHash?: (payload: { sha256: string; prefix?: string; bytes?: number }) => Promise<
        { found: false } | { found: true; storageKey: string; mimeType: string; bytes: number }
    >;
    listMediaKeys?: () => Promise<string[]>;
    deleteMediaFiles?: (storageKeys: string[]) => Promise<{ ok: boolean; deletedKeys: string[] }>;
    prepareOutboundVideo?: (payload: {
        requestId?: string;
        storageKey?: string;
        bytes?: Uint8Array;
        fileName?: string;
        mimeType?: string;
    }) => Promise<{
        ok: boolean;
        slimmed?: boolean;
        canceled?: boolean;
        reason?: string;
        cacheFileName?: string;
        cacheUrl?: string;
        fileName?: string;
        mimeType?: string;
        bytes?: number;
    }>;
    cancelOutboundVideo?: (requestId: string) => Promise<{ ok: boolean }>;
    readOutboundCacheFile?: (cacheFileName: string) => Promise<
        { exists: false } | { exists: true; bytes: number; mimeType: string; data: Uint8Array }
    >;
    writeClipboardText?: (text: string) => Promise<{ ok: boolean }>;
    writeClipboardImage?: (payload: { bytes: Uint8Array; mimeType?: string; storageKey?: string }) => Promise<{ ok: boolean }>;
    matchClipboardImageOrigin?: () => Promise<
        { matched: false } | { matched: true; storageKey: string; mimeType: string; bytes: number }
    >;
    readClipboardFiles?: () => Promise<Array<{ fileName: string; mimeType: string; bytes: Uint8Array }>>;
    readStateJson?: <T = unknown>(name: string) => Promise<T | null>;
    writeStateJson?: (name: string, data: unknown) => Promise<{ ok: boolean; filePath?: string }>;
    readAssistantState?: <T = unknown>(key: string) => Promise<T | null>;
    writeAssistantState?: (key: string, value: unknown) => Promise<{ ok: boolean; filePath?: string }>;
    listAssistantStates?: () => Promise<Array<{ key: string; value: unknown }>>;
    readUserPreferences?: () => Promise<Record<string, string>>;
    writeUserPreferences?: (items: Record<string, string>) => Promise<{ ok: boolean; filePath?: string }>;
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
    importLocalMediaFileForAgent?: (filePath: string) => Promise<{
        ok: boolean;
        kind: "image" | "video" | "audio";
        storageKey: string;
        fileName: string;
        mimeType: string;
        bytes: number;
    }>;
    exportAgentMediaFile: (payload: {
        storageKey?: string;
        bytesBase64: string;
        mimeType: string;
        suggestedName?: string;
        outputDir?: string;
    }) => Promise<{ ok: boolean; localFilePath: string; bytes: number; mimeType: string }>;
    notifyAgentBridgeReady: () => void;
    onBeforeWindowClose: (handler: () => Promise<void> | void) => () => void;
    onAgentToolRequest: (handler: (request: DesktopAgentToolRequest) => Promise<unknown> | unknown) => () => void;
};

declare global {
    interface Window {
        desktopApi?: DesktopApi;
        __qiguangClosingFlushed?: boolean;
    }
}
export {};
