import { useCallback, useEffect, useState } from "react";
import { Button, Modal, Popover, Segmented } from "antd";
import { Check, SlidersHorizontal, Shapes } from "lucide-react";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { ImageSettingsPanel } from "../image-settings-panel";
import { VideoSettingsPanel } from "../video-settings-panel";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { imagePlatformParameters, videoPlatformParameters, normalizeImageParametersForSelection, normalizeVideoParametersForSelection } from "@/lib/platform-model-parameters";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { GenerationPreference, GenerationPreferences } from "@/services/api/platform-assistant-agent";

type Kind = "image" | "video";
function configFor(kind: Kind, preference?: GenerationPreference): AiConfig {
    const p = preference?.parameters || {};
    return {
        ...defaultConfig,
        channelMode: "remote",
        imageModel: preference?.modelId || "",
        videoModel: preference?.modelId || "",
        size: String(p.size || ""),
        count: String(p.count || ""),
        quality: String(p.quality || ""),
        imageOutputFormat: String(p.outputFormat || ""),
        imageComplexity: String(p.complexity || ""),
        optionImageGifQuality: p.outputFormat === "gif" ? String(p.quality || "auto") : undefined,
        imageGifComplexity: String(p.complexity || ""),
        imageGifFrameCount: String(p.frameCount ?? ""),
        imageGifFrameDurationMs: String(p.frameDurationMs ?? ""),
        background: String(p.background || ""),
        imageVariantId: kind === "image" ? String(p.modelVariantId || "") : "",
        videoVariantId: kind === "video" ? String(p.modelVariantId || "") : "",
        imageAspectRatio: String(p.aspectRatio || ""),
        videoAspectRatio: String(p.aspectRatio || ""),
        vquality: String(p.resolution || ""),
        videoSeconds: String(p.duration || ""),
        videoMode: String(p.mode || ""),
        videoGenerateAudio: p.generateAudio === undefined ? "" : String(p.generateAudio),
    };
}
export function AgentModelPicker({ value, onChange, disabled }: { value: GenerationPreferences; onChange: (value: GenerationPreferences) => void; disabled?: boolean }) {
    const [open, setOpen] = useState(false),
        [kind, setKind] = useState<Kind>("image"),
        [editing, setEditing] = useState<string>();
    const directory = usePlatformModelDirectory(open || !!editing);
    useEffect(() => { if (open) void directory.refreshIfStale(); }, [open, directory.refreshIfStale]);
    const [config, setConfig] = useState<AiConfig>(() => configFor("image"));
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const patch = useCallback((key: string, value: string) => setConfig((before) => (before[key as keyof AiConfig] === value ? before : { ...before, [key]: value })), []);
    const changePatch = useCallback((values: Partial<AiConfig>) => setConfig((before) => ({ ...before, ...values })), []);
    const models = directory.models.filter((model) => model.type === kind);
    function preference(modelId: string, current = configFor(kind)) {
        const model = models.find((item) => item.id === modelId);
        const normalized = kind === "image" ? normalizeImageParametersForSelection(model, current) : normalizeVideoParametersForSelection(model, current);
        const next = { ...current, ...normalized };
        return { modelId, parameters: kind === "image" ? imagePlatformParameters(model, next) : videoPlatformParameters(model, next) };
    }
    return (
        <>
            <Popover
                open={open}
                onOpenChange={setOpen}
                trigger="click"
                placement="topLeft"
                content={
                    <div className="w-[360px] max-w-[calc(100vw-60px)]" data-canvas-shortcuts-ignore onWheel={(e) => e.stopPropagation()}>
                        <h3 className="mb-4 text-lg font-semibold">生成模型</h3>
                        <Segmented
                            block
                            options={[
                                { label: "图片", value: "image" },
                                { label: "视频", value: "video" },
                            ]}
                            value={kind}
                            onChange={(v) => setKind(v as Kind)}
                        />
                        <div className="mt-3 max-h-80 overflow-auto space-y-1">
                            {models.map((model) => (
                                <div key={model.id} title={model.locked ? "即将上架" : undefined} className={`flex rounded-xl border p-2 ${model.locked ? "opacity-45" : ""} ${value[kind]?.modelId === model.id ? "border-sky-500 bg-sky-500/10" : "border-transparent"}`}>
                                    <button
                                        type="button"
                                        disabled={model.locked}
                                        aria-pressed={value[kind]?.modelId === model.id}
                                        className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left"
                                        onClick={() => {
                                            if (!model.locked && value[kind]?.modelId !== model.id) onChange({ ...value, [kind]: preference(model.id) });
                                        }}
                                    >
                                        <Shapes size={20} />
                                        <span className="min-w-0 break-words">{model.displayName || model.model}</span>
                                        {value[kind]?.modelId === model.id && <Check size={16} />}
                                    </button>
                                    <Button
                                        type="text"
                                        aria-label={`${model.displayName || model.model} 参数`}
                                        disabled={model.locked}
                                        icon={<SlidersHorizontal size={16} />}
                                        onClick={() => {
                                            setConfig(configFor(kind, value[kind]?.modelId === model.id ? value[kind] : { modelId: model.id, parameters: {} }));
                                            setEditing(model.id);
                                            setOpen(false);
                                        }}
                                    />
                                </div>
                            ))}
                        </div>
                        {!models.length && <p className="py-4">{directory.status === "loading" ? "正在读取模型…" : directory.error || "暂无可用模型"}</p>}
                    </div>
                }
            >
                <button type="button" aria-label="选择生成模型与参数" title="生成模型与参数" disabled={disabled}>
                    <Shapes size={17} />
                </button>
            </Popover>
            <Modal
                title={models.find((model) => model.id === editing)?.displayName || "模型参数"}
                open={!!editing}
                onCancel={() => setEditing(undefined)}
                destroyOnHidden
                footer={
                    <Button
                        type="primary"
                        disabled={models.find(model => model.id === editing)?.locked}
                        title={models.find(model => model.id === editing)?.locked ? "即将上架" : undefined}
                        onClick={() => {
                            if (editing && !models.find(model => model.id === editing)?.locked) {
                                onChange({ ...value, [kind]: preference(editing, config) });
                                setEditing(undefined);
                            }
                        }}
                    >
                        使用此模型和参数
                    </Button>
                }
                width={390}
            >
                {editing &&
                    (kind === "image" ? (
                        <ImageSettingsPanel
                            config={config}
                            model={editing}
                            onConfigChange={patch}
                            onImageVariantChange={(variant) => {
                                const model = models.find((item) => item.id === editing);
                                setConfig((before) => ({ ...before, ...normalizeImageParametersForSelection(model, { ...before, imageVariantId: variant }) }));
                            }}
                            theme={theme}
                            showTitle={false}
                        />
                    ) : (
                        <VideoSettingsPanel
                            config={config}
                            model={editing}
                            onConfigChange={patch}
                            onConfigPatch={changePatch}
                            onVideoVariantChange={(variant) => {
                                const model = models.find((item) => item.id === editing);
                                setConfig((before) => ({ ...before, ...normalizeVideoParametersForSelection(model, { ...before, videoVariantId: variant }) }));
                            }}
                            theme={theme}
                            showTitle={false}
                        />
                    ))}
            </Modal>
        </>
    );
}
