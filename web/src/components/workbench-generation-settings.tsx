import { Button } from "antd";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ModelPicker } from "@/components/model-picker";
import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { VideoSettingsPanel } from "@/components/video-settings-panel";
import { CanvasImageAdjustmentPopover } from "@/components/canvas/canvas-image-adjustment-popover";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { canvasThemes } from "@/lib/canvas-theme";
import type { AiConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { useWorkbenchConfig } from "@/hooks/use-workbench-config";
import type { WorkbenchKind } from "@/lib/workbench-parameters";

export function WorkbenchGenerationSettings({ kind, settings, referenceCount }: { kind: WorkbenchKind; referenceCount: number; settings: ReturnType<typeof useWorkbenchConfig> }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const { config, model, parameterProblem, updateConfig, applyPatch, directory } = settings;
    const problem = settings.referenceProblem(referenceCount);
    const notice = problem ? <div role="status" className="space-y-1 text-xs leading-5">
        <div>{problem}</div>
        {directory.status === "ready" && parameterProblem && settings.canRecover ? <Button size="small" onClick={settings.recover}>恢复可用参数</Button> : null}
        {directory.status === "error" ? <Button size="small" onClick={() => void directory.retry()}>重新加载</Button> : null}
        {parameterProblem.includes("前往画布") ? <Link className="ml-2 underline" to="/canvas">前往画布</Link> : null}
    </div> : null;
    return <>
        <label className="col-span-2 block min-w-0 sm:col-span-1">
            <span className="mb-1.5 block text-sm font-semibold sm:mb-2 sm:text-base">{t("workbench.model")}</span>
            <ModelPicker preserveValue config={config} value={model} onChange={settings.selectModel} capability={kind} fullWidth />
        </label>
        <div className="col-span-2">
            {kind === "image" ? <>
                <ImageSettingsPanel config={config} model={model} onConfigChange={updateConfig} onImageVariantChange={value => applyPatch({ imageVariantId: value })} synchronizeDefaults={false} parameterNotice={notice} theme={theme} showTitle={false} className="space-y-4" />
                {config.channelMode !== "remote" && resolveLocalImageModelParameters(config, model) ? (
                    <div className="mt-3 flex items-center justify-between rounded-lg border border-stone-200 px-3 py-2 dark:border-stone-800">
                        <span className="text-xs opacity-75">Midjourney 画面调节（P 值 / 风格化 / 混乱度 / 怪异度）</span>
                        <CanvasImageAdjustmentPopover config={config} onConfigChange={(key, value) => applyPatch({ [key]: value } as Partial<AiConfig>)} placement="bottomRight" />
                    </div>
                ) : null}
            </>
                : <VideoSettingsPanel config={config} model={model} onConfigChange={updateConfig} onConfigPatch={applyPatch} onVideoVariantChange={value => applyPatch({ videoVariantId: value })} synchronizeDefaults={false} parameterNotice={notice} modeUnavailableReason={settings.modeUnavailableReason} theme={theme} showTitle={false} className="space-y-4" />}
        </div>
    </>;
}
