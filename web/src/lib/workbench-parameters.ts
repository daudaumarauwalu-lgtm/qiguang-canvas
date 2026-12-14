import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { imageParameterPatch, normalizeImageParametersForSelection, normalizeVideoParametersForSelection, selectImageModelParameters, selectVideoModelParameters, videoParameterPatch, type PlatformModelParameters } from "@/lib/platform-model-parameters";

export type WorkbenchKind = "image" | "video";
const imageKeys = ["imageVariantId", "imageAspectRatio", "imageComplexity", "imageOutputFormat", "imageGifFrameCount", "imageGifFrameDurationMs", "optionImageGifQuality", "imageGifComplexity", "quality", "size", "count", "background"] as const;
const videoKeys = ["videoVariantId", "videoAspectRatio", "videoMode", "vquality", "size", "videoSeconds", "videoGenerateAudio", "videoWatermark"] as const;
type ParameterKey = typeof imageKeys[number] | typeof videoKeys[number];
export type WorkbenchDraft = { model: string } & Partial<Pick<AiConfig, ParameterKey>>;

/** Only parameter preferences, never connection credentials, prompts or media. */
export function workbenchDraft(kind: WorkbenchKind, input: Partial<AiConfig>): WorkbenchDraft {
    const draft: WorkbenchDraft = { model: typeof input.model === "string" ? input.model : "" };
    for (const key of kind === "image" ? imageKeys : videoKeys) if (typeof input[key] === "string") draft[key] = input[key];
    return draft;
}

export function emptyWorkbenchDraft(kind: WorkbenchKind, model: string, remote: boolean): WorkbenchDraft {
    const draft: WorkbenchDraft = { model };
    for (const key of kind === "image" ? imageKeys : videoKeys) draft[key] = remote ? "" : defaultConfig[key];
    return draft;
}

export function fillWorkbenchDefaults(kind: WorkbenchKind, model: PlatformModelParameters, draft: WorkbenchDraft): WorkbenchDraft {
    return { ...draft, ...(kind === "image" ? imageParameterPatch(model, draft) : videoParameterPatch(model, draft)) };
}

/** Initial migration distinguishes the legacy built-in defaults from a real choice. */
export function initialWorkbenchDraft(kind: WorkbenchKind, model: PlatformModelParameters & { id: string }, legacy: AiConfig): WorkbenchDraft {
    const keys = kind === "image" ? imageKeys : videoKeys;
    const untouched = keys.every(key => legacy[key] === defaultConfig[key]);
    const draft = untouched ? emptyWorkbenchDraft(kind, model.id, true) : workbenchDraft(kind, { ...legacy, model: model.id });
    if (untouched && kind === "video") return { ...draft, ...normalizeVideoParametersForSelection(model, {}) };
    return fillWorkbenchDefaults(kind, model, draft);
}

/** Called only for an explicit model/version/recovery action. Never silently changes version. */
export function selectWorkbenchParameters(kind: WorkbenchKind, model: PlatformModelParameters, draft: WorkbenchDraft): WorkbenchDraft | null {
    if (kind === "video") {
        const patch = normalizeVideoParametersForSelection(model, draft);
        return patch ? { ...draft, ...patch } : null;
    }
    const view = selectImageModelParameters(model, draft);
    const patch = normalizeImageParametersForSelection(model, { ...draft, imageVariantId: view.variantId });
    if (patch) return { ...draft, ...patch };
    // Models without versions still use the shared selector for their defaults.
    if (!view.variants.length) {
        if (view.isValid) return fillWorkbenchDefaults("image", model, draft);
        // Keep an explicitly chosen resolution; only reset incompatible dependent values.
        const sameSize = fillWorkbenchDefaults("image", model, { ...draft, imageAspectRatio: "", quality: "", count: "" });
        if (selectImageModelParameters(model, sameSize).isValid) return sameSize;
        const defaults = fillWorkbenchDefaults("image", model, emptyWorkbenchDraft("image", draft.model, true));
        return selectImageModelParameters(model, defaults).isValid ? defaults : null;
    }
    return null;
}

export function workbenchParameterProblem(kind: WorkbenchKind, model: PlatformModelParameters, draft: WorkbenchDraft): string {
    if (kind === "image") {
        const view = selectImageModelParameters(model, draft);
        if (view.imageOperation) return "融图和换脸请前往画布使用";
        if (view.isValid) return "";
        if (!view.hasPublicConfig) return "当前模型没有公开参数";
        if (view.variants.length && !view.variants.some(v => v.id === view.variantId && !v.disabled)) return "原先选择的版本已不可用，请重新选择版本";
        if (!view.resolutions.some(v => v.value === view.size && !v.disabled)) return "原先选择的分辨率不适用于当前版本，请重新选择或恢复可用参数";
        return view.invalidReason || "请选择可用参数";
    }
    const view = selectVideoModelParameters(model, draft);
    if (view.isValid) return "";
    if (view.modePolicy?.requiresVideoInput) return "视频编辑需要视频素材，请前往画布连接视频后使用";
    if (!view.hasPublicConfig) return "当前模型没有公开参数";
    if (view.variants.length && !view.variants.some(v => v.id === view.variantId && !v.disabled)) return "原先选择的版本已不可用，请重新选择版本";
    if (!view.resolution) return "原先选择的模式或分辨率不适用于当前版本，请重新选择或恢复可用参数";
    return view.invalidReason || "请选择可用参数";
}
