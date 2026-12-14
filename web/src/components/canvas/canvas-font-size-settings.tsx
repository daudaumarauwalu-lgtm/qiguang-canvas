import { SettingsHelp } from "@/components/settings-help";
import { Button } from "antd";
import { RotateCcw } from "lucide-react";
import { ParameterSlider } from "@/components/parameter-slider";
import { CANVAS_BODY_FONT_DEFAULT, CANVAS_PROMPT_FONT_DEFAULT, CANVAS_READING_FONT_MAX, CANVAS_READING_FONT_MIN, useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";

export function CanvasFontSizeSettings() {
    const prompt = useCanvasPreferencesStore(state => state.promptFontSize);
    const body = useCanvasPreferencesStore(state => state.bodyFontSize);
    const setSize = useCanvasPreferencesStore(state => state.setReadingFontSize);
    const reset = useCanvasPreferencesStore(state => state.resetReadingFontSizes);
    const fields = [
        { target: "all", label: "统一文字字号", hint: "同时调整提示词与正文。", value: prompt },
        { target: "prompt", label: "提示词文字字号", hint: "节点提示词框与智能体输入框。", value: prompt },
        { target: "body", label: "文本节点与智能体正文字号", hint: "包含已发送的消息。文本节点保留单独调整的大小比例。", value: body },
    ] as const;
    return <div className="space-y-4" data-canvas-reading-settings>
        {fields.map(field => <div key={field.target} className="space-y-1">
            <div className="flex items-center justify-between gap-2 font-medium">
                <span>{field.label}<SettingsHelp text={field.hint + "对当前浏览器的所有画布生效，仅调整提示词与正文，不影响节点名称、模型和参数等界面文字。松手后应用。"} /></span>
                {field.target === "all" && prompt !== body && <span className="text-xs font-normal opacity-65">分别设置</span>}
            </div>
            <ParameterSlider
                min={CANVAS_READING_FONT_MIN} max={CANVAS_READING_FONT_MAX} step={1}
                value={field.value} ariaLabelForHandle={field.label}
                mixed={field.target === "all" && prompt !== body}
                onCommit={size => setSize(field.target, size)}
            />
        </div>)}
        <div className="flex justify-end">
            <Button type="text" size="small" icon={<RotateCcw className="size-3.5" />}
                disabled={prompt === CANVAS_PROMPT_FONT_DEFAULT && body === CANVAS_BODY_FONT_DEFAULT} onClick={reset}>
                恢复默认字号
            </Button>
        </div>
    </div>;
}
