import { ParameterChoice } from "./parameter-choice";
import { useEffect, useMemo, useRef, useState, type ReactNode, type TextareaHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { ParameterNumberInput } from "./parameter-number-input";
import { Switch } from "antd";
import { Check, Pause, Play, Volume2 } from "lucide-react";

import { ImageSettingsTheme } from "@/components/image-settings-panel";
import { audioFormatOptions, audioSpeedLabel, audioVoiceOptions, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue } from "@/lib/audio-generation";
import { type CanvasTheme } from "@/lib/canvas-theme";
import type { AiConfig } from "@/stores/use-config-store";
import { isCosyVoiceCard, selectAudioModelParameters, type PlatformModelParameters } from "@/lib/platform-model-parameters";
import { acquireMediaDisplayUrl } from "@/services/file-storage";
import { useAssetStore, type AudioAsset } from "@/stores/use-asset-store";
import { audioSampleCompatibility } from "@/lib/canvas/canvas-audio-library";
import { emptyAudioSource } from "@/lib/canvas/canvas-audio-source-selection";

const speedOptions = ["0.75", "1", "1.25", "1.5"];

export type AudioSettingKey = "audioVoice" | "audioFormat" | "audioSpeed" | "audioInstructions" | "audioLane" | "audioCardId" | "audioMusicMode" | "audioLyrics" | "audioSubtitleEnable" | "audioVoiceAction" | "audioVoiceSourceMode" | "audioVoiceSourceType" | "audioVoiceLibraryEntryId" | "audioCloneSampleAssetId" | "audioVolume" | "audioRate" | "audioPitch" | "audioLanguageHint" | "audioCloneConsentConfirmed";

type VoiceEntry = { id: string; voiceId?: string; displayName: string; status?: string; providerModelName?: string; sourceType?: string };

type AudioSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: AudioSettingKey, value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
    platformModel?: PlatformModelParameters;
    onConfigPatch?: (patch: Partial<Pick<AiConfig, AudioSettingKey>>) => void;
    section?: "scene" | "library" | "adjustment" | "language";
};

export function AudioSettingsPanel({ config, onConfigChange, onConfigPatch, platformModel, theme, section, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5" }: AudioSettingsPanelProps) {
    const { t } = useTranslation();
    if (config.channelMode === "remote") {
        return <RemoteAudioSettings config={config} model={platformModel} onConfigChange={onConfigChange} onConfigPatch={onConfigPatch} theme={theme} section={section} showTitle={showTitle} className={className} />;
    }
    const voice = normalizeAudioVoiceValue(config.audioVoice);
    const format = normalizeAudioFormatValue(config.audioFormat);
    const speed = normalizeAudioSpeedValue(config.audioSpeed);

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.audio.title")}</div> : null}
                {section !== "adjustment" ? <SettingGroup title={t("settingsPanels.audio.voice")} color={theme.node.muted}>
                    <div className="grid grid-cols-3 gap-1">
                        {audioVoiceOptions.map((item) => (
                            <ParameterChoice key={item.value} selected={voice === item.value} theme={theme} onClick={() => onConfigChange("audioVoice", item.value)}>
                                {item.label}
                            </ParameterChoice>
                        ))}
                    </div>
                </SettingGroup> : null}
                {section !== "library" && section !== "scene" ? <><SettingGroup title={t("settingsPanels.audio.format")} color={theme.node.muted}>
                    <div className="grid grid-cols-3 gap-1">
                        {audioFormatOptions.map((item) => (
                            <ParameterChoice key={item.value} selected={format === item.value} theme={theme} onClick={() => onConfigChange("audioFormat", item.value)}>
                                {item.label}
                            </ParameterChoice>
                        ))}
                    </div>
                </SettingGroup>
                <SettingGroup title={t("settingsPanels.audio.speed")} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-1">
                        {speedOptions.map((value) => (
                            <ParameterChoice key={value} selected={speed === value} theme={theme} onClick={() => onConfigChange("audioSpeed", value)}>
                                {audioSpeedLabel(value)}
                            </ParameterChoice>
                        ))}
                    </div>
                    <input
                        type="number"
                        min={0.25}
                        max={4}
                        step={0.05}
                        className="h-9 w-full rounded-full border bg-transparent px-3 text-center text-sm outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                        value={config.audioSpeed || "1"}
                        onChange={(event) => onConfigChange("audioSpeed", event.target.value)}
                        onBlur={(event) => onConfigChange("audioSpeed", normalizeAudioSpeedValue(event.target.value))}
                        onMouseDown={(event) => event.stopPropagation()}
                    />
                </SettingGroup>
                <SettingGroup title={t("settingsPanels.audio.instructions")} color={theme.node.muted}>
                    <CommitTextArea
                        value={config.audioInstructions || ""}
                        placeholder={t("settingsPanels.audio.instructionsPlaceholder")}
                        className="thin-scrollbar h-20 w-full resize-none rounded-xl border bg-transparent px-3 py-2 text-sm leading-5 outline-none"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        onCommit={(value) => onConfigChange("audioInstructions", value)}
                    />
                </SettingGroup></> : null}
            </div>
        </ImageSettingsTheme>
    );
}

