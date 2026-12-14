import { imageEditorInitialSize, useImageEditorPresentation, type ImageEditorSource } from "./use-image-editor-presentation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Alert, Button, Modal, Slider, Tooltip } from "antd";
import { ArrowLeft, ArrowUpRight, Brush, Eraser, Hash, Maximize, PenLine, Redo2, Save, Square, Trash2, Type, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { numberTextColor, emptyAnnotation, type AnnotationDocument, type AnnotationExport, type AnnotationTool } from "@/lib/canvas/image-annotation";
import { useImageEditorViewport } from "./use-image-editor-viewport";
import { useImageAnnotation } from "./use-image-annotation";
import { useCanvasImageDialogSubmit, type CanvasImageDialogConfirm } from "./use-canvas-image-dialog-submit";
import type { AiConfig } from "@/stores/use-config-store";
import { LocalImageEditSettings, type LocalImageEditPayload } from "./local-image-edit-settings";
import styles from "./canvas-node-annotation-dialog.module.css";

export type CanvasAnnotationPayload = AnnotationExport;
const tools: { id: AnnotationTool; label: string; icon: typeof Brush; help: string }[] = [
    { id: "brush", label: "画笔", icon: Brush, help: "拖动画线，标出需要关注的位置" },
    { id: "arrow", label: "箭头", icon: ArrowUpRight, help: "从起点拖向目标，箭头指向松开的位置" },
    { id: "rect", label: "方框", icon: Square, help: "拖动框选区域" },
    { id: "text", label: "文字", icon: Type, help: "点击添加文字；拖动已有文字，双击修改" },
    { id: "number", label: "编号", icon: Hash, help: "点击放置编号，下一次自动递增" },
    { id: "eraser", label: "橡皮", icon: Eraser, help: "擦除绘制标记，保留原图；文字选中后删除" },
];
const colors = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#ffffff", "#171717"];

type EditorDocument = AnnotationDocument & { prompt: string; config?: AiConfig };
export function CanvasNodeAnnotationDialog({ dataUrl, title, invalidReason, onClose, onConfirm, localEdit, source }: {
    source?: ImageEditorSource; dataUrl: string; title?: string; invalidReason?: string; onClose: () => void; onConfirm?: CanvasImageDialogConfirm<CanvasAnnotationPayload>;
    localEdit?: { config: AiConfig; onGenerate: CanvasImageDialogConfirm<LocalImageEditPayload>; onImport: CanvasImageDialogConfirm<LocalImageEditPayload> };
}) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const [image, setImage] = useState<{ width: number; height: number } | null>(() => imageEditorInitialSize(source));
    const [leaveOpen, setLeaveOpen] = useState(false);
    const [submitAction, setSubmitAction] = useState<"import" | "generate">("generate");
    const imageRef = useRef<HTMLImageElement>(null), textRef = useRef<HTMLTextAreaElement>(null);
    const [sessionId] = useState(() => crypto.randomUUID());
    const viewport = useImageEditorViewport(image, true);
    const presentation = useImageEditorPresentation({ source, dataUrl, stageRef: viewport.stageRef, viewportRef: viewport.viewportNodeRef, imageRef, onReady: size => setImage(previous => previous || size), onClose });
    const submitState = useCanvasImageDialogSubmit({ open: true, operationKey: sessionId, onClose: presentation.close, fallbackError: "标注未保存，请重试", onConfirm: exportAndSave });
    const editor = useImageAnnotation(image, { width: viewport.stageStyle.width as number, height: viewport.stageStyle.height as number }, submitState.busy || !presentation.editable || presentation.entering || presentation.closing || Boolean(invalidReason), { ...emptyAnnotation(), prompt: "", config: localEdit?.config } as EditorDocument);
    const confirmRef = useRef({ localEdit, onConfirm });
    confirmRef.current = { localEdit, onConfirm };
    async function exportAndSave(action: "generate" | "import" | undefined, signal: AbortSignal) {
        if (invalidReason) throw new Error(invalidReason);
        if (!image) throw new Error("图片尺寸尚未就绪，请稍后再试");
        const document = editor.prepareSave();
        const revision = `${sessionId}:${editor.history.revision}`;
        setSubmitAction(action === "import" ? "import" : "generate");
        // Paint feedback before accepting the lightweight preview and edit.
        await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
        signal.throwIfAborted();
        const edit = { document: { marks: document.marks, texts: document.texts, nextNumber: document.nextNumber }, coordinates: image, revision };
        if (localEdit && document.config) await (action === "import" ? confirmRef.current.localEdit!.onImport : confirmRef.current.localEdit!.onGenerate)({ ...edit, prompt: document.prompt, config: document.config }, signal);
        else await confirmRef.current.onConfirm?.(edit, signal);
        if (!signal.aborted) presentation.close();
    }
    const busy = submitState.busy;
    const interactionBlocked = busy || presentation.entering || presentation.closing || Boolean(invalidReason);
    const blocked = interactionBlocked;
    const exportBlocked = blocked || !image || !presentation.canSubmit;
    const selectedText = editor.document.texts.find(item => item.id === editor.selectedId);
    const isText = Boolean(editor.selectedId) || editor.tool === "text";
    const activeSize = isText ? editor.textSize : editor.tool === "number" ? editor.numberSize : editor.size;
    const imageUnit = image ? Math.min(image.width, image.height) : 1000;
    const maxSize = Math.max(isText ? 96 : 80, Math.round(imageUnit * (isText || editor.tool === "number" ? .2 : .08)));
    const requestClose = () => {
        editor.cancelGesture();
        if (editor.hasContent || editor.history.canUndo || busy) setLeaveOpen(true);
        else submitState.cancel();
    };
    const save = () => { if (!exportBlocked && editor.hasContent && (!localEdit || editor.document.prompt.trim())) { setLeaveOpen(false); void submitState.submit(undefined); } };
    const importToCanvas = () => { if (!exportBlocked && editor.hasContent) { setLeaveOpen(false); void submitState.submit("import"); } };
    const changeSize = (value: number) => { if (isText) editor.setTextSize(value); else if (editor.tool === "number") editor.setNumberSize(value); else editor.setSize(value); };
    const changeColor = (value: string) => { editor.setColor(value); editor.changeTextStyle({ color: value }); };
    const scale = viewport.imageScale;
    const variables = { "--annotation-panel": theme.node.panel, "--annotation-bg": theme.canvas.background, "--annotation-text": theme.node.text,
        "--annotation-muted": theme.node.muted, "--annotation-line": theme.toolbar.border, "--annotation-active": theme.toolbar.activeBg, "--annotation-hover": theme.toolbar.itemHover } as CSSProperties;

    useEffect(() => {
        if (editor.draftText && !editor.isDraggingText()) textRef.current?.focus();
    }, [editor.draftText?.id]);
    useEffect(() => {
        if (!editor.hasContent) return;
        const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
        window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
    }, [editor.hasContent]);
    // Capture locally before the page's bubble shortcuts; Modal owns focus trapping.
    useEffect(() => {
        const handle = (event: KeyboardEvent) => {
            if (leaveOpen || event.isComposing || event.keyCode === 229) return;
            const target = event.target instanceof Element ? event.target : null;
            const input = Boolean(target?.closest("input,textarea,[contenteditable='true']"));
            const modifier = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
            if (modifier && key === "s") { event.preventDefault(); event.stopImmediatePropagation(); if (!localEdit) save(); return; }
            if (key === "escape") {
                if (localEdit && Array.from(document.querySelectorAll('[data-canvas-model-picker-menu], [data-canvas-settings-popover="image"]')).some(element => element.getClientRects().length > 0)) return;
                event.preventDefault(); event.stopImmediatePropagation();
                if (editor.draftText) editor.finishText(); else requestClose();
                return;
            }
            if (interactionBlocked) { if (modifier && (key === "z" || key === "y")) { event.preventDefault(); event.stopImmediatePropagation(); } return; }
            if (modifier && (key === "z" || key === "y")) {
                event.preventDefault(); event.stopImmediatePropagation(); editor.step(key === "y" || event.shiftKey ? "redo" : "undo");
            } else if (!input && (key === "delete" || key === "backspace") && editor.selectedId) {
                event.preventDefault(); event.stopImmediatePropagation(); editor.deleteText();
            }
        };
        window.addEventListener("keydown", handle, true); return () => window.removeEventListener("keydown", handle, true);
    });

    const textItems = editor.draftText && !editor.document.texts.some(item => item.id === editor.draftText?.id) ? [...editor.document.texts, editor.draftText] : editor.document.texts;
    return <>
        {presentation.flight}
        <Modal open title={null} footer={null} closable={false} keyboard={false} mask={{ closable: false }} centered width="min(1440px, calc(100vw - 32px))" transitionName="" maskTransitionName=""
            onCancel={requestClose} styles={{ container: { ...presentation.panelStyle, padding: 0, overflow: "hidden", background: theme.node.panel }, body: { padding: 0 } }}>
            <section className={styles.editor} data-image-editor-entering={presentation.entering || presentation.closing} style={variables} data-canvas-shortcuts-ignore data-annotation-editor aria-label={localEdit ? "局部编辑" : "图片标注"}>
                <header className={styles.header}>
                    <Button type="text" icon={<ArrowLeft size={17} />} onClick={requestClose}>返回画布</Button>
                    <div className={styles.heading}><PenLine size={17} /><strong>{localEdit ? "局部编辑" : "图片标注"}</strong><span>{title || "图片"}</span></div>
                    <div className={styles.actions}>
                        {!localEdit && <Button type="text" icon={<Save size={16} />} loading={busy} disabled={exportBlocked || !editor.hasContent} onClick={save}>保存标注</Button>}
                    </div>
                </header>
                <div className={styles.properties}>
                    <div className={styles.colors} aria-label="标注颜色">
                        {colors.map(value => <button key={value} type="button" className={styles.color} style={{ background: value }} aria-label={`颜色 ${value}`} aria-pressed={editor.color === value} disabled={blocked || editor.tool === "eraser"} onClick={() => changeColor(value)} />)}
                        <label className={styles.customColor} title="自定义颜色"><input type="color" aria-label="自定义标注颜色" value={editor.color} disabled={blocked || editor.tool === "eraser"} onChange={event => changeColor(event.target.value)} /><span>自定义</span></label>
                    </div>
                    <div className={styles.size}><span>{isText ? "字号" : editor.tool === "number" ? "大小" : "粗细"}</span><Slider min={isText ? 12 : 2} max={maxSize} value={activeSize} disabled={blocked} onChange={changeSize} onChangeComplete={value => { if (isText) editor.changeTextStyle({ size: value }); }} /><span className={styles.sizeValue}>{activeSize} px</span></div>
                    <div className={styles.actions}>
                        <Tooltip title="撤销 Ctrl+Z"><Button type="text" aria-label="撤销标注" icon={<Undo2 size={17} />} disabled={interactionBlocked || (!editor.history.canUndo && !editor.draftText)} onClick={() => editor.step("undo")} /></Tooltip>
                        <Tooltip title="重做 Ctrl+Shift+Z"><Button type="text" aria-label="重做标注" icon={<Redo2 size={17} />} disabled={interactionBlocked || !editor.history.canRedo} onClick={() => editor.step("redo")} /></Tooltip>
                    </div>
                    <span className={styles.hint}>{editor.tool === "number" ? `下一个编号 ${editor.document.nextNumber}` : tools.find(item => item.id === editor.tool)?.help}</span>
                    <Button type="text" size="small" icon={<Trash2 size={15} />} disabled={blocked || (!editor.hasContent && !selectedText)} onClick={() => selectedText || editor.draftText ? editor.deleteText() : editor.clear()}>{selectedText || editor.draftText ? "删除文字" : "清空"}</Button>
                </div>
                {invalidReason || submitState.error ? <Alert className={styles.alert} type="error" showIcon title={invalidReason || submitState.error} /> : null}
                <div className={styles.workspace}>
                    <nav className={styles.tools} aria-label="标注工具">{tools.map(item => <button key={item.id} type="button" aria-label={item.label} aria-pressed={editor.tool === item.id} disabled={blocked} onClick={() => editor.selectTool(item.id)}><item.icon size={20} /><span>{item.label}</span></button>)}</nav>
                    <div ref={viewport.viewportRef} {...viewport.panHandlers} className={`${styles.viewport} ${viewport.scrollClassName}`} style={{ cursor: viewport.isPanning ? "grabbing" : viewport.spacePressed ? "grab" : undefined }}>
                        <div style={viewport.contentStyle} className={styles.surface}>
                            <div ref={viewport.stageRef} style={viewport.stageStyle} className={styles.stage}>
                                <div className={styles.media}>{presentation.media}</div>
                                <canvas ref={editor.canvasRef} data-annotation-paint onPointerDown={editor.start} onPointerMove={editor.move} onPointerUp={editor.stop} onPointerCancel={editor.cancelGesture} onPointerLeave={editor.hideCursor} style={{ cursor: viewport.spacePressed ? "grab" : editor.tool === "text" ? "text" : "crosshair", pointerEvents: blocked ? "none" : undefined }} />
                                <canvas ref={editor.shapeRef} className={styles.shape} />
                                {textItems.map(stored => {
                                    const item = editor.draftText?.id === stored.id ? editor.draftText : stored;
                                    const editing = editor.draftText?.id === stored.id && !editor.isDraggingText();
                                    const textStyle = { left: item.x * scale, top: item.y * scale, fontSize: item.size * scale, lineHeight: "1.25", color: item.color, maxWidth: Math.max(40, (image?.width || 0) * scale - item.x * scale) };
                                    return editing ? <textarea key={item.id} ref={textRef} className={styles.textInput} aria-label="标注文字" style={textStyle} value={item.value} rows={Math.max(1, item.value.split("\n").length)} placeholder="输入文字" disabled={blocked} onChange={event => editor.updateDraft({ ...item, value: event.target.value })} onBlur={() => editor.finishText()} onPointerDown={event => event.stopPropagation()} />
                                        : <button key={item.id} type="button" className={styles.text} style={textStyle} data-selected={editor.selectedId === item.id} disabled={blocked} onPointerDown={event => editor.startTextDrag(event, item)} onPointerMove={editor.moveTextDrag} onPointerUp={editor.stopTextDrag} onPointerCancel={editor.cancelGesture} onDoubleClick={() => editor.editText(item)}>{item.value}</button>;
                                })}
                                <div ref={editor.cursorRef} className={styles.cursor} style={{ background: editor.tool === "number" ? editor.color : undefined, color: editor.tool === "number" ? numberTextColor(editor.color) : theme.node.text }}>{editor.tool === "number" ? editor.document.nextNumber : ""}</div>
                            </div>
                        </div>
                    </div>
                    {localEdit && editor.document.config && <LocalImageEditSettings
                        config={editor.document.config} prompt={editor.document.prompt} busy={busy} submitAction={submitAction} disabled={interactionBlocked} exportReady={!exportBlocked} importReady={Boolean(image)} hasContent={editor.hasContent}
                        onPromptChange={prompt => editor.commit({ ...editor.finishText(), prompt }, "prompt")}
                        onPromptBlur={() => editor.history.endGroup()}
                        onConfigChange={config => editor.commit({ ...editor.finishText(), config })}
                        onImport={importToCanvas} onGenerate={save} />}
                </div>
                <footer className={styles.footer}><span>{!presentation.ready && !presentation.error ? (busy ? "正在保存编辑内容 · " : "原图加载中，可先编辑并提交 · ") : ""}{localEdit ? "标记修改区域 · 原图保留" : "原图保留 · 保存为新图片"}<span className={styles.desktopHint}>　按住空格拖动画面</span></span><div><Button type="text" aria-label="缩小标注图片" icon={<ZoomOut size={16} />} disabled={blocked || !viewport.canZoomOut} onClick={viewport.zoomOut} /><span>{Math.round(scale * 100)}%</span><Button type="text" aria-label="放大标注图片" icon={<ZoomIn size={16} />} disabled={blocked || !viewport.canZoomIn} onClick={viewport.zoomIn} /><Button type="text" icon={<Maximize size={15} />} disabled={blocked} onClick={viewport.resetZoom}>适应窗口</Button></div></footer>
            </section>
        </Modal>
        <Modal open={leaveOpen} title={localEdit ? "局部编辑尚未提交" : "标注尚未保存"} onCancel={() => setLeaveOpen(false)} keyboard footer={<><Button onClick={() => setLeaveOpen(false)}>继续编辑</Button><Button danger onClick={submitState.cancel}>{busy ? "取消保存并退出" : "放弃修改"}</Button>{!localEdit && <Button disabled={exportBlocked || !editor.hasContent} onClick={save}>保存并退出</Button>}</>}><p>{busy ? "保存正在进行。退出会取消本次操作；已经保存的结果可能保留在历史记录中。" : (localEdit ? "退出会放弃当前修改；生成后会在画布中保留任务和结果。" : "保存后会在原图旁创建一张标注图片。")}</p></Modal>
    </>;
}
