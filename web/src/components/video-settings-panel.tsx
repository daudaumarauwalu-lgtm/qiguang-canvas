import { ParameterChoice } from "./parameter-choice";
import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { ImageSettingsTheme, RemoteDirectoryRefreshNotice } from "@/components/image-settings-panel";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { clampResolutionToAllowed, normalizeResolutionToken, resolveEffectiveLocalVideoParams } from "@/lib/local-video-capabilities";
import { aspectRatioLabel, clampVideoSeconds, computeVideoSize, inferVideoRatio, parseVideoResolution, VIDEO_SECONDS_MAX, VIDEO_SECONDS_MIN, videoRatioOptions, videoSecondsRangeForModel } from "@/lib/media-size";
import { type AiConfig } from "@/stores/use-config-store";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { normalizeVideoParametersForSelection, selectVideoModelParameters, videoParameterPatch } from "@/lib/platform-model-parameters";
import { matchRemoteModel } from "@/services/platform-model-directory";
import { AspectRatioOptions } from "@/components/aspect-ratio-options";
import { ParameterSlider } from "@/components/parameter-slider";
import { HelpTooltip } from "@/components/settings-help";

const resolutionOptions = [
    { value: "480", label: "480p" },
    { value: "720", label: "720p" },
    { value: "1080", label: "1080p" },
    { value: "4k", label: "4K" },
];

export const videoResolutionOptions = resolutionOptions.map((item) => ({ value: item.value, label: item.label }));
export const videoSizeOptions = videoRatioOptions
    .filter((item) => item.value !== "auto")
    .map((item) => ({
        value: item.value,
        get label() {
            return item.value;
        },
    }));
export const videoSecondsRange = { min: VIDEO_SECONDS_MIN, max: VIDEO_SECONDS_MAX };

