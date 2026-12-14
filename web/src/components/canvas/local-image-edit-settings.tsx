import { useState } from "react";
import { App, Button, Input } from "antd";
import { ModelPicker } from "@/components/model-picker";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { useGenerationCreditQuote } from "@/hooks/use-generation-credit-quote";
import { matchRemoteModel } from "@/services/platform-model-directory";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasGenerationModelSwitchPatch, canvasGenerationPreferenceChannel, useCanvasGenerationPreferencesStore } from "@/stores/canvas/use-canvas-generation-preferences-store";
import { normalizeImageParametersForSelection } from "@/lib/platform-model-parameters";
import { buildCompatibleMaterialModelPatch, evaluateModelMaterialCompatibility, evaluateSelectedMaterialCompatibility, formatMaterialIncompatibilityTooltip } from "@/lib/canvas/canvas-model-material-compatibility";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { GenerationCreditQuoteButton } from "./generation-credit-quote-button";
import styles from "./canvas-node-annotation-dialog.module.css";

export type LocalImageEditPayload = import("@/lib/canvas/image-annotation").AnnotationExport & { prompt: string; config: AiConfig };
const materials = { image: 1, video: 0, audio: 0 };

/** The parent owns the only draft/history. These are the existing node controls, not a second parameter form. */
export function LocalImageEditSettings({ config, prompt, disabled, busy, submitAction = "generate", hasContent, exportReady = true, importReady = exportReady, onPromptChange, onPromptBlur, onConfigChange, onImport, onGenerate }: {
    config: AiConfig; prompt: string; disabled: boolean; busy: boolean; submitAction?: "import" | "generate"; hasContent: boolean; exportReady?: boolean; importReady?: boolean;
    onPromptChange: (prompt: string) => void; onPromptBlur: () => void;
    onConfigChange: (config: AiConfig) => void; onImport: () => void; onGenerate: () => void;
}) {
    const { message } = App.useApp();
    const [popup, setPopup] = useState<"model" | "parameters" | null>(null);
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const selected = matchRemoteModel(directory.models, config.model, "image");
    const unavailable = config.channelMode === "remote" && directory.status === "ready" && !selected;
    const compatibility = selected ? evaluateSelectedMaterialCompatibility(selected, "image", materials, config) : null;
    const reason = unavailable ? "原模型当前不可用，请选择其他模型" : compatibility && !compatibility.compatible ? formatMaterialIncompatibilityTooltip(compatibility) : undefined;
    const { quote, retry } = useGenerationCreditQuote({ config, mode: "image", referenceImageCount: 1, promptLength: Array.from(prompt).length, enabled: !reason });
    const selectModel = (model: string) => {
        const remote = config.channelMode === "remote" ? matchRemoteModel(directory.models, model, "image") || undefined : undefined;
        const patch = canvasGenerationModelSwitchPatch(useCanvasGenerationPreferencesStore.getState().preferences, canvasGenerationPreferenceChannel(config), "image", model, remote);
        if (!patch) return;
        const next = { ...config, ...patch, count: String(patch.count ?? config.count) } as AiConfig;
        const materialPatch = remote ? buildCompatibleMaterialModelPatch(remote, "image", materials, next) : {};
        if (!materialPatch) return;
        onConfigChange({ ...next, ...materialPatch, count: String(materialPatch.count ?? next.count) });
    };
    const selectVariant = (imageVariantId: string) => {
        const next = normalizeImageParametersForSelection(selected || undefined, { ...config, imageVariantId });
        if (!next) { void message.info("当前版本暂不可用，请选择其他版本"); return; }
        const updated = { ...config, ...next };
        const result = selected && evaluateSelectedMaterialCompatibility(selected, "image", materials, updated);
        if (result && !result.compatible) { void message.info(formatMaterialIncompatibilityTooltip(result)); return; }
        onConfigChange(updated);
    };
    return <aside className={styles.editSettings} aria-label="局部编辑生成设置">
        <strong>修改内容</strong><p>在图片上标记需要修改的位置</p>
        <label htmlFor="local-edit-prompt">提示词</label>
        <Input.TextArea id="local-edit-prompt" value={prompt} disabled={disabled} placeholder="描述标记区域需要修改什么，箭头、文字与编号可辅助说明" onChange={event => onPromptChange(event.target.value)} onBlur={onPromptBlur} />
        <div className={styles.generationControls}>
            <ModelPicker showIcon={false} className="!min-w-0 flex-1" open={popup === "model"} onOpenChange={open => setPopup(current => open ? "model" : current === "model" ? null : current)} config={config} value={config.model} preserveValue onChange={selectModel} onUserChange={selectModel} capability="image" disabled={disabled}
                optionDisabledReason={model => { const result = evaluateModelMaterialCompatibility(model, "image", materials); return result.compatible ? undefined : formatMaterialIncompatibilityTooltip(result); }} />
            <CanvasImageSettingsPopover label="参数" open={popup === "parameters"} onOpenChange={open => setPopup(current => open ? "parameters" : current === "parameters" ? null : current)} config={config} placement="bottomRight" disabled={disabled || unavailable} onConfigChange={(key, value) => onConfigChange({ ...config, [key]: value })} onImageVariantChange={selectVariant} />
        </div>
        {reason && <p role="alert">{reason}</p>}
        <div className={styles.generateAction}>
            <Button type="text" loading={busy && submitAction === "import"} disabled={disabled || busy || !importReady || !hasContent} onClick={onImport}>{busy && submitAction === "import" ? "导入中" : "导入画布"}</Button>
            <GenerationCreditQuoteButton quote={quote} mode="image" isRunning={busy && submitAction === "generate"} disabled={disabled || !exportReady || !hasContent || !prompt.trim() || Boolean(reason)} disabledReason={!exportReady ? "图片尺寸尚未就绪" : reason || (!hasContent ? "请先标记修改区域" : !prompt.trim() ? "请输入修改要求" : undefined)} onRetry={retry} onGenerate={onGenerate} className="!w-full !min-w-0" />
        </div>
    </aside>;
}
