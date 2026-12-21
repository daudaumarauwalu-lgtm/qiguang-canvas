import { useState } from "react";
import { App, Button, Input } from "antd";
import { ModelPicker } from "@/components/model-picker";
import { useGenerationCreditQuote } from "@/hooks/use-generation-credit-quote";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasGenerationModelSwitchPatch, canvasGenerationPreferenceChannel, useCanvasGenerationPreferencesStore } from "@/stores/canvas/use-canvas-generation-preferences-store";
import { normalizeImageParametersForSelection } from "@/lib/platform-model-parameters";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { GenerationCreditQuoteButton } from "./generation-credit-quote-button";
import styles from "./canvas-node-annotation-dialog.module.css";

export type LocalImageEditPayload = import("@/lib/canvas/image-annotation").AnnotationExport & { prompt: string; config: AiConfig };

/** The parent owns the only draft/history. These are the existing node controls, not a second parameter form. */
export function LocalImageEditSettings({ config, prompt, disabled, busy, submitAction = "generate", hasContent, exportReady = true, importReady = exportReady, onPromptChange, onPromptBlur, onConfigChange, onImport, onGenerate }: {
    config: AiConfig; prompt: string; disabled: boolean; busy: boolean; submitAction?: "import" | "generate"; hasContent: boolean; exportReady?: boolean; importReady?: boolean;
    onPromptChange: (prompt: string) => void; onPromptBlur: () => void;
    onConfigChange: (config: AiConfig) => void; onImport: () => void; onGenerate: () => void;
}) {
    const { message } = App.useApp();
    const [popup, setPopup] = useState<"model" | "parameters" | null>(null);
    const { quote, retry } = useGenerationCreditQuote({ config, mode: "image", referenceImageCount: 1, promptLength: Array.from(prompt).length, enabled: true });
    const selectModel = (model: string) => {
        const localModel = resolveLocalImageModelParameters(config, model);
        const patch = canvasGenerationModelSwitchPatch(useCanvasGenerationPreferencesStore.getState().preferences, canvasGenerationPreferenceChannel(config), "image", model, localModel);
        if (!patch) return;
        onConfigChange({ ...config, ...patch, count: String(patch.count ?? config.count) } as AiConfig);
    };
    const selectVariant = (imageVariantId: string) => {
        const localModel = resolveLocalImageModelParameters(config, config.model);
        const next = normalizeImageParametersForSelection(localModel, { ...config, imageVariantId });
        if (!next) { void message.info("当前版本暂不可用，请选择其他版本"); return; }
        onConfigChange({ ...config, ...next });
    };
    return <aside className={styles.editSettings} aria-label="局部编辑生成设置">
        <strong>修改内容</strong><p>在图片上标记需要修改的位置</p>
        <label htmlFor="local-edit-prompt">提示词</label>
        <Input.TextArea id="local-edit-prompt" value={prompt} disabled={disabled} placeholder="描述标记区域需要修改什么，箭头、文字与编号可辅助说明" onChange={event => onPromptChange(event.target.value)} onBlur={onPromptBlur} />
        <div className={styles.generationControls}>
            <ModelPicker showIcon={false} className="!min-w-0 flex-1" open={popup === "model"} onOpenChange={open => setPopup(current => open ? "model" : current === "model" ? null : current)} config={config} value={config.model} preserveValue onChange={selectModel} onUserChange={selectModel} capability="image" disabled={disabled} />
            <CanvasImageSettingsPopover label="参数" open={popup === "parameters"} onOpenChange={open => setPopup(current => open ? "parameters" : current === "parameters" ? null : current)} config={config} placement="bottomRight" disabled={disabled} onConfigChange={(key, value) => onConfigChange({ ...config, [key]: value })} onImageVariantChange={selectVariant} />
        </div>
        <div className={styles.generateAction}>
            <Button type="text" loading={busy && submitAction === "import"} disabled={disabled || busy || !importReady || !hasContent} onClick={onImport}>{busy && submitAction === "import" ? "导入中" : "导入画布"}</Button>
            <GenerationCreditQuoteButton quote={quote} mode="image" isRunning={busy && submitAction === "generate"} disabled={disabled || !exportReady || !hasContent || !prompt.trim()} disabledReason={!exportReady ? "图片尺寸尚未就绪" : !hasContent ? "请先标记修改区域" : !prompt.trim() ? "请输入修改要求" : undefined} onRetry={retry} onGenerate={onGenerate} className="!w-full !min-w-0" />
        </div>
    </aside>;
}