type VideoSettingsPanelProps = {
    config: AiConfig;
    model?: string;
    onConfigChange: (key: "vquality" | "size" | "videoSeconds" | "videoGenerateAudio" | "videoWatermark" | "videoMode" | "videoVariantId" | "videoAspectRatio", value: string, reason?: VideoSettingsChangeReason) => void;
    onConfigPatch?: (patch: VideoSettingsPatch, reason?: VideoSettingsChangeReason) => void;
    onVideoVariantChange?: (variantId: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
    hasVideoInput?: boolean;
    synchronizeDefaults?: boolean;
    parameterNotice?: ReactNode;
    modeUnavailableReason?: (mode: string) => string | undefined;
};

export type VideoSettingsChangeReason = "user" | "resolved-default";
export type VideoSettingsPatch = Partial<Pick<AiConfig, "videoVariantId" | "videoMode" | "vquality" | "size" | "videoAspectRatio" | "videoSeconds" | "videoGenerateAudio">>;

type VideoSettingKey = Parameters<VideoSettingsPanelProps["onConfigChange"]>[0];

export function VideoSettingsPanel({ config, model: selectedModel, onConfigChange, onConfigPatch, onVideoVariantChange, theme, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5", hasVideoInput = false, synchronizeDefaults = true, parameterNotice, modeUnavailableReason }: VideoSettingsPanelProps) {
    const { t } = useTranslation();
    const targetModel = selectedModel || config.videoModel;
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const matchedPlatformModel = matchRemoteModel(directory.models, targetModel, "video") || null;
    const remoteView = matchedPlatformModel ? selectVideoModelParameters(matchedPlatformModel, config, { hasVideoInput }) : null;
    const remoteDurationIndex = remoteView ? remoteView.durations.findIndex((item) => item.value === remoteView.duration) : 0;
    const localEffective = !remoteView?.hasPublicConfig
        ? resolveEffectiveLocalVideoParams(config, targetModel, { hasVideoInput })
        : null;
    useEffect(() => {
        if (!synchronizeDefaults || !remoteView?.hasPublicConfig) return;
        const patch = videoParameterPatch(matchedPlatformModel || undefined, config, { hasVideoInput });
        for (const [key, value] of Object.entries(patch) as Array<[VideoSettingKey, string]>) {
            if (config[key] !== value) onConfigChange(key, value, "resolved-default");
        }
    }, [config, hasVideoInput, onConfigChange, matchedPlatformModel, remoteView?.hasPublicConfig, synchronizeDefaults]);
    useEffect(() => {
        if (!synchronizeDefaults || config.channelMode === "remote" || !localEffective) return;
        const entries = (Object.entries(localEffective.needsRepairPatch) as Array<[VideoSettingKey, string]>)
            .filter(([key, value]) => value !== undefined && config[key] !== value);
        if (!entries.length) return;
        if (onConfigPatch) {
            onConfigPatch(Object.fromEntries(entries) as VideoSettingsPatch, "resolved-default");
        } else {
            for (const [key, value] of entries) {
                onConfigChange(key, value, "resolved-default");
            }
        }
    }, [config, localEffective, onConfigChange, onConfigPatch, synchronizeDefaults]);
    if (config.channelMode === "remote" && !remoteView?.hasPublicConfig)
        return parameterNotice !== undefined ? <>{parameterNotice}</> : <RemoteVideoParametersNotice theme={theme} className={className} message={directory.status === "error" ? directory.error : directory.status === "loading" ? "模型列表加载中" : "当前远程模型没有公开参数"} onRetry={directory.status === "error" ? directory.retry : undefined} />;
    if (remoteView?.hasPublicConfig)
        return (
            <ImageSettingsTheme theme={theme}>
                <div className={className} style={{ color: theme.node.text }}>
                    {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.video.title")}</div> : null}
                    <RemoteDirectoryRefreshNotice status={directory.status} error={directory.error} onRetry={directory.retry} />
                    {parameterNotice !== undefined ? parameterNotice : remoteView.invalidReason ? <div role="status" className="text-xs leading-5">{remoteView.invalidReason}</div> : null}
                    {remoteView.variants.length ? (
                        <SettingGroup title={t("settingsPanels.video.version")} color={theme.node.muted}>
                            <div className="grid grid-cols-3 gap-1">
                                {remoteView.variants.map((item) => (
                                    <ParameterChoice key={item.id} disabled={item.disabled} selected={remoteView.variantId === item.id} theme={theme} onClick={() => {
                                        if (onVideoVariantChange) {
                                            onVideoVariantChange(item.id);
                                            return;
                                        }
                                        const patch = normalizeVideoParametersForSelection(matchedPlatformModel || undefined, { ...config, videoVariantId: item.id });
                                        if (!patch) return;
                                        if (onConfigPatch) onConfigPatch(patch);
                                        else for (const [key, value] of Object.entries(patch) as Array<[VideoSettingKey, string]>) onConfigChange(key, value);
                                    }}>
                                        {item.description ? <span className="inline-flex items-center gap-1.5">{item.label}<HelpTooltip title={item.description} label={`${item.label}版本说明`} /></span> : item.label}
                                    </ParameterChoice>
                                ))}
                            </div>
                        </SettingGroup>
                    ) : null}
                    <SettingGroup title={t("settingsPanels.video.mode")} color={theme.node.muted}>
                        <div className="grid grid-cols-2 gap-1">
                            {remoteView.modes.map((item) => (
                                <ParameterChoice key={item.value} disabled={item.disabled || Boolean(modeUnavailableReason?.(item.value))} selected={remoteView.mode === item.value} theme={theme} onClick={() => onConfigChange("videoMode", item.value)}>
                                    {item.tooltip ? <span title={modeUnavailableReason?.(item.value)} className="inline-flex items-center gap-1.5">{item.label}<HelpTooltip title={item.tooltip} label={`${item.label}模式说明`} /></span> : item.label}
                                </ParameterChoice>
                            ))}
                        </div>
                    </SettingGroup>
                    <SettingGroup title={t("settingsPanels.video.resolution")} color={theme.node.muted}>
                        <div className="grid grid-cols-3 gap-1">
                            {remoteView.resolutions.map((item) => (
                                <ParameterChoice key={`${item.label}:${item.size}`} selected={remoteView.resolution?.label === item.label && remoteView.resolution?.size === item.size} theme={theme} onClick={() => {
                                    if (onConfigPatch) onConfigPatch({ vquality: item.label, size: item.size });
                                    else {
                                        onConfigChange("vquality", item.label);
                                        onConfigChange("size", item.size);
                                    }
                                }}>
                                    {item.label}
                                </ParameterChoice>
                            ))}
                        </div>
                    </SettingGroup>
                    <SettingGroup title={t("settingsPanels.video.ratio")} color={theme.node.muted}>
                        {remoteView.fixedAspectRatio ? (
                            <div className="grid grid-cols-4 gap-1"><ParameterChoice selected theme={theme} onClick={() => undefined}>自动</ParameterChoice></div>
                        ) : <AspectRatioOptions options={remoteView.ratios} value={remoteView.ratio} theme={theme} onChange={(value) => onConfigChange("videoAspectRatio", value)} />}
                    </SettingGroup>
                    {remoteView.audioEnabled ? (
                        <AudioToggleSlider
                            checked={remoteView.generateAudio}
                            label={t("settingsPanels.video.audio")}
                            ariaLabel={t("settingsPanels.video.generateAudio")}
                            theme={theme}
                            onChange={(checked) => onConfigChange("videoGenerateAudio", String(checked))}
                        />
                    ) : null}
                    <div className="flex items-center gap-3">
                        <span className="shrink-0 text-xs font-medium" style={{ color: theme.node.muted }}>
                            {t("settingsPanels.video.seconds")}
                        </span>
                        <div className="min-w-0 flex-1">
                            {remoteView.fixedDuration ? (
                                <div className="flex justify-end"><ParameterChoice selected theme={theme} onClick={() => undefined}>自动</ParameterChoice></div>
                            ) : <ParameterSlider
                                    key={`${targetModel}:${remoteView.variantId}:${remoteView.durations.map((item) => item.value).join(",")}`}
                                    ariaLabelForHandle="视频时长"
                                    min={0}
                                    max={Math.max(1, remoteView.durations.length - 1)}
                                    step={1}
                                    marks={Object.fromEntries(remoteView.durations.map((_, index) => [index, ""]))}
                                    value={Math.max(0, remoteDurationIndex)}
                                    invalidValue={remoteDurationIndex < 0 ? `${remoteView.duration}s` : undefined}
                                    numericValues={remoteView.durations.map((item) => Number(item.value))}
                                    fixed={remoteView.durations.length === 1}
                                    disabled={remoteView.durations.length === 0}
                                    onCommit={(index) => onConfigChange("videoSeconds", remoteView.durations[index].value)}
                                    formatValue={(index) => remoteView.durations[index]?.label || `${remoteView.durations[index]?.value ?? remoteView.duration}s`}
                                    outputClassName="w-10"
                                />}
                        </div>
                    </div>
                </div>
            </ImageSettingsTheme>
        );
    const secondsRange = videoSecondsRangeForModel(targetModel);
    const seconds = Number(clampVideoSeconds(config.videoSeconds || "6", secondsRange.max));
    const effective = localEffective!;
    const { caps, videoMode, allowedResolutions, resolutionLockedAdaptive, resolution, ratioLockedAdaptive, ratioOptions, selectedRatio } = effective;
    const generateAudio = config.videoGenerateAudio !== "false";
    const applyPatchOrChanges = (patch: VideoSettingsPatch) => {
        if (onConfigPatch) {
            onConfigPatch(patch);
            return;
        }
        for (const [key, value] of Object.entries(patch) as Array<[VideoSettingKey, string]>) {
            onConfigChange(key, value);
        }
    };
    const applySize = (nextResolution: string, ratio: string) => {
        const nextSize = ratio === "adaptive" || ratio === "auto" || nextResolution === "adaptive"
            ? "auto"
            : computeVideoSize(nextResolution, ratio);
        applyPatchOrChanges({
            vquality: nextResolution,
            videoAspectRatio: ratio === "auto" ? "" : ratio,
            size: nextSize,
        });
    };
    const handleModeChange = (nextMode: "frames" | "reference" | "video_edit") => {
        if (nextMode === "video_edit") {
            const nextPatch: VideoSettingsPatch = { videoMode: "video_edit" };
            if (caps.videoEditLocksAdaptiveRatio) {
                nextPatch.videoAspectRatio = "adaptive";
                nextPatch.size = "auto";
            }
            if (caps.videoEditLocksAdaptiveResolution) {
                nextPatch.vquality = "adaptive";
            } else {
                const editAllowed = caps.videoEditResolutions.length ? caps.videoEditResolutions : caps.resolutions;
                const clampedRes = clampResolutionToAllowed(resolution, editAllowed);
                if (clampedRes !== resolution || normalizeResolutionToken(config.vquality) !== clampedRes) {
                    nextPatch.vquality = clampedRes;
                    if (!caps.videoEditLocksAdaptiveRatio && selectedRatio !== "adaptive") {
                        nextPatch.size = computeVideoSize(clampedRes, selectedRatio);
                    }
                }
            }
            applyPatchOrChanges(nextPatch);
            return;
        }
        const nextPatch: VideoSettingsPatch = { videoMode: nextMode };
        if (resolution === "adaptive" || normalizeResolutionToken(config.vquality) === "adaptive") {
            const restoredRes = caps.resolutions.includes("720") ? "720" : caps.resolutions[0] || "720";
            nextPatch.vquality = restoredRes;
            if (selectedRatio !== "adaptive") {
                nextPatch.size = computeVideoSize(restoredRes, selectedRatio);
            }
        }
        applyPatchOrChanges(nextPatch);
    };
    const displayedResolutions = resolutionOptions.filter((item) => allowedResolutions.includes(item.value));
    const resolutionGridClass = displayedResolutions.length <= 2
        ? "grid grid-cols-2 gap-1"
        : displayedResolutions.length === 3
          ? "grid grid-cols-3 gap-1"
          : "grid grid-cols-4 gap-1";
    const modeGridClass = caps.modes.length >= 3 ? "grid grid-cols-3 gap-1" : caps.modes.length === 1 ? "grid grid-cols-1 gap-1" : "grid grid-cols-2 gap-1";

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.video.title")}</div> : null}
                <SettingGroup title={t("settingsPanels.video.mode")} color={theme.node.muted}>
                    <div className={modeGridClass}>
                        {caps.modes.map((modeKey) => (
                            <ParameterChoice
                                key={modeKey}
                                disabled={Boolean(modeUnavailableReason?.(modeKey))}
                                selected={videoMode === modeKey}
                                theme={theme}
                                onClick={() => handleModeChange(modeKey)}
                            >
                                {t(`settingsPanels.video.modes.${modeKey}`)}
                            </ParameterChoice>
                        ))}
                    </div>
                    {videoMode === "video_edit" && !hasVideoInput ? (
                        <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                            {t("settingsPanels.video.videoEditHint")}
                        </div>
                    ) : null}
                </SettingGroup>
                <SettingGroup title={t("settingsPanels.video.resolution")} color={theme.node.muted}>
                    {resolutionLockedAdaptive ? (
                        <div className="grid grid-cols-3 gap-1">
                            <ParameterChoice selected theme={theme} onClick={() => undefined}>
                                {t("settingsPanels.video.adaptive")}
                            </ParameterChoice>
                        </div>
                    ) : (
                        <div className={resolutionGridClass}>
                            {displayedResolutions.map((item) => (
                                <ParameterChoice key={item.value} selected={item.value === resolution} theme={theme} onClick={() => applySize(item.value, selectedRatio)}>
                                    {item.label}
                                </ParameterChoice>
                            ))}
                        </div>
                    )}
                </SettingGroup>
                <SettingGroup title={t("settingsPanels.video.ratio")} color={theme.node.muted}>
                    <AspectRatioOptions
                        options={ratioOptions}
                        value={selectedRatio}
                        theme={theme}
                        onChange={(value) => {
                            if (!ratioLockedAdaptive) applySize(resolution, value);
                        }}
                    />
                </SettingGroup>
                {caps.supportsAudio ? (
                    <AudioToggleSlider
                        checked={generateAudio}
                        label={t("settingsPanels.video.audio")}
                        ariaLabel={t("settingsPanels.video.generateAudio")}
                        theme={theme}
                        onChange={(checked) => onConfigChange("videoGenerateAudio", String(checked))}
                    />
                ) : null}
                <div className="flex items-center gap-3">
                    <span className="shrink-0 text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("settingsPanels.video.seconds")}
                    </span>
                    <div className="min-w-0 flex-1">
                        <ParameterSlider key={`local:${targetModel}:${secondsRange.max}`} ariaLabelForHandle="视频时长" min={secondsRange.min} max={secondsRange.max} step={1} value={seconds} onCommit={(value) => onConfigChange("videoSeconds", String(value))} formatValue={(value) => `${value}s`} outputClassName="w-10" />
                    </div>
                </div>
            </div>
        </ImageSettingsTheme>
    );
}

function RemoteVideoParametersNotice({ theme, className, message, onRetry }: { theme: CanvasTheme; className: string; message: string; onRetry?: () => Promise<void> }) {
    return <ImageSettingsTheme theme={theme}><div className={className} style={{ color: theme.node.text }}><div className="flex items-center justify-between gap-3 text-sm"><span>{message}</span>{onRetry ? <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => void onRetry()}>重试</button> : null}</div></div></ImageSettingsTheme>;
}

export function videoResolutionLabel(value: string) {
    if (String(value || "").trim().toLowerCase() === "adaptive") {
        return i18n.t("settingsPanels.video.adaptive");
    }
    const p = parseVideoResolution(value);
    return p === "2160" ? "4K" : `${p}p`;
}

export function videoSizeLabel(value: string) {
    const ratio = inferVideoRatio(value);
    return ratio === "auto" ? i18n.t("settingsPanels.video.adaptive") : aspectRatioLabel(ratio);
}

export function videoSecondsLabel(value: string) {
    if (String(value).trim() === "-1") return i18n.t("settingsPanels.video.smart");
    return `${value || "6"}s`;
}

export function videoModeLabel(value: string) {
    return i18n.t(`settingsPanels.video.modes.${normalizeVideoModeValue(value)}`);
}

export function normalizeVideoModeValue(value: string | undefined) {
    if (value === "reference") return "reference";
    if (value === "video_edit") return "video_edit";
    return "frames";
}

export function normalizeVideoSizeValue(value: string, resolution = "720") {
    if (value === "auto") return "auto";
    if (/^\d+x\d+$/.test(value || "")) return value;
    const ratio = inferVideoRatio(value);
    return ratio === "auto" ? "auto" : computeVideoSize(resolution, ratio);
}

export function normalizeVideoResolutionValue(value: string) {
    return parseVideoResolution(value);
}


function AudioToggleSlider({
    checked,
    label,
    ariaLabel,
    theme,
    onChange,
}: {
    checked: boolean;
    label: string;
    ariaLabel: string;
    theme: CanvasTheme;
    onChange: (checked: boolean) => void;
}) {
    const activeGlow = theme.node.activeStroke === "#fafaf9"
        ? "0 0 10px rgba(250, 250, 249, 0.28)"
        : "0 0 8px rgba(83, 125, 150, 0.28)";
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={ariaLabel}
            className="flex w-full cursor-pointer items-center justify-between py-1 text-left transition-opacity hover:opacity-90 focus-visible:outline-1 focus-visible:outline-offset-2"
            style={{ background: "transparent" }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => onChange(!checked)}
        >
            <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                {label}
            </span>
            <span
                aria-hidden
                className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-all duration-200"
                style={{
                    background: checked ? theme.node.activeStroke : theme.node.stroke,
                    boxShadow: checked ? activeGlow : "none",
                }}
            >
                <span
                    className="block size-4 rounded-full transition-transform duration-200"
                    style={{
                        background: checked ? theme.node.panel : theme.node.faint,
                        transform: checked ? "translateX(16px)" : "translateX(0px)",
                    }}
                />
            </span>
        </button>
    );
}

function SettingGroup({ title, color, children }: { title: string; color: string; children: ReactNode }) {
    return (
        <div className="space-y-2.5">
            <div className="text-xs font-medium" style={{ color }}>
                {title}
            </div>
            {children}
        </div>
    );
}
