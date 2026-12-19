const { contextBridge, ipcRenderer } = require("electron");

let cachedRuntime = null;
let closeListenerCount = 0;
function readRuntimeSync() {
    if (!cachedRuntime) {
        cachedRuntime = ipcRenderer.sendSync("qiguang:get-runtime-sync");
    }
    return cachedRuntime;
}

contextBridge.exposeInMainWorld("desktopApi", {
    isDesktop: true,
    getRuntimeInfo: () => readRuntimeSync(),
    readChannelsConfig: () => ipcRenderer.invoke("qiguang:read-channels-config"),
    writeChannelsConfig: (manifest) => ipcRenderer.invoke("qiguang:write-channels-config", manifest),
    importConfigDialog: () => ipcRenderer.invoke("qiguang:import-config-dialog"),
    exportConfigDialog: (jsonContent, defaultFileName) => ipcRenderer.invoke("qiguang:export-config-dialog", { jsonContent, defaultFileName }),
    testChannelConnection: (channel) => ipcRenderer.invoke("qiguang:test-channel", channel),
    saveProjectBackupJson: (project) => ipcRenderer.invoke("qiguang:save-project-json", project),
    listProjectBackupJsons: () => ipcRenderer.invoke("qiguang:list-backup-projects"),
    deleteProjectBackupJson: (projectId) => ipcRenderer.invoke("qiguang:delete-project-json", projectId),
    writeMediaFile: (payload) => ipcRenderer.invoke("qiguang:media-write", payload),
    beginMediaWrite: (payload) => ipcRenderer.invoke("qiguang:media-write-begin", payload),
    appendMediaWriteChunk: (payload) => ipcRenderer.invoke("qiguang:media-write-chunk", payload),
    commitMediaWrite: (payload) => ipcRenderer.invoke("qiguang:media-write-commit", payload),
    abortMediaWrite: (payload) => ipcRenderer.invoke("qiguang:media-write-abort", payload),
    readMediaFile: (storageKey) => ipcRenderer.invoke("qiguang:media-read", storageKey),
    hasMediaFile: (storageKey) => ipcRenderer.invoke("qiguang:media-has", storageKey),
    findMediaByHash: (payload) => ipcRenderer.invoke("qiguang:media-find-by-hash", payload),
    listMediaKeys: () => ipcRenderer.invoke("qiguang:media-list-keys"),
    deleteMediaFiles: (storageKeys) => ipcRenderer.invoke("qiguang:media-delete", storageKeys),
    prepareOutboundVideo: (payload) => ipcRenderer.invoke("qiguang:prepare-outbound-video", payload),
    cancelOutboundVideo: (requestId) => ipcRenderer.invoke("qiguang:cancel-outbound-video", requestId),
    readOutboundCacheFile: (cacheFileName) => ipcRenderer.invoke("qiguang:read-outbound-cache-file", cacheFileName),
    writeClipboardText: (text) => ipcRenderer.invoke("qiguang:clipboard-write-text", text),
    writeClipboardImage: (payload) => ipcRenderer.invoke("qiguang:clipboard-write-image", payload),
    matchClipboardImageOrigin: () => ipcRenderer.invoke("qiguang:clipboard-match-image-origin"),
    readClipboardFiles: () => ipcRenderer.invoke("qiguang:clipboard-read-files"),
    readStateJson: (name) => ipcRenderer.invoke("qiguang:state-read", name),
    writeStateJson: (name, data) => ipcRenderer.invoke("qiguang:state-write", { name, data }),
    readAssistantState: (key) => ipcRenderer.invoke("qiguang:assistant-read", key),
    writeAssistantState: (key, value) => ipcRenderer.invoke("qiguang:assistant-write", { key, value }),
    listAssistantStates: () => ipcRenderer.invoke("qiguang:assistant-list"),
    readUserPreferences: () => ipcRenderer.invoke("qiguang:preferences-read"),
    writeUserPreferences: (items) => ipcRenderer.invoke("qiguang:preferences-write", items),
    checkAppUpdate: (overrideSettings) => ipcRenderer.invoke("qiguang:check-update", overrideSettings),
    openDataDir: () => ipcRenderer.invoke("qiguang:open-data-dir"),
    openConfigDir: () => ipcRenderer.invoke("qiguang:open-config-dir"),
    chooseDataDir: () => ipcRenderer.invoke("qiguang:choose-data-dir"),
    openExternalUrl: (url) => ipcRenderer.invoke("qiguang:open-external-url", url),
    getAgentMcpStatus: () => ipcRenderer.invoke("qiguang:get-agent-mcp-status"),
    updateAgentMcpSettings: (patch) => ipcRenderer.invoke("qiguang:update-agent-mcp-settings", patch),
    installAgentSkill: (targetRootDirs) => ipcRenderer.invoke("qiguang:install-agent-skill", targetRootDirs),
    openAgentSkillDir: () => ipcRenderer.invoke("qiguang:open-agent-skill-dir"),
    readLocalFileForAgent: (filePath) => ipcRenderer.invoke("qiguang:agent-read-local-file", filePath),
    importLocalMediaFileForAgent: (filePath) => ipcRenderer.invoke("qiguang:agent-import-local-media", { filePath }),
    exportAgentMediaFile: (payload) => ipcRenderer.invoke("qiguang:agent-export-media-file", payload),
    notifyAgentBridgeReady: () => ipcRenderer.send("qiguang:agent-bridge-ready"),
    onBeforeWindowClose: (handler) => {
        const listener = (_event, request) => {
            Promise.resolve()
                .then(() => handler())
                .then(
                    () => ipcRenderer.send("qiguang:window-close-ready", { requestId: request?.requestId, ok: true }),
                    (error) => ipcRenderer.send("qiguang:window-close-ready", {
                        requestId: request?.requestId,
                        ok: false,
                        error: error instanceof Error ? error.message : String(error),
                    }),
                );
        };
        closeListenerCount += 1;
        ipcRenderer.on("qiguang:prepare-window-close", listener);
        if (closeListenerCount === 1) {
            ipcRenderer.send("qiguang:close-handler-ready", true);
        }
        return () => {
            ipcRenderer.removeListener("qiguang:prepare-window-close", listener);
            closeListenerCount = Math.max(0, closeListenerCount - 1);
            if (closeListenerCount === 0) {
                ipcRenderer.send("qiguang:close-handler-ready", false);
            }
        };
    },
    onAgentToolRequest: (handler) => {
        const listener = (_event, request) => {
            Promise.resolve()
                .then(() => handler(request))
                .then(
                    (result) => ipcRenderer.send("qiguang:agent-tool-response", { requestId: request.requestId, result }),
                    (error) => ipcRenderer.send("qiguang:agent-tool-response", {
                        requestId: request.requestId,
                        error: error instanceof Error ? error.message : String(error),
                    }),
                );
        };
        ipcRenderer.on("qiguang:agent-tool-request", listener);
        return () => ipcRenderer.removeListener("qiguang:agent-tool-request", listener);
    },
});
