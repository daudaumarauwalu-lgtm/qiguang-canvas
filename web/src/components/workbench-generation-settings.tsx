import { Button } from "antd";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ModelPicker } from "@/components/model-picker";
import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { VideoSettingsPanel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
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
            {kind === "image" ? <ImageSettingsPanel config={config} model={model} onConfigChange={updateConfig} onImageVariantChange={value => applyPatch({ imageVariantId: value })} synchronizeDefaults={false} parameterNotice={notice} theme={theme} showTitle={false} className="space-y-4" />
                : <VideoSettingsPanel config={config} model={model} onConfigChange={updateConfig} onConfigPatch={applyPatch} onVideoVariantChange={value => applyPatch({ videoVariantId: value })} synchronizeDefaults={false} parameterNotice={notice} modeUnavailableReason={settings.modeUnavailableReason} theme={theme} showTitle={false} className="space-y-4" />}
        </div>
    </>;
}
