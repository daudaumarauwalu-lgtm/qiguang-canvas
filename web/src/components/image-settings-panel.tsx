import { ParameterChoice } from "./parameter-choice";
import { type ReactNode, useEffect } from "react";
import { ConfigProvider } from "antd";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { computeMediaSize, inferMediaRatio, inferMediaScale, mediaRatioOptions, mediaScaleOptions } from "@/lib/media-size";
import type { AiConfig } from "@/stores/use-config-store";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { imageLevelLabels, IMAGE_COUNT_MARKS, IMAGE_QUALITY_VALUES, imageParameterPatch, normalizeImageCount, selectImageModelParameters } from "@/lib/platform-model-parameters";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { matchRemoteModel } from "@/services/platform-model-directory";
import { AspectRatioOptions } from "@/components/aspect-ratio-options";
import { ParameterSlider } from "@/components/parameter-slider";
import { HelpTooltip } from "@/components/settings-help";

const qualityOptions = IMAGE_QUALITY_VALUES.map((value) => ({ value, labelKey: value }));

export const imageQualityOptions = qualityOptions.map((item) => ({
    value: item.value,
    get label() {
        return i18n.t(`settingsPanels.common.${item.labelKey}`);
    },
}));
export const imageAspectOptions = mediaRatioOptions.filter((item) => item.value !== "auto").map((item) => ({ value: item.value, label: item.value }));
export const imageScaleOptions = mediaScaleOptions.filter((value) => value !== "auto").map((value) => ({ value, label: value }));