function RemoteAudioSettings({ config, model, onConfigChange, onConfigPatch, theme, section, showTitle, className }: {
    config: AiConfig;
    model?: PlatformModelParameters;
    onConfigChange: AudioSettingsPanelProps["onConfigChange"];
    onConfigPatch?: AudioSettingsPanelProps["onConfigPatch"];
    theme: CanvasTheme;
    section?: AudioSettingsPanelProps["section"];
    showTitle: boolean;
    className: string;
}) {
    const view = selectAudioModelParameters(model, config);
    const applyPatch = (patch: Partial<Pick<AiConfig, AudioSettingKey>>) => {
        if (onConfigPatch) onConfigPatch(patch);
        else Object.entries(patch).forEach(([key, value]) => onConfigChange(key as AudioSettingKey, String(value)));
    };
    const showScene = !section || section === "scene";
    const showLibrary = !section || section === "library";
    const showAdjustment = !section || section === "adjustment";
    const showLanguage = !section || section === "language";
    const sceneOptions = view.cards.flatMap((card) => {
        if (card.lane === "music") return [{ card, action: "", label: card.sceneLabel || card.displayName || "音乐生成" }];
        const actions = [
            card.speech?.capabilities?.speechSynthesis !== false ? { card, action: "speech_synthesis", label: "文字转语音" } : null,
            isCosyVoiceCard(card) && card.speech?.capabilities?.voiceDesign === true ? { card, action: "voice_design", label: "音色设计" } : null,
        ];
        return actions.filter(Boolean) as Array<{ card: typeof card; action: string; label: string }>;
    });
    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">音频设置</div> : null}
                {!view.card ? <div className="text-sm" style={{ color: theme.node.muted }}>{view.invalidReason}</div> : (
                    <>
                        {showScene ? <SettingGroup title="场景" color={theme.node.muted}>
                            <div className="grid grid-cols-2 gap-1">
                                {sceneOptions.map(({ card, action, label }) => (
                                    <ParameterChoice key={`${card.id}:${action}`} selected={card.id === view.card?.id && (card.lane === "music" || action === view.voiceAction)} theme={theme} onClick={() => applyPatch({
                                        audioLane: card.lane,
                                        audioCardId: card.id,
                                        ...(action ? { audioVoiceAction: action } : {}),
                                        ...(card.lane === "music" ? { audioMusicMode: selectAudioModelParameters(model, { audioCardId: card.id, audioLane: card.lane, audioMusicMode: card.id === view.card?.id ? config.audioMusicMode : "" }).musicMode } : {}),
                                        ...(card.lane === "speech" && card.speech?.defaultVoiceId ? { audioVoice: card.speech.defaultVoiceId } : {}),
                                        audioVolume: "50",
                                        audioRate: "1",
                                        audioPitch: "1",
                                        audioLanguageHint: "zh",
                                        audioSubtitleEnable: "false",
                                    })}>
                                        {label}
                                    </ParameterChoice>
                                ))}
                            </div>
                        </SettingGroup> : null}
                        {showLibrary ? view.card.lane === "music" ? (
                            <div className="rounded-xl border px-3 py-3 text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>当前是音乐生成场景，不需要选择声音。</div>
                        ) : view.isCosyVoice && view.voiceAction !== "voice_design" ? (
                            <AudioLibrarySection config={config} model={model} card={view.card} theme={theme} applyPatch={applyPatch} />
                        ) : view.voiceAction === "voice_design" ? null : (
                            <SettingGroup title="音色" color={theme.node.muted}>
                                <CommitInput value={view.voiceId} placeholder="请输入平台配置的音色 ID" theme={theme} onCommit={(value) => onConfigChange("audioVoice", value)} />
                            </SettingGroup>
                        ) : null}
                        {showAdjustment && view.card.lane === "music" ? (
                            <>
                                <SettingGroup title="创作模式" color={theme.node.muted}>
                                    <div className="grid grid-cols-3 gap-1">
                                        {view.musicModes.map((mode) => <ParameterChoice key={mode.value} selected={mode.value === view.musicMode} theme={theme} onClick={() => onConfigChange("audioMusicMode", mode.value)}>{mode.label}</ParameterChoice>)}
                                    </div>
                                </SettingGroup>
                                {view.musicMode === "custom_lyrics" ? <SettingGroup title="歌词" color={theme.node.muted}>
                                    <CommitTextArea value={config.audioLyrics} placeholder="输入自定义歌词；提示词仍用于描述曲风和氛围" className="thin-scrollbar h-28 w-full resize-none rounded-xl border bg-transparent px-3 py-2 text-sm leading-5 outline-none" style={{ borderColor: theme.node.stroke, color: theme.node.text }} onCommit={(value) => onConfigChange("audioLyrics", value)} />
                                </SettingGroup> : null}
                            </>
                        ) : showAdjustment && view.isCosyVoice && view.voiceAction !== "voice_design" ? (
                            <>
                                <SettingGroup title="声音控制" color={theme.node.muted}>
                                    <CommitRange label="音量" value={config.audioVolume} fallback={50} min={0} max={100} step={1} suffix="" onCommit={(value) => onConfigChange("audioVolume", value)} />
                                    <CommitRange label="语速" value={config.audioRate} fallback={1} min={0.5} max={2} step={0.1} suffix="x" onCommit={(value) => onConfigChange("audioRate", value)} />
                                    <CommitRange label="音调" value={config.audioPitch} fallback={1} min={0.5} max={2} step={0.1} suffix="x" onCommit={(value) => onConfigChange("audioPitch", value)} />
                                </SettingGroup>
                                <AudioLanguageOptions view={view} theme={theme} onChange={(value) => onConfigChange("audioLanguageHint", value)} />
                                <SettingGroup title="表达提示" color={theme.node.muted}>
                                    <CommitTextArea value={config.audioInstructions || ""} maxLength={100} placeholder="例如：平静、亲切地朗读" className="thin-scrollbar h-20 w-full resize-none rounded-xl border bg-transparent px-3 py-2 text-sm leading-5 outline-none" style={{ borderColor: theme.node.stroke, color: theme.node.text }} onCommit={(value) => onConfigChange("audioInstructions", value)} />
                                </SettingGroup>
                            </>
                        ) : showAdjustment && view.card.lane === "speech" ? (
                            <>
                                {view.card.speech?.supportsSubtitles ? <SettingGroup title="字幕" color={theme.node.muted}>
                                    <div className="flex items-center justify-between text-sm"><span>同时生成字幕</span><Switch checked={config.audioSubtitleEnable !== "false"} onChange={(checked) => onConfigChange("audioSubtitleEnable", String(checked))} /></div>
                                </SettingGroup> : null}
                            </>
                        ) : null}
                        {showLanguage && view.isCosyVoice && view.voiceAction === "voice_design" ? <AudioLanguageOptions view={view} theme={theme} onChange={(value) => onConfigChange("audioLanguageHint", value)} /> : null}
                        {!section && view.invalidReason ? <div className="text-xs text-red-500">{view.invalidReason}</div> : null}
                    </>
                )}
            </div>
        </ImageSettingsTheme>
    );
}

