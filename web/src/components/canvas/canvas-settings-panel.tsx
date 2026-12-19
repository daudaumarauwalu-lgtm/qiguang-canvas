import type { CSSProperties, ComponentProps, KeyboardEvent, ReactNode, RefObject } from "react";
import { useRef } from "react";
import { Button, Switch } from "antd";
import { Bot, Cpu, Eraser, HardDrive, Keyboard, MousePointer2, Palette, RefreshCw, Type, Volume2, type LucideIcon } from "lucide-react";

import { CanvasAppearancePanel } from "./canvas-appearance-panel";
import { CanvasFontSizeSettings } from "./canvas-font-size-settings";
import styles from "./canvas-settings-panel.module.css";
import { ParameterSlider } from "@/components/parameter-slider";
import { AgentMcpSettingsPanel } from "@/components/settings/agent-mcp-settings-panel";
import { AppUpdateSettingsPanel } from "@/components/settings/app-update-settings-panel";
import { ModelChannelSettingsPanel } from "@/components/settings/model-channel-settings-panel";
import { LocalStorageAboutPanel } from "@/components/settings/local-storage-about-panel";
import { SettingsHelp } from "@/components/settings-help";
import { canvasThemes } from "@/lib/canvas-theme";
import { CANVAS_NODE_SPACING_MAX, CANVAS_NODE_SPACING_MIN, CANVAS_NODE_SPACING_STEP } from "@/lib/canvas/canvas-node-spacing";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useVersionStore } from "@/stores/use-version-store";
import type { SettingsCategory } from "@/stores/use-settings-dialog-store";

export type CanvasSettingsAppearance = ComponentProps<typeof CanvasAppearancePanel>;

const settingsCategories: { id: SettingsCategory; label: string; Icon: LucideIcon; description: string; group: string }[] = [
    { group: "模型与本地数据", id: "models", label: "模型与渠道", Icon: Cpu, description: "配置中转站接口地址、API Key，一键导入导出 JSON 配置单并测试连通性。" },
    { group: "模型与本地数据", id: "agent", label: "Agent 接入 (MCP)", Icon: Bot, description: "开启本机通用 MCP 接口，让桌面上任何 AI Agent 都能直接控制画布连线、自动排版与创作。" },
    { group: "模型与本地数据", id: "storage", label: "本地存储", Icon: HardDrive, description: "查看并修改本地数据保存位置，管理画布工程与素材文件夹。" },
    { group: "画布设置", id: "appearance", label: "外观", Icon: Palette, description: "选择适合你的画布皮肤与背景。" },
    { group: "画布设置", id: "playback", label: "播放", Icon: Volume2, description: "设置画布提示音和视频播放习惯。" },
    { group: "画布设置", id: "reading", label: "文字与阅读", Icon: Type, description: "让画布上的信息更容易阅读。" },
    { group: "画布设置", id: "canvas", label: "画布操作", Icon: MousePointer2, description: "调整素材排列与画布操作习惯。" },
    { group: "画布设置", id: "update", label: "检查更新", Icon: RefreshCw, description: "检查软件是否有新版本、查看更新记录与开源仓库；不更新也可正常使用。" },
];

const categoryArrowSteps: Record<string, number> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };

