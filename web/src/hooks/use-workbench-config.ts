import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";
import { browserPreferenceStorage } from "@/lib/browser-preference-storage";
import { emptyWorkbenchDraft, fillWorkbenchDefaults, initialWorkbenchDraft, selectWorkbenchParameters, workbenchDraft, workbenchParameterProblem, type WorkbenchDraft, type WorkbenchKind } from "@/lib/workbench-parameters";
import { evaluateSelectedMaterialCompatibility, formatMaterialSelectionRejection } from "@/lib/canvas/canvas-model-material-compatibility";
import { matchRemoteModel, remoteModelPickerState } from "@/services/platform-model-directory";
import { useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { usePlatformModelDirectory } from "./use-platform-model-directory";

// Last working selection only. This store has no canvas/document consumers.
const useDrafts = create<{ drafts: Record<string, WorkbenchDraft>; put: (key: string, draft: WorkbenchDraft) => void }>((set) => ({
    drafts: {},
    put: (key, draft) => {
        browserPreferenceStorage.setItem(key, JSON.stringify(draft));
        set(state => ({ drafts: { ...state.drafts, [key]: draft } }));
    },
}));

export function useWorkbenchConfig(kind: WorkbenchKind) {
    const global = useEffectiveConfig();
    const account = useUserStore(state => state.user?.id || "anonymous");
    const remote = global.channelMode === "remote";
    const scope = `infinite-canvas:workbench:${remote ? account : "local"}:${global.channelMode}:${kind}`;
    const stored = useDrafts(state => state.drafts[scope]);
    const put = useDrafts(state => state.put);
    const saved = useMemo(() => {
        try {
            const raw = JSON.parse(browserPreferenceStorage.getItem(scope) || "null");
            return raw && typeof raw.model === "string" ? workbenchDraft(kind, raw) : undefined;
        } catch { return undefined; }
    }, [scope, kind]);
    const remembered = stored || saved;
    const directory = usePlatformModelDirectory(remote);
    const legacyModel = kind === "image" ? global.imageModel || global.model : global.videoModel || global.model;
    const model = remembered?.model || (remote ? remoteModelPickerState(directory, legacyModel, kind).selectedModel : legacyModel);
    const platformModel = remote ? matchRemoteModel(directory.models, model, kind) : undefined;
    const draft = useMemo(() => {
        if (remembered) return remembered;
        if (!remote) return workbenchDraft(kind, { ...global, model });
        if (directory.status === "ready" && platformModel) return initialWorkbenchDraft(kind, platformModel, global);
        return emptyWorkbenchDraft(kind, model, true);
    }, [remembered, remote, kind, global, model, directory.status, platformModel]);
    const resolved = useMemo(() => platformModel && directory.status === "ready" ? fillWorkbenchDefaults(kind, platformModel, draft) : draft, [kind, platformModel, directory.status, draft]);
    const config = useMemo(() => ({ ...global, ...resolved, model, [kind === "image" ? "imageModel" : "videoModel"]: model }), [global, resolved, model, kind]);
    useEffect(() => {
        if (stored || (!remembered && remote && (directory.status !== "ready" || !platformModel))) return;
        put(scope, resolved);
    }, [stored, remembered, remote, directory.status, platformModel, put, scope, resolved]);

    const parameterProblem = remote
        ? directory.status === "error" ? directory.error || "模型列表加载失败，请重试"
            : directory.status !== "ready" ? "模型列表加载中"
                : !platformModel || platformModel.locked ? "当前模型已不可用，请重新选择模型"
                    : workbenchParameterProblem(kind, platformModel, resolved)
        : "";
    const applyPatch = useCallback((patch: Partial<AiConfig>) => {
        let next = workbenchDraft(kind, { ...resolved, ...patch });
        if (remote && platformModel && directory.status === "ready" && ["size", "vquality", "videoMode", "imageVariantId", "videoVariantId"].some(key => key in patch)) {
            next = selectWorkbenchParameters(kind, platformModel, next) || next;
        }
        put(scope, next);
    }, [kind, resolved, remote, platformModel, directory.status, put, scope]);
    const updateConfig = useCallback(<K extends keyof AiConfig>(key: K, value: AiConfig[K]) => applyPatch({ [key]: value }), [applyPatch]);
    const selectModel = (id: string) => {
        const target = remote ? matchRemoteModel(directory.models, id, kind) : undefined;
        if (remote && (directory.status !== "ready" || !target || target.locked)) return;
        const base = emptyWorkbenchDraft(kind, id, remote);
        put(scope, target ? selectWorkbenchParameters(kind, target, base) || fillWorkbenchDefaults(kind, target, base) : base);
    };
    const canRecover = Boolean(parameterProblem && !parameterProblem.includes("前往画布") && platformModel && !platformModel.locked && directory.status === "ready" && selectWorkbenchParameters(kind, platformModel, resolved));
    const recover = () => {
        if (!platformModel || directory.status !== "ready") return;
        const next = selectWorkbenchParameters(kind, platformModel, resolved);
        if (next) put(scope, next);
    };
    const restore = (input: Partial<AiConfig>) => {
        const targetModel = input.model || model;
        const target = remote ? matchRemoteModel(directory.models, targetModel, kind) : undefined;
        const next = workbenchDraft(kind, { ...emptyWorkbenchDraft(kind, targetModel, remote), ...input, model: targetModel });
        put(scope, target && directory.status === "ready" ? fillWorkbenchDefaults(kind, target, next) : next);
    };
    const referenceProblem = (count: number) => {
        if (!remote) return "";
        if (parameterProblem) return parameterProblem;
        const counts = { image: count, video: 0, audio: 0 };
        const compatibility = evaluateSelectedMaterialCompatibility(platformModel, kind, counts, config);
        return compatibility.compatible ? "" : formatMaterialSelectionRejection(compatibility, counts);
    };
    const modeUnavailableReason = (mode: string) => platformModel?.videoModelPublicConfig?.cards?.some(card => card.modes?.includes(mode) && card.modePolicies?.[mode]?.requiresVideoInput)
        ? "此模式需要视频素材，请前往画布使用" : undefined;
    return { config, model, directory, parameterProblem, canRecover, applyPatch, updateConfig, selectModel, recover, restore, referenceProblem, modeUnavailableReason };
}