type ImageSettingsPanelProps = {
    config: AiConfig;
    model?: string;
    onConfigChange: (key: "imageComplexity" | "quality" | "size" | "count" | "background" | "imageVariantId" | "imageAspectRatio" | "imageOutputFormat" | "imageGifFrameCount" | "imageGifFrameDurationMs" | "optionImageGifQuality" | "imageGifComplexity", value: string) => void;
    onImageVariantChange?: (variantId: string) => void;
    onImageOutputFormatChange?: (format: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    synchronizeDefaults?: boolean;
    parameterNotice?: ReactNode;
    className?: string;
};

type ImageSettingKey = Parameters<ImageSettingsPanelProps["onConfigChange"]>[0];

export function ImageSettingsPanel({ config, model: selectedModel, onConfigChange, onImageVariantChange, onImageOutputFormatChange, theme, showTitle = true, synchronizeDefaults = true, parameterNotice, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5" }: ImageSettingsPanelProps) {
    const { t } = useTranslation();
    const targetModel = selectedModel || config.imageModel;
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const matchedPlatformModel = matchRemoteModel(directory.models, targetModel, "image") || null;
    const localPlatformModel = config.channelMode !== "remote" ? resolveLocalImageModelParameters(config, targetModel) : undefined;
    const effectivePlatformModel = config.channelMode === "remote" ? (matchedPlatformModel || undefined) : localPlatformModel;
    const repairLocal = config.channelMode !== "remote" && Boolean(effectivePlatformModel);
    const remoteView = effectivePlatformModel ? selectImageModelParameters(effectivePlatformModel, config, repairLocal) : null;
    const isSingleRemoteCount = remoteView?.countMarks.length === 1;
    const localCount = config.channelMode === "remote" ? 1 : normalizeImageCount(config.count);
    useEffect(() => {
        if (!synchronizeDefaults || !remoteView?.hasPublicConfig) return;
        const patch = imageParameterPatch(effectivePlatformModel, config, repairLocal);
        for (const [key, value] of Object.entries(patch) as Array<[ImageSettingKey, string]>) {
            if (config[key] !== value) onConfigChange(key, value);
        }
    }, [config, onConfigChange, effectivePlatformModel, remoteView?.hasPublicConfig, repairLocal, synchronizeDefaults]);
    useEffect(() => {
        if (synchronizeDefaults && !remoteView?.hasPublicConfig && config.count !== String(localCount)) {
            if (config.channelMode === "local") onConfigChange("count", String(localCount));
        }
    }, [config.channelMode, config.count, localCount, onConfigChange, remoteView?.hasPublicConfig, synchronizeDefaults]);
    if (config.channelMode === "remote" && !remoteView?.hasPublicConfig)
        return parameterNotice !== undefined ? <>{parameterNotice}</> : <RemoteModelParametersNotice theme={theme} className={className} message={directory.status === "error" ? directory.error : directory.status === "loading" ? "模型列表加载中" : "当前远程模型没有公开参数"} onRetry={directory.status === "error" ? directory.retry : undefined} />;
    if (remoteView?.hasPublicConfig)
        return (
            <ImageSettingsTheme theme={theme}>
                <div className={className} style={{ color: theme.node.text }}>
                    {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.image.title")}</div> : null}
                    {config.channelMode === "remote" ? <RemoteDirectoryRefreshNotice status={directory.status} error={directory.error} onRetry={directory.retry} /> : null}
                    {parameterNotice !== undefined ? parameterNotice : remoteView.invalidReason ? <div role="status" className="text-xs leading-5">{remoteView.invalidReason}</div> : null}
                    {remoteView.variants.length ? <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.version")}</SettingTitle> : null}
                    {remoteView.variants.length ? (
                        <div className="grid grid-cols-3 gap-1">
                            {remoteView.variants.map((item) => (
                                <ParameterChoice key={item.id} disabled={item.disabled} selected={remoteView.variantId === item.id} theme={theme} onClick={() => onImageVariantChange ? onImageVariantChange(item.id) : onConfigChange("imageVariantId", item.id)}>
                                    {item.description ? <span className="inline-flex items-center gap-1.5">{item.label}<HelpTooltip title={item.description} label={`${item.label}版本说明`} /></span> : item.label}
                                </ParameterChoice>
                            ))}
                        </div>
                    ) : null}
                    {remoteView.gifEnabled && <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>输出格式</SettingTitle>
                        <div className="grid grid-cols-2 gap-1">{[{ value: 'png', label: '静态图' }, { value: 'gif', label: 'GIF 动图' }].map(item => <ParameterChoice key={item.value} selected={remoteView.outputFormat === item.value} theme={theme} onClick={() => onImageOutputFormatChange ? onImageOutputFormatChange(item.value) : onConfigChange('imageOutputFormat', item.value)}>{item.label}</ParameterChoice>)}</div>
                    </div>}
                    {remoteView.qualityEnabled && <ChoiceRow title={t("settingsPanels.image.quality")} theme={theme} levels={remoteView.qualityLevels} value={remoteView.quality}
                        onChange={v => onConfigChange(remoteView.outputFormat === "gif" ? "optionImageGifQuality" : "quality", v)} />}
                    {remoteView.outputFormat === "gif" ? remoteView.gif?.complexity?.values.length ? <ChoiceRow title="复杂度" theme={theme} description={remoteView.complexityControl?.description}
                        levels={remoteView.complexityControl?.enabled ? remoteView.gif.complexity.values : ["auto", ...remoteView.gif.complexity.values]} value={remoteView.gifComplexity} onChange={v => onConfigChange("imageGifComplexity", v)} /> : null :
                        remoteView.complexityControl?.enabled && <ChoiceRow title="复杂度" theme={theme} description={remoteView.complexityControl.description} levels={remoteView.complexityControl.values || []} value={remoteView.complexity || ""} onChange={v => onConfigChange("imageComplexity", v)} />}
                    {remoteView.backgroundControl?.enabled && <ChoiceRow title="透明背景" theme={theme} description={remoteView.backgroundControl.description} levels={["opaque", "transparent"]} value={remoteView.background} onChange={v => onConfigChange("background", v)} />}
                    {remoteView.outputFormat === 'gif' && remoteView.gif ? <>
                        {['分辨率', '宽高比'].map(label => <div key={label} className="space-y-2.5"><SettingTitle color={theme.node.muted}>{label}</SettingTitle><div className="text-sm">自适应</div></div>)}
                        {([{ key: 'imageGifFrameCount', label: '帧数', range: remoteView.gif.frameCount, value: remoteView.gifFrameCount }, { key: 'imageGifFrameDurationMs', label: '每帧时长', range: remoteView.gif.frameDurationMs, value: remoteView.gifFrameDurationMs }] as const).map(item => <div key={item.key} className="space-y-2.5">
                            <SettingTitle color={theme.node.muted}>{item.label}</SettingTitle>
                            <ParameterSlider key={`${targetModel}:${remoteView.variantId}:${item.key}:${JSON.stringify(item.range)}`} ariaLabelForHandle={item.label} min={item.range.min} max={item.range.max} step={item.range.step} fixed={item.range.min === item.range.max} value={Number(item.value)} outputClassName="w-20" formatValue={value => item.key === 'imageGifFrameDurationMs' ? `${value} ms` : String(value)} onCommit={value => onConfigChange(item.key, String(value))} />
                        </div>)}
                        <div className="text-xs leading-5" style={{ color: theme.node.muted }}>一轮播放约 {Number(remoteView.gifFrameCount) * Number(remoteView.gifFrameDurationMs) / 1000} 秒。每帧时长越大，播放越慢。</div>
                    </> : <>
                    {!remoteView.imageOperation && <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.resolution")}</SettingTitle>
                        <div className="grid grid-cols-3 gap-1">
                            {remoteView.resolutions.map((item) => (
                                <ParameterChoice key={item.value} disabled={item.disabled} selected={remoteView.size === item.value} theme={theme} onClick={() => onConfigChange("size", item.value)}>
                                    {item.label}
                                </ParameterChoice>
                            ))}
                        </div>
                    </div>}
                    {remoteView.imageOperation?.kind !== "swapFace" && <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.aspectRatio")}</SettingTitle>
                        <AspectRatioOptions options={remoteView.ratios} value={remoteView.ratio} theme={theme} onChange={(value) => onConfigChange("imageAspectRatio", value)} />
                    </div>}
                    </>}
                    {!remoteView.imageOperation && <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.count")}</SettingTitle>
                        <ParameterSlider
                            key={`${targetModel}:${remoteView.variantId}:${remoteView.countMarks.join(",")}`}
                            ariaLabelForHandle="生成数量"
                            min={isSingleRemoteCount ? 0 : remoteView.countMarks[0]}
                            max={isSingleRemoteCount ? 1 : remoteView.countMarks.at(-1)}
                            step={null}
                            marks={Object.fromEntries(remoteView.countMarks.map((mark) => [mark, String(mark)]))}
                            value={remoteView.countMarks.includes(Number(remoteView.count)) ? Number(remoteView.count) : remoteView.countMarks[0]}
                            invalidValue={remoteView.countMarks.includes(Number(remoteView.count)) ? undefined : `${remoteView.count} 张`}
                            fixed={isSingleRemoteCount}
                            disabled={remoteView.countMarks.length === 0}
                            onCommit={(value) => onConfigChange("count", String(value))}
                        />
                    </div>}
                </div>
            </ImageSettingsTheme>
        );
    const localCountMarks = config.channelMode === "remote" ? [1] : IMAGE_COUNT_MARKS;
    const activeSize = config.size || "1:1";
    const selectedScale = inferMediaScale(activeSize);
    const selectedRatio = inferMediaRatio(activeSize, config.imageAspectRatio || "1:1");
    const selectScale = (scale: string) => {
        const ratio = selectedRatio === "auto" ? "1:1" : selectedRatio;
        onConfigChange("size", computeMediaSize(scale, ratio));
        onConfigChange("imageAspectRatio", selectedRatio === "auto" ? "auto" : ratio);
    };
    const selectRatio = (ratio: string) => {
        onConfigChange("imageAspectRatio", ratio);
        onConfigChange("size", computeMediaSize(selectedScale === "auto" ? "1K" : selectedScale, ratio));
    };

    return (
        <ImageSettingsTheme theme={theme}>
            <div
                className={className}
                style={{ color: theme.node.text }}
                onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.target instanceof HTMLInputElement) return;
                    if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) document.activeElement.blur();
                }}
            >
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.image.title")}</div> : null}
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.resolution")}</SettingTitle>
                    <div className="grid grid-cols-4 gap-1">
                        {mediaScaleOptions
                            .filter((value) => value !== "auto")
                            .map((value) => (
                                <ParameterChoice key={value} selected={selectedScale === value} theme={theme} onClick={() => selectScale(value)}>
                                    {value}
                                </ParameterChoice>
                            ))}
                    </div>
                </div>
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.aspectRatio")}</SettingTitle>
                    <AspectRatioOptions options={imageAspectOptions} value={selectedRatio} theme={theme} onChange={selectRatio} />
                </div>
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.count")}</SettingTitle>
                        <ParameterSlider
                            key={`local:${targetModel}`}
                            ariaLabelForHandle="生成数量"
                            min={localCountMarks[0]}
                            max={localCountMarks.at(-1)}
                            step={null}
                            marks={Object.fromEntries(localCountMarks.map((mark) => [mark, String(mark)]))}
                            value={localCount}
                            disabled={localCountMarks.length <= 1}
                            onCommit={(value) => onConfigChange("count", String(value))}
                        />
                </div>
            </div>
        </ImageSettingsTheme>
    );
}