export function CanvasSettingsPanel({
    open,
    appearance,
    onShortcuts,
    onClear,
    category,
    onCategoryChange,
}: {
    open: boolean;
    rechargeDismiss?: RefObject<(() => void) | null>;
    appearance?: CanvasSettingsAppearance;
    onShortcuts?: () => void;
    onClear?: () => void;
    category: SettingsCategory;
    onCategoryChange: (category: SettingsCategory) => void;
    projectId?: string;
    onContinue?: () => void;
    onClose: () => void;
}) {
    const preferences = useCanvasPreferencesStore();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const hasNewVersion = useVersionStore((state) => Boolean(state.updateResult?.hasUpdate));
    const navRef = useRef<HTMLDivElement>(null);

    const categories = ["模型与本地数据", "画布设置"].flatMap((group) =>
        settingsCategories.filter((item) => item.group === group && (item.id !== "appearance" || appearance !== undefined)),
    );
    const activeCategory = categories.some((item) => item.id === category) ? category : categories[0].id;

    const selectCategory = (next: SettingsCategory) => {
        onCategoryChange(next);
        navRef.current?.querySelector<HTMLButtonElement>(`[data-settings-category="${next}"]`)?.focus({ preventScroll: true });
    };

    const onNavKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const step = categoryArrowSteps[event.key];
        if (!step) return;
        event.preventDefault();
        const index = categories.findIndex((item) => item.id === activeCategory);
        selectCategory(categories[(index + step + categories.length) % categories.length].id);
    };

    const content: Partial<Record<SettingsCategory, ReactNode>> = {
        models: <ModelChannelSettingsPanel />,
        agent: <AgentMcpSettingsPanel />,
        storage: <LocalStorageAboutPanel />,
        update: <AppUpdateSettingsPanel />,
        playback: (
            <div className={styles.stack}>
                <label className={styles.row}>
                    <span>生成与连线提示音</span>
                    <Switch size="small" aria-label="生成与连线提示音" checked={preferences.soundEffectsEnabled} onChange={preferences.setSoundEffectsEnabled} />
                </label>
                <label className={styles.row}>
                    <span>
                        视频默认开启声音
                        <SettingsHelp text="音量可在左侧画布工具中调节。自动播放受限时，点击视频喇叭开启声音。" />
                    </span>
                    <Switch
                        size="small"
                        aria-label="视频默认开启声音"
                        checked={!preferences.videoDefaultMuted}
                        onChange={(value) => preferences.setVideoDefaultMuted(!value)}
                    />
                </label>
            </div>
        ),
        appearance: appearance ? <CanvasAppearancePanel {...appearance} embedded /> : null,
        reading: (
            <div className={styles.stack}>
                <label className={styles.row}>
                    <span>显示素材分辨率</span>
                    <Switch size="small" aria-label="显示素材分辨率" checked={preferences.showMediaResolution} onChange={preferences.setShowMediaResolution} />
                </label>
                <CanvasFontSizeSettings />
            </div>
        ),
        canvas: (
            <div className={styles.stack}>
                <label className={styles.row}>
                    <span>节点磁吸对齐</span>
                    <Switch size="small" aria-label="节点磁吸对齐" checked={preferences.nodeSnapEnabled} onChange={preferences.setNodeSnapEnabled} />
                </label>
                <div className={styles.field}>
                    <span>
                        默认节点间距
                        <SettingsHelp text="影响排列及批量上传节点的默认间距，保存在本地。" />
                    </span>
                    <ParameterSlider
                        min={CANVAS_NODE_SPACING_MIN}
                        max={CANVAS_NODE_SPACING_MAX}
                        step={CANVAS_NODE_SPACING_STEP}
                        value={preferences.nodeArrangementGap}
                        onCommit={preferences.setNodeArrangementGap}
                        formatValue={(value) => (value === CANVAS_NODE_SPACING_MIN ? "紧贴" : `${value}px`)}
                        outputClassName="w-12"
                        ariaLabelForHandle="默认节点间距"
                    />
                </div>
                <label className={styles.row}>
                    <span>新节点名称自动编号</span>
                    <Switch size="small" aria-label="新节点名称自动编号" checked={preferences.autoNumberMediaNodes} onChange={preferences.setAutoNumberMediaNodes} />
                </label>
                <div className={styles.actions}>
                    {onShortcuts && (
                        <Button type="text" block icon={<Keyboard className="size-4" />} onClick={onShortcuts}>
                            快捷键
                        </Button>
                    )}
                    {onClear && (
                        <Button danger type="text" block icon={<Eraser className="size-4" />} onClick={onClear}>
                            清空画布
                        </Button>
                    )}
                </div>
            </div>
        ),
    };

    return (
        <div
            data-canvas-no-zoom
            className={styles.surface}
            style={
                {
                    "--settings-hover": theme.toolbar.itemHover,
                    "--settings-active": theme.toolbar.activeBg,
                    "--settings-active-text": theme.toolbar.activeText,
                    "--settings-accent": theme.toolbar.accent,
                    "--settings-line": theme.toolbar.border,
                    "--settings-muted": theme.node.muted,
                    color: theme.node.text,
                } as CSSProperties
            }
            onWheel={(event) => event.stopPropagation()}
        >
            <div className={styles.body}>
                <div ref={navRef} className={styles.nav} role="tablist" aria-label="设置分类" onKeyDown={onNavKeyDown}>
                    {["模型与本地数据", "画布设置"].map((group) => (
                        <div className={styles.navGroup} key={group}>
                            <div className={styles.groupHeading}>{group}</div>
                            {categories
                                .filter((item) => item.group === group)
                                .map(({ id, label, Icon }) => {
                                    const selected = id === activeCategory;
                                    return (
                                        <button
                                            key={id}
                                            type="button"
                                            role="tab"
                                            id={`canvas-settings-tab-${id}`}
                                            data-settings-category={id}
                                            aria-selected={selected}
                                            aria-controls={`canvas-settings-category-${id}`}
                                            tabIndex={selected ? 0 : -1}
                                            className={styles.navItem}
                                            onClick={() => selectCategory(id)}
                                        >
                                            <Icon />
                                            <span className="inline-flex items-center gap-1.5">
                                                <span>{label}</span>
                                                {id === "update" && hasNewVersion && (
                                                    <span className="size-2 shrink-0 rounded-full bg-green-500" title="发现新版本" />
                                                )}
                                            </span>
                                        </button>
                                    );
                                })}
                        </div>
                    ))}
                </div>
                <div className={styles.content} id={`canvas-settings-category-${activeCategory}`} role="tabpanel" aria-labelledby={`canvas-settings-tab-${activeCategory}`}>
                    <div className={styles.categoryHeading}>
                        <h2>
                            {categories.find((item) => item.id === activeCategory)?.label}
                            <SettingsHelp text={categories.find((item) => item.id === activeCategory)?.description || ""} />
                        </h2>
                    </div>
                    {open && content[activeCategory]}
                </div>
            </div>
        </div>
    );
}
