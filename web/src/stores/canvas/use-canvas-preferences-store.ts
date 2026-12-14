import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { browserPreferenceStorage } from "@/lib/browser-preference-storage";
import { CANVAS_NODE_SPACING_DEFAULT, normalizeCanvasNodeSpacing } from "@/lib/canvas/canvas-node-spacing";

type CanvasTool = "select" | "pan";
export const CANVAS_READING_FONT_MIN = 12;
export const CANVAS_READING_FONT_MAX = 24;
export const CANVAS_PROMPT_FONT_DEFAULT = 16;
export const CANVAS_BODY_FONT_DEFAULT = 18;

function validReadingFont(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= CANVAS_READING_FONT_MIN && value <= CANVAS_READING_FONT_MAX;
}

// Old scale affected the whole UI. Only preserve its content reading size;
// the old standard choice adopts the new, larger defaults. Never rewrite nodes.
function restoreReadingFont(value: unknown, legacyScale: unknown, fallback: number): number {
    if (validReadingFont(value)) return value;
    if (value === undefined && typeof legacyScale === "number" && [0.9, 1.15, 1.3].includes(legacyScale)) {
        return Math.max(CANVAS_READING_FONT_MIN, Math.min(CANVAS_READING_FONT_MAX, Math.round(14 * legacyScale)));
    }
    return fallback;
}

// 助手面板透明度按整数百分比保存：0 为完全不透明，100 为完全透明。
export const ASSISTANT_PANEL_TRANSPARENCY_MIN = 0;
export const ASSISTANT_PANEL_TRANSPARENCY_MAX = 100;
export const ASSISTANT_PANEL_TRANSPARENCY_STEP = 1;
export const ASSISTANT_PANEL_TRANSPARENCY_DEFAULT = 0;

type CanvasPreferences = {
    showMediaResolution: boolean;
    setShowMediaResolution: (show: boolean) => void;
    canvasTool: CanvasTool;
    setCanvasTool: (canvasTool: CanvasTool) => void;
    promptFontSize: number;
    bodyFontSize: number;
    setReadingFontSize: (target: "prompt" | "body" | "all", size: number) => void;
    resetReadingFontSizes: () => void;
    soundEffectsEnabled: boolean;
    setSoundEffectsEnabled: (enabled: boolean) => void;
    videoDefaultMuted: boolean;
    setVideoDefaultMuted: (muted: boolean) => void;
    mediaVolume: number;
    setMediaVolume: (volume: number) => void;
    smartPromptReferences: boolean;
    hideConnections: boolean;
    setHideConnections: (hidden: boolean) => void;
    nodeSnapEnabled: boolean;
    setNodeSnapEnabled: (enabled: boolean) => void;
    nodeArrangementGap: number;
    nodeSpacingSyncStatus: "local" | "loading" | "saving" | "saved" | "error";
    setNodeArrangementGap: (gap: number) => void;
    autoNumberMediaNodes: boolean;
    setAutoNumberMediaNodes: (enabled: boolean) => void;
    promptSnippetDisplay: "chip" | "full";
    setPromptSnippetDisplay: (mode: "chip" | "full") => void;
    setSmartPromptReferences: (enabled: boolean) => void;
    miniMapOpen: boolean;
    setMiniMapOpen: (open: boolean) => void;
    assistantPanelTransparency: number;
    setAssistantPanelTransparency: (transparency: number) => void;
};