function RemoteModelParametersNotice({ theme, className, message, onRetry }: { theme: CanvasTheme; className: string; message: string; onRetry?: () => Promise<void> }) {
    return <ImageSettingsTheme theme={theme}><div className={className} style={{ color: theme.node.text }}><div className="flex items-center justify-between gap-3 text-sm"><span>{message}</span>{onRetry ? <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => void onRetry()}>重试</button> : null}</div></div></ImageSettingsTheme>;
}

export function RemoteDirectoryRefreshNotice({ status, error, onRetry }: { status: "idle" | "loading" | "ready" | "error"; error: string; onRetry: () => Promise<void> }) {
    if (status === "ready" || status === "idle") return null;
    return <div className="flex items-center justify-between gap-3 text-xs opacity-75"><span>{status === "error" ? error : "模型目录刷新中"}</span>{status === "error" ? <button type="button" className="rounded border px-2 py-1" onClick={() => void onRetry()}>重试</button> : null}</div>;
}

export function ImageSettingsTheme({ theme, children }: { theme: CanvasTheme; children: ReactNode }) {
    return (
        <ConfigProvider
            theme={{
                token: { colorBgContainer: theme.toolbar.panel, colorBgElevated: theme.toolbar.panel, colorBorder: theme.node.stroke, colorPrimary: theme.node.activeStroke, colorText: theme.node.text, colorTextLightSolid: theme.node.panel },
                components: {
                    Button: { defaultBg: theme.toolbar.panel, defaultBorderColor: theme.node.stroke, defaultColor: theme.node.text },
                    Slider: { railBg: theme.node.stroke, railHoverBg: theme.node.stroke, trackBg: theme.node.activeStroke, handleColor: theme.node.text, handleActiveColor: theme.node.text },
                },
            }}
        >
            {children}
        </ConfigProvider>
    );
}