function AudioLanguageOptions({ view, theme, onChange }: {
    view: ReturnType<typeof selectAudioModelParameters>;
    theme: CanvasTheme;
    onChange: (value: string) => void;
}) {
    return <SettingGroup title="语言" color={theme.node.muted}>
        {view.languageOptions.length ? <div className="grid grid-cols-2 gap-1">
            {view.languageOptions.map((item) => <ParameterChoice key={item.value} selected={item.value === view.languageHint} theme={theme} onClick={() => onChange(item.value)}>{item.label}</ParameterChoice>)}
        </div> : <div className="text-xs" style={{ color: theme.node.muted }}>后台尚未配置这个场景支持的语言。</div>}
    </SettingGroup>;
}

function AudioLibrarySection({ config, model, card, theme, applyPatch }: {
    config: AiConfig;
    model?: PlatformModelParameters;
    card: NonNullable<ReturnType<typeof selectAudioModelParameters>["card"]>;
    theme: CanvasTheme;
    applyPatch: (patch: Partial<Pick<AiConfig, AudioSettingKey>>) => void;
}) {
    const allAssets = useAssetStore((state) => state.assets);
    const assets = useMemo(() => allAssets.filter((asset): asset is AudioAsset => asset.kind === "audio"), [allAssets]);
    const [tab, setTab] = useState<"system" | "mine">("mine");
    const [systemVoices, setSystemVoices] = useState<VoiceEntry[]>([]);
    const [myVoices, setMyVoices] = useState<VoiceEntry[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [durations, setDurations] = useState<Record<string, number | null>>({});
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const releasePreviewRef = useRef<(() => void) | null>(null);
    const [playingId, setPlayingId] = useState("");

    useEffect(() => {
        if (!model?.id) return;
        const controller = new AbortController();
        setLoading(true);
        setError("");
        const query = new URLSearchParams({ modelId: model.id, cardId: card.id });
        void fetch(`/api/audio/voices?${query}`, { cache: "no-store", signal: controller.signal })
            .then(async (response) => {
                const payload = await response.json().catch(() => ({})) as { systemVoices?: VoiceEntry[]; myVoices?: VoiceEntry[]; error?: string };
                if (!response.ok) throw new Error(payload.error || "获取音频库失败");
                setSystemVoices((payload.systemVoices || []).filter((entry) => !entry.status || entry.status === "ready"));
                setMyVoices((payload.myVoices || []).filter((entry) => !entry.status || entry.status === "ready"));
            })
            .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "获取音频库失败"); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [card.id, model?.id]);

    useEffect(() => {
        if (card.speech?.voiceCloneUpload?.durationLimitEnabled !== true) return;
        let cancelled = false;
        const releases: Array<() => void> = [];
        const pending = assets.filter((asset) => !asset.data.durationMs && durations[asset.id] === undefined).slice(0, 24);
        void (async () => {
            for (const asset of pending) {
                if (cancelled) return;
                try {
                    const acquired = asset.data.url ? { url: asset.data.url, release: () => undefined } : await acquireMediaDisplayUrl(asset.data.storageKey);
                    releases.push(acquired.release);
                    const duration = await readAudioDuration(acquired.url);
                    if (!cancelled) setDurations((current) => ({ ...current, [asset.id]: duration }));
                } catch {
                    if (!cancelled) setDurations((current) => ({ ...current, [asset.id]: null }));
                }
            }
        })();
        return () => { cancelled = true; releases.forEach((release) => release()); };
    }, [assets, card.speech?.voiceCloneUpload?.durationLimitEnabled]);

    useEffect(() => () => {
        audioRef.current?.pause();
        releasePreviewRef.current?.();
    }, []);

    const selectVoice = (entry: VoiceEntry) => applyPatch(config.audioVoiceSourceMode === "library" && config.audioVoiceLibraryEntryId === (entry.id || entry.voiceId) ? emptyAudioSource : {
        audioVoiceSourceMode: "library",
        audioVoiceSourceType: entry.sourceType || "",
        audioVoiceLibraryEntryId: entry.id || entry.voiceId || "",
        audioCloneSampleAssetId: "",
        audioCloneConsentConfirmed: "false",
    });
    const selectAsset = (asset: AudioAsset) => applyPatch(config.audioVoiceSourceMode === "sample" && config.audioCloneSampleAssetId === asset.id ? emptyAudioSource : {
        audioVoiceSourceMode: "sample",
        audioVoiceSourceType: "voice_clone",
        audioVoiceLibraryEntryId: "",
        audioCloneSampleAssetId: asset.id,
        audioCloneConsentConfirmed: "false",
    });
    const previewAsset = async (asset: AudioAsset) => {
        if (playingId === asset.id) {
            audioRef.current?.pause();
            setPlayingId("");
            return;
        }
        audioRef.current?.pause();
        releasePreviewRef.current?.();
        try {
            const acquired = asset.data.url ? { url: asset.data.url, release: () => undefined } : await acquireMediaDisplayUrl(asset.data.storageKey);
            if (!acquired.url) return;
            releasePreviewRef.current = acquired.release;
            const audio = audioRef.current || new Audio();
            audioRef.current = audio;
            audio.src = acquired.url;
            audio.onended = () => setPlayingId("");
            await audio.play();
            setPlayingId(asset.id);
        } catch {
            setPlayingId("");
        }
    };
    const selectedAsset = assets.find((asset) => asset.id === config.audioCloneSampleAssetId);
    const selectedVoice = [...systemVoices, ...myVoices].find((voice) => (voice.id || voice.voiceId) === config.audioVoiceLibraryEntryId);
    const voices = tab === "system" ? systemVoices : myVoices;
    const languageViews = {
        voice_design: selectAudioModelParameters(model, { ...config, audioVoiceAction: "speech_synthesis", audioVoiceSourceMode: "library", audioVoiceSourceType: "voice_design" }),
        voice_clone: selectAudioModelParameters(model, { ...config, audioVoiceAction: "speech_synthesis", audioVoiceSourceMode: "library", audioVoiceSourceType: "voice_clone" }),
        unknown: selectAudioModelParameters(model, { ...config, audioVoiceAction: "speech_synthesis", audioVoiceSourceMode: "library", audioVoiceSourceType: "" }),
    };
    const voiceCompatibility = (voice: VoiceEntry) => {
        const view = voice.sourceType === "voice_design" ? languageViews.voice_design : voice.sourceType === "voice_clone" ? languageViews.voice_clone : languageViews.unknown;
        const requestedLanguage = config.audioLanguageHint || "zh";
        if (!view.languageOptions.length || view.languageOptions.some((item) => item.value === requestedLanguage)) return { selectable: true as const, reason: "" };
        return { selectable: false as const, reason: `该音色仅支持${view.languageOptions.map((item) => item.label).join("、")}` };
    };

    return <>
        <div className="flex rounded-xl border p-1" style={{ borderColor: theme.node.stroke }} role="tablist" aria-label="音频库分类">
            {(["system", "mine"] as const).map((value) => <button key={value} type="button" role="tab" aria-selected={tab === value} className="h-8 flex-1 rounded-lg px-3 text-sm transition-colors" style={{ background: tab === value ? theme.node.fill : "transparent", color: tab === value ? theme.node.text : theme.node.muted }} onClick={() => setTab(value)}>{value === "system" ? "系统" : "我的"}</button>)}
        </div>
        {(config.audioVoiceLibraryEntryId && !selectedVoice || config.audioCloneSampleAssetId && !selectedAsset) ? <button type="button" className="text-xs underline-offset-2 hover:underline" onClick={() => applyPatch(emptyAudioSource)}>取消选择</button> : null}
        <div className="thin-scrollbar max-h-72 space-y-2 overflow-y-auto pr-1">
            {loading ? <div className="py-8 text-center text-sm" style={{ color: theme.node.muted }}>正在读取音频库…</div> : null}
            {!loading && error ? <div className="rounded-xl border border-red-300/60 px-3 py-2 text-xs text-red-500">{error}</div> : null}
            {!loading && !error && tab === "system" && !voices.length ? <div className="rounded-xl border border-dashed px-4 py-8 text-center text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>这个模型暂时没有系统音频，可在“我的”中选择音频资产。</div> : null}
            {!loading && tab === "mine" ? assets.map((asset) => {
                const needsDuration = card.speech?.voiceCloneUpload?.durationLimitEnabled === true && !asset.data.durationMs;
                const resolved = durations[asset.id];
                const compatibility = needsDuration && resolved === undefined
                    ? { selectable: false as const, reason: "正在检测音频时长…" }
                    : needsDuration && resolved === null
                        ? { selectable: false as const, reason: "暂时无法读取音频时长" }
                        : audioSampleCompatibility(asset, card, resolved || undefined);
                const selected = config.audioVoiceSourceMode === "sample" && config.audioCloneSampleAssetId === asset.id;
                return <div key={asset.id} className="flex items-center rounded-xl border transition-opacity" title={compatibility.selectable ? asset.title : compatibility.reason} style={{ borderColor: selected ? theme.node.text : theme.node.stroke, background: selected ? theme.node.fill : "transparent", opacity: compatibility.selectable ? 1 : 0.4 }}>
                    <button type="button" aria-pressed={selected} disabled={!selected && !compatibility.selectable} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left disabled:cursor-not-allowed" onClick={() => selectAsset(asset)}>
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-full" style={{ background: theme.node.fill }}><Volume2 className="size-4" /></span>
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{asset.title}</span><span className="block truncate text-[11px]" style={{ color: theme.node.muted }}>{compatibility.selectable ? `音频资产${formatDuration(resolved || asset.data.durationMs)}` : compatibility.reason}</span></span>
                        {selected ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
                    </button>
                    <button type="button" disabled={!compatibility.selectable} aria-label={`${playingId === asset.id ? "暂停" : "试听"}${asset.title}`} className="mr-2 flex size-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed" onClick={() => void previewAsset(asset)}>{playingId === asset.id ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</button>
                </div>;
            }) : null}
            {!loading ? voices.map((voice) => {
                const selected = config.audioVoiceSourceMode === "library" && config.audioVoiceLibraryEntryId === (voice.id || voice.voiceId);
                const compatibility = voiceCompatibility(voice);
                return <button key={voice.id || voice.voiceId} type="button" aria-pressed={selected} disabled={!selected && !compatibility.selectable} title={compatibility.selectable ? voice.displayName : compatibility.reason} className="flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition-opacity disabled:cursor-not-allowed" style={{ borderColor: selected ? theme.node.text : theme.node.stroke, background: selected ? theme.node.fill : "transparent", opacity: compatibility.selectable ? 1 : 0.4 }} onClick={() => selectVoice(voice)}><span className="flex size-9 shrink-0 items-center justify-center rounded-full" style={{ background: theme.node.fill }}><Volume2 className="size-4" /></span><span className="min-w-0"><span className="block truncate text-sm font-medium">{voice.displayName}</span><span className="block truncate text-[11px]" style={{ color: theme.node.muted }}>{compatibility.selectable ? tab === "system" ? "系统音色" : "已保存音色" : compatibility.reason}</span></span>{selected ? <Check className="ml-auto size-3.5 shrink-0" aria-hidden /> : null}</button>;
            }) : null}
            {!loading && !error && tab === "mine" && !assets.length && !myVoices.length ? <div className="rounded-xl border border-dashed px-4 py-8 text-center text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>暂无音频。可先在画布把音频“存资产”，或到资产页添加。</div> : null}
        </div>
        {config.audioVoiceSourceMode === "sample" ? <><label className="flex items-start gap-2 rounded-xl border px-3 py-2 text-xs leading-5" style={{ borderColor: theme.node.stroke }}><input type="checkbox" className="mt-1" checked={config.audioCloneConsentConfirmed === "true"} onChange={(event) => applyPatch({ audioCloneConsentConfirmed: String(event.target.checked) })} /><span>我确认拥有该声音版权（或已取得合法授权）</span></label>{!config.audioCloneSampleAssetId ? <div className="text-xs" style={{ color: theme.node.muted }}>当前沿用画布中连接的一个音频样本。</div> : null}</> : null}
    </>;
}

function readAudioDuration(url: string) {
    return new Promise<number>((resolve, reject) => {
        if (!url) { reject(new Error("missing audio")); return; }
        const audio = new Audio();
        const timeout = window.setTimeout(() => finish(), 8000);
        const finish = (value?: number) => {
            window.clearTimeout(timeout);
            audio.onloadedmetadata = null;
            audio.onerror = null;
            audio.removeAttribute("src");
            audio.load();
            if (value && Number.isFinite(value)) resolve(Math.round(value * 1000));
            else reject(new Error("duration unavailable"));
        };
        audio.preload = "metadata";
        audio.onloadedmetadata = () => finish(audio.duration);
        audio.onerror = () => finish();
        audio.src = url;
    });
}

function formatDuration(durationMs?: number) {
    const seconds = Number(durationMs) / 1000;
    return Number.isFinite(seconds) && seconds > 0 ? ` · ${Number(seconds.toFixed(1))} 秒` : "";
}

function CommitRange({ label, value, fallback, min, max, step, suffix, onCommit }: { label: string; value: string; fallback: number; min: number; max: number; step: number; suffix: string; onCommit: (value: string) => void }) {
    const normalized = Number.isFinite(Number(value)) ? Number(value) : fallback;
    const [draft, setDraft] = useState(normalized);
    useEffect(() => setDraft(normalized), [normalized]);
    const commit = () => {
        const next = String(Math.min(max, Math.max(min, draft)));
        if (next !== String(normalized)) onCommit(next);
    };
    return (
        <div className="grid grid-cols-[42px_1fr_44px] items-center gap-2 text-xs">
            <span>{label}</span>
            <input aria-label={label} type="range" min={min} max={max} step={step} value={draft}
                onChange={(event) => setDraft(Number(event.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
            <output className="text-right">
                <ParameterNumberInput key={`${normalized}:${min}:${max}:${step}`} label={label} value={draft} min={min} max={max} step={step}
                    onCommit={(next) => {
                        setDraft(next);
                        if (next !== normalized) onCommit(String(next));
                    }}
                >{draft}{suffix}</ParameterNumberInput>
            </output>
        </div>
    );
}

function CommitTextArea({ value, onCommit, ...props }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "onBlur"> & { value: string; onCommit: (value: string) => void }) {
    const [draft, setDraft] = useState(value);
    useEffect(() => setDraft(value), [value]);
    return <textarea {...props} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={() => { if (draft !== value) onCommit(draft); }} onMouseDown={(event) => event.stopPropagation()} />;
}

function CommitInput({ value, placeholder, theme, onCommit }: { value: string; placeholder: string; theme: CanvasTheme; onCommit: (value: string) => void }) {
    const [draft, setDraft] = useState(value);
    useEffect(() => setDraft(value), [value]);
    return <input value={draft} placeholder={placeholder} className="h-9 w-full rounded-full border bg-transparent px-3 text-sm outline-none" style={{ borderColor: theme.node.stroke, color: theme.node.text }} onChange={(event) => setDraft(event.target.value)} onBlur={() => { const next = draft.trim(); if (next !== value) onCommit(next); }} onMouseDown={(event) => event.stopPropagation()} />;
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
