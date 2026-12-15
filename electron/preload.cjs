const { contextBridge, ipcRenderer } = require("electron");

let cachedRuntime = null;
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
    deleteProjectBackupJson: (projectId) => ipcRenderer.invoke("qiguang:delete-project-json", projectId),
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
    exportAgentMediaFile: (payload) => ipcRenderer.invoke("qiguang:agent-export-media-file", payload),
    notifyAgentBridgeReady: () => ipcRenderer.send("qiguang:agent-bridge-ready"),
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