// An interaction preference belongs to this browser, not to a saved canvas document.
export const useCanvasPreferencesStore = create<CanvasPreferences>()(
    persist(
        (set) => ({
            showMediaResolution: true,
            setShowMediaResolution: (showMediaResolution) => set({ showMediaResolution }),
            canvasTool: "select",
            setCanvasTool: (canvasTool) => set({ canvasTool }),
            promptFontSize: CANVAS_PROMPT_FONT_DEFAULT,
            bodyFontSize: CANVAS_BODY_FONT_DEFAULT,
            setReadingFontSize: (target, size) => {
                if (!validReadingFont(size)) return;
                set(target === "all" ? { promptFontSize: size, bodyFontSize: size } : target === "prompt" ? { promptFontSize: size } : { bodyFontSize: size });
            },
            resetReadingFontSizes: () => set({ promptFontSize: CANVAS_PROMPT_FONT_DEFAULT, bodyFontSize: CANVAS_BODY_FONT_DEFAULT }),
            soundEffectsEnabled: true,
            setSoundEffectsEnabled: (soundEffectsEnabled) => set({ soundEffectsEnabled }),
            videoDefaultMuted: true,
            setVideoDefaultMuted: (videoDefaultMuted) => set({ videoDefaultMuted }),
            mediaVolume: 1,
            setMediaVolume: (volume) => {
                if (Number.isFinite(volume)) set({ mediaVolume: Math.max(0, Math.min(1, volume)) });
            },
            smartPromptReferences: true,
            hideConnections: false,
            setHideConnections: (hideConnections) => set({ hideConnections }),
            nodeSnapEnabled: true,
            setNodeSnapEnabled: (nodeSnapEnabled) => set({ nodeSnapEnabled }),
            nodeArrangementGap: CANVAS_NODE_SPACING_DEFAULT,
            nodeSpacingSyncStatus: "local",
            setNodeArrangementGap: (nodeArrangementGap) => set({ nodeArrangementGap: normalizeCanvasNodeSpacing(nodeArrangementGap) }),
            autoNumberMediaNodes: false,
            setAutoNumberMediaNodes: (autoNumberMediaNodes) => set({ autoNumberMediaNodes }),
            promptSnippetDisplay: "chip",
            setPromptSnippetDisplay: (promptSnippetDisplay) => set({ promptSnippetDisplay }),
            setSmartPromptReferences: (smartPromptReferences) => set({ smartPromptReferences }),
            miniMapOpen: false,
            setMiniMapOpen: (miniMapOpen) => set({ miniMapOpen }),
            assistantPanelTransparency: ASSISTANT_PANEL_TRANSPARENCY_DEFAULT,
            setAssistantPanelTransparency: (transparency) => {
                if (!Number.isFinite(transparency)) return;
                set({ assistantPanelTransparency: Math.min(ASSISTANT_PANEL_TRANSPARENCY_MAX, Math.max(ASSISTANT_PANEL_TRANSPARENCY_MIN, Math.round(transparency))) });
            },
        }),
        {
            name: "infinite-canvas:interaction-preferences",
            storage: createJSONStorage(() => browserPreferenceStorage),
            partialize: ({ canvasTool, promptFontSize, bodyFontSize, soundEffectsEnabled, videoDefaultMuted, mediaVolume, showMediaResolution, smartPromptReferences, hideConnections, nodeSnapEnabled, nodeArrangementGap, autoNumberMediaNodes, promptSnippetDisplay, miniMapOpen, assistantPanelTransparency }) => ({
                canvasTool,
                promptFontSize,
                bodyFontSize,
                soundEffectsEnabled,
                videoDefaultMuted,
                mediaVolume,
                showMediaResolution,
                smartPromptReferences,
                hideConnections,
                nodeSnapEnabled,
                nodeArrangementGap,
                autoNumberMediaNodes,
                promptSnippetDisplay,
                miniMapOpen,
                assistantPanelTransparency,
            }),
            merge: (persistedState, currentState) => {
                const persistedPreferences = (persistedState && typeof persistedState === "object" ? persistedState : {}) as Partial<CanvasPreferences> & { canvasUiFontScale?: unknown };
                return {
                    ...currentState,
                    showMediaResolution: typeof persistedPreferences.showMediaResolution === "boolean" ? persistedPreferences.showMediaResolution : true,
                    canvasTool: persistedPreferences.canvasTool === "pan" || persistedPreferences.canvasTool === "select" ? persistedPreferences.canvasTool : currentState.canvasTool,
                    promptFontSize: restoreReadingFont(persistedPreferences.promptFontSize, persistedPreferences.canvasUiFontScale, CANVAS_PROMPT_FONT_DEFAULT),
                    bodyFontSize: restoreReadingFont(persistedPreferences.bodyFontSize, persistedPreferences.canvasUiFontScale, CANVAS_BODY_FONT_DEFAULT),
                    soundEffectsEnabled: typeof persistedPreferences.soundEffectsEnabled === "boolean" ? persistedPreferences.soundEffectsEnabled : true,
                    videoDefaultMuted: typeof persistedPreferences.videoDefaultMuted === "boolean" ? persistedPreferences.videoDefaultMuted : true,
                    mediaVolume:
                        typeof persistedPreferences.mediaVolume === "number" && Number.isFinite(persistedPreferences.mediaVolume) && persistedPreferences.mediaVolume >= 0 && persistedPreferences.mediaVolume <= 1 ? persistedPreferences.mediaVolume : 1,
                    smartPromptReferences: typeof persistedPreferences.smartPromptReferences === "boolean" ? persistedPreferences.smartPromptReferences : true,
                    hideConnections: persistedPreferences.hideConnections === true,
                    nodeSnapEnabled: typeof persistedPreferences.nodeSnapEnabled === "boolean" ? persistedPreferences.nodeSnapEnabled : true,
                    nodeArrangementGap: normalizeCanvasNodeSpacing(persistedPreferences.nodeArrangementGap),
                    autoNumberMediaNodes: typeof persistedPreferences.autoNumberMediaNodes === "boolean" ? persistedPreferences.autoNumberMediaNodes : false,
                    promptSnippetDisplay: persistedPreferences.promptSnippetDisplay === "full" ? "full" : "chip",
                    miniMapOpen: typeof persistedPreferences.miniMapOpen === "boolean" ? persistedPreferences.miniMapOpen : false,
                    assistantPanelTransparency:
                        typeof persistedPreferences.assistantPanelTransparency === "number" &&
                        Number.isFinite(persistedPreferences.assistantPanelTransparency) &&
                        persistedPreferences.assistantPanelTransparency >= ASSISTANT_PANEL_TRANSPARENCY_MIN &&
                        persistedPreferences.assistantPanelTransparency <= ASSISTANT_PANEL_TRANSPARENCY_MAX
                            ? persistedPreferences.assistantPanelTransparency
                            : ASSISTANT_PANEL_TRANSPARENCY_DEFAULT,
                };
            },
        },
    ),
);