export function imageQualityLabel(value: string) {
    if (value === "xhigh" || value === "max") return imageLevelLabels[value];
    return ["auto", "high", "medium", "low"].includes(value) ? i18n.t(`settingsPanels.common.${value}`) : value;
}

export function imageSizeLabel(size: string) {
    const scale = inferMediaScale(size);
    const ratio = inferMediaRatio(size);
    if (ratio === "auto" || size === "auto") return i18n.t("settingsPanels.common.auto");
    if (scale === "auto") return ratio;
    return `${scale} · ${ratio}`;
}


function ChoiceRow({ title, description, theme, levels, value, onChange }: {
    title: string; description?: string; theme: CanvasTheme; levels: string[]; value: string; onChange: (value: string) => void;
}) {
    return <div className="space-y-2.5"><div className="flex items-center gap-1"><SettingTitle color={theme.node.muted}>{title}</SettingTitle>
        <HelpTooltip title={description} label={`${title}说明`} /></div>
        <div role="group" aria-label={title} className="grid grid-flow-col auto-cols-fr gap-1">
            {levels.map(level => <ParameterChoice key={level} selected={value === level} theme={theme} onClick={() => onChange(level)}>
                {level === "opaque" ? "关" : level === "transparent" ? "开" : imageLevelLabels[level] || level}
            </ParameterChoice>)}
        </div></div>;
}

function SettingTitle({ children, color }: { children: string; color: string }) {
    return (
        <div className="text-xs font-medium" style={{ color }}>
            {children}
        </div>
    );
}
