import { AssistantModelPicker, type CanvasAssistantModel } from './assistant-model-picker';
export type { CanvasAssistantModel } from './assistant-model-picker';
import type { AgentCanvas } from './agent-canvas-versions';
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { assistantFileAccept } from "./assistant-documents";
import { AssistantDocumentCards } from "./assistant-document-cards";
import { AssistantQuestion } from './assistant-question';
import { useCanvasReferenceUrls } from "../canvas/use-canvas-reference-urls";
import { memo, useCallback, useEffect, useId, useRef, useState, type CSSProperties, type SyntheticEvent } from "react";
import { CanvasImageReferenceItem } from "../canvas/canvas-image-reference-item";
import { ChevronDown, Copy, Loader2, PanelsTopLeft, RotateCcw, Play, Send, Sparkles, Square, Upload, X } from "lucide-react";
import { AssistantReply } from "./assistant-reply";
import {AssistantExecutionDetails} from './assistant-execution';
import { AssistantHistory } from "./assistant-history";
import type { AssistantImage, AssistantMessage } from "./assistant-messages";
import type { CanvasAssistantController } from "./use-canvas-assistant";
import { useAssistantLayout } from "./use-assistant-layout";
import { isPlainEnterKey } from "@/lib/keyboard-event";
import { useCopyText } from "@/hooks/use-copy-text";
import "./assistant-legacy.css";
import styles from "./assistant.module.css";
import { AssistantReferenceStrip } from "./assistant-reference-strip";
import { AssistantMessageMedia } from './assistant-message-media';
import { AgentControls, AgentUsageButton } from './agent-controls';
import { AgentTasks } from './agent-tasks';
import { AssistantResultFooter } from './assistant-result-footer';
import { useAgentTasks, taskComposerAction } from './use-agent-tasks';

const blocked = Object.fromEntries(["onPointerDown", "onMouseDown", "onDoubleClick", "onWheel", "onTouchStart", "onTouchMove", "onKeyDown", "onKeyUp", "onContextMenu"].map((key) => [key, (event: SyntheticEvent) => event.stopPropagation()])) as Record<
    string,
    (event: SyntheticEvent) => void
>;

// Preserve the legacy history layout; conversation appearance follows the canvas theme.
// Conversation ownership, image conversion and network requests remain in the existing controller.
export function CanvasAssistantView({ assistant, models, error, refreshModels, canvas, picking, onPickingChange, onFocusNode }: { assistant: CanvasAssistantController; models: CanvasAssistantModel[]; error?: string; refreshModels?: () => Promise<void>; canvas?: AgentCanvas; picking: boolean; onPickingChange: (active: boolean) => void; onFocusNode: (id: string, panelWidth?: number) => void }) {
    const { open, setOpen, messages, attachments, prompt, setPrompt, send, stop, addFiles, removeAttachment, model, setModel, busy, preparingImages, readOnly } = assistant;
    const layout = useAssistantLayout(open);
    const [modeOpen, setModeOpen] = useState(false);
    const director = assistant.active?.mode === "director";
    const scrollRef = useRef<HTMLDivElement>(null);
    const textRef = useRef<HTMLTextAreaElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const scrollPositions = useRef(new Map<string, number>());
    const promptFontSize = useCanvasPreferencesStore(state => state.promptFontSize);
    const bodyFontSize = useCanvasPreferencesStore(state => state.bodyFontSize);
    const followBottom = useRef(true);
    const stopFollowing=useCallback(()=>{followBottom.current=false;},[]);
    const displayedId = assistant.active?.id || "";
    const current = models.find((item) => item.id === model);
    const modelDisabled = busy || assistant.awaitingReply || !models.length;
    const tasks=useAgentTasks({canvas,projectId:assistant.cloudProjectId,threadId:assistant.active?.id,open,busy:busy||assistant.submitting,activityKey: `${messages.length}:${assistant.cloudRuns.map(run=>`${run.id}:${run.status}`).join(",")}`,readOnly});
    const currentTask=tasks.tasks[0];
    const focusResult = useCallback((id: string) => {
        const narrow = window.innerWidth < layout.width + 300;
        if (narrow) setOpen(false);
        onFocusNode(id, narrow ? 0 : layout.width + 6);
    }, [layout.width, setOpen, onFocusNode]);
    const hasDraft=!!(prompt.trim()||attachments.length||assistant.documents.length||assistant.canvasReferences.length);
    const taskAction=taskComposerAction(currentTask,hasDraft);
    const resultUnconfirmed=assistant.cloudRuns.some(run=>run.status==='unknown');
    const showStop=assistant.submitting || (!resultUnconfirmed && (!assistant.cloudSynced || !assistant.awaitingReply) && (taskAction === "stop" || (busy && !(taskAction === "resume" && (currentTask?.pausedCheckpoint || currentTask?.id === assistant.activeCloudRunId)))));
    const canSend = !canvas?.blocked() && (assistant.awaitingReply || taskAction === "send") && (!busy || assistant.cloudSynced) && !preparingImages && !readOnly && !assistant.loadingThread && (assistant.awaitingReply || (Boolean(current && !current.disabled) && (Boolean(prompt.trim()) || attachments.length > 0 || assistant.documents.length > 0 || assistant.canvasReferences.some(item => item.kind === "image" || item.kind === "text" || (assistant.cloudSynced && !item.file)))));
    useEffect(() => {
        const node = scrollRef.current;
        if (node) {
            node.scrollTop = scrollPositions.current.get(displayedId) ?? node.scrollHeight;
            followBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }
    }, [displayedId, open]);
    useEffect(() => {
        const node = scrollRef.current;
        if (node && followBottom.current) node.scrollTop = node.scrollHeight;
    }, [messages.length, busy, bodyFontSize]);
    useEffect(() => {
        const node = scrollRef.current;
        if (!node || !open) return;
        // Markdown can finish rendering after the parent reply update.
        // Follow visible content changes only while the reader remains at the bottom.
        const observer = new MutationObserver(() => {
            if (followBottom.current) node.scrollTop = node.scrollHeight;
        });
        observer.observe(node, { childList: true, subtree: true, characterData: true });
        return () => observer.disconnect();
    }, [displayedId, open]);
    useEffect(() => {
        const node = textRef.current;
        if (!node) return;
        node.style.height = "auto";
        node.style.height = `${Math.min(node.scrollHeight, 233)}px`;
        node.style.overflowY = node.scrollHeight > 233 ? "auto" : "hidden";
    }, [prompt, open, displayedId, promptFontSize]);
    return (
        <div style={{ "--chat-sidebar-width": `${layout.sidebarWidth}px` } as CSSProperties}>
                <div ref={layout.shellRef} role="dialog" aria-label="图片智能体" data-canvas-shortcuts-ignore {...blocked} className="llm-chat-shell absolute top-0 right-0 bottom-0 flex nodrag nopan nowheel" style={{ width: layout.width + 6, maxWidth: "100%" }}>
                    <div role="separator" aria-label="调整对话面板宽度" aria-orientation="vertical" tabIndex={0} className="llm-chat-resize-rail w-1.5 shrink-0 cursor-col-resize" {...layout.resize("panel")} />
                    <div className={`llm-chat-panel flex flex-1 border-l border-gray-700 shadow-2xl h-full overflow-hidden ${!layout.historyOpen ? "llm-chat-panel--history-collapsed" : ""}`}>
                        <>
                            <AssistantHistory
                                assistant={assistant}
                                hidden={!layout.historyOpen}
                                onSelect={() => {
                                    if (window.innerWidth <= 600) layout.setHistoryOpen(false);
                                }}
                            />
                            <div
                                role="separator"
                                aria-label="调整对话列表宽度"
                                aria-orientation="vertical"
                                aria-hidden={!layout.historyOpen}
                                tabIndex={layout.historyOpen ? 0 : -1}
                                className="llm-chat-inner-resize w-1 shrink-0 cursor-col-resize"
                                {...layout.resize("history")}
                            />
                        </>
                        <div className="llm-chat-main flex flex-col flex-1 min-w-0">
                            <header className="llm-chat-header flex items-center justify-between px-4 py-3 border-b border-gray-800 shrink-0">
                                <div className="llm-chat-header__left flex items-center gap-2 min-w-0">
                                    <AgentUsageButton/>
                                    <button
                                        type="button"
                                        className="llm-chat-history-toggle"
                                        data-collapsed={!layout.historyOpen}
                                        title={layout.historyOpen ? "隐藏对话记录" : "显示对话记录"}
                                        aria-expanded={layout.historyOpen}
                                        onClick={() => layout.setHistoryOpen(!layout.historyOpen)}
                                    >
                                        <PanelsTopLeft size={16} />
                                    </button>
                                    <span className="llm-chat-header__title text-sm font-medium shrink-0">AI助手</span>
                                    <span className="llm-chat-header__thread text-[10px] truncate">
                                        {assistant.previewId ? "回收站预览：" : ""}
                                        {assistant.active?.title || "新对话"}
                                    </span>
                                </div>
                                <button type="button" className="llm-chat-close-button p-2 -m-2 text-gray-400 hover:text-white transition-colors" aria-label="关闭" onClick={() => setOpen(false)}>
                                    <X size={24} strokeWidth={2.4} />
                                </button>
                            </header>
                            <div
                                ref={scrollRef}
                                className={`llm-chat-messages flex-1 overflow-y-auto p-3 space-y-3 min-h-0 ${!messages.length && !busy ? styles.emptyMessages : ""}`}
                                onScroll={(event) => {
                                    const node = event.currentTarget;
                                    scrollPositions.current.set(displayedId, node.scrollTop);
                                    followBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
                                }}
                            >
                                {!messages.length && !busy && (
                                    <div className={styles.welcome}>
                                        <Sparkles size={30} strokeWidth={1.3} aria-hidden="true" />
                                        <h2>{director ? "把剧本，变成可执行的视频提示词" : "今天想创作什么？"}</h2>
                                        {assistant.history.threads.some(thread=>thread.deletedAt===null)&&<button className="hover:underline" onClick={()=>layout.setHistoryOpen(true)}>查看已有对话记录</button>}
                                        <p>
                                            {director ? <>上传剧本，或粘贴一个片段，告诉我准备使用哪个视频模型。<br />我会帮你梳理人物与场景、安排镜头与节奏。</> : <>加入图片、剧本，或写下你的想法。<br />一起探索画面、风格与提示词。</>}
                                        </p>
                                        {director && <><p className={styles.directorHelp}>如果已经有人物、场景或道具资产图，可以一起上传，并说明资产之间的关系、身份和用途。我会按照图片顺序建立对应引用，让提示词中的人物、场景与图片对得上。</p><div className={styles.quickActions}>
                                            <button onClick={() => fileRef.current?.click()}>上传剧本开始</button>
                                            <button onClick={() => setPrompt("请把下面这一场写成视频分镜提示词：\n")}>把这一场写成提示词</button>
                                            <button onClick={() => setPrompt("请帮我修改以下视频提示词，修改要求是：\n")}>修改已有提示词</button>
                                        </div></>}
                                    </div>
                                )}
                                {assistant.hasEarlier&&<button className="text-xs underline" onClick={()=>void assistant.loadEarlier()}>加载更早的消息</button>}
                                {assistant.loadingThread&&<p className="text-xs">正在读取对话…</p>}
                                <AgentTasks controller={tasks} readOnly={readOnly} messages={messages} onFocus={id=>onFocusNode(id,layout.width)} renderConversation={cards => <>{messages.map((item) => (
                                    <div key={item.id}>
                                        <MessageRow item={item} scope={assistant.mediaScope} onToggleUserText={stopFollowing} projectId={assistant.cloudProjectId} onFocus={focusResult} />
                                        {item.failure&&<><AssistantExecutionDetails execution={item.execution}/><div className={styles.error} data-message-failure><span>{item.failure}</span><div className={styles.failureActions}><button disabled={readOnly||busy||assistant.awaitingReply} onClick={()=>assistant.editFailed(item)}>重新编辑</button><button disabled={readOnly||busy||assistant.awaitingReply} onClick={()=>void assistant.retryFailed(item)}>重试</button></div></div></>}
                                        {cards.get(item.id)}
                                        {item.failure && <AssistantResultFooter item={item} projectId={assistant.cloudProjectId} onFocus={focusResult} />}
                                    </div>
                                ))}</>} />
                                {busy && !assistant.loadFailed && (!assistant.progress||assistant.preparingOriginals) && (
                                    <div className="flex items-start" aria-live="polite">
                                        <div className={styles.loading}>
                                            <Loader2 size={11} className="animate-spin" />
                                            {assistant.ready ? (assistant.preparingOriginals ? "正在准备图片…" : "思考中...") : "正在读取对话…"}
                                        </div>
                                    </div>
                                )}
                                {assistant.progress&&!assistant.preparingOriginals&&<div><AssistantExecutionDetails progress={assistant.progress}/>{assistant.progress.text&&<div className={styles.assistantMessage} data-streaming-reply><AssistantReply item={{id:'streaming',role:'assistant',text:assistant.progress.text}} streaming/></div>}</div>}
                            </div>
                            {assistant.questionRun&&!assistant.questionRun.question?.toolCallId.startsWith('pause-')&&!readOnly&&<AssistantQuestion key={assistant.questionRun.id} run={assistant.questionRun} onAnswer={assistant.answerQuestion} onSkip={assistant.skipQuestion}/>}
                            <div className="max-h-[20vh] shrink-0 overflow-y-auto">{assistant.cloudRuns.filter((run,index)=>['steering','unknown'].includes(run.status) || (run.status==='queued' && assistant.cloudRuns.slice(0,index).some(other=>['queued','running','waiting','unknown'].includes(other.status)))).map(run=><div key={run.id} className="mx-3 my-1 rounded border border-current/20 p-2 text-xs" data-assistant-queue>
                                <span>{run.status==='unknown'?'上次调用正在自动收尾，可以继续发送消息':run.status==='steering'?'将在下一步补充给智能体':assistant.cloudRuns.some(other=>other.id!==run.id&&['running','waiting','unknown'].includes(other.status))?'等待上一条完成':'正在启动'}：{run.text}</span>
                                {run.status!=='unknown'&&!readOnly&&<div className="flex gap-3 mt-1"><button onClick={()=>void assistant.changeQueuedRun(run.id,'cancel')}>取消排队</button>{busy&&run.status==='queued'&&<button onClick={()=>void assistant.changeQueuedRun(run.id,'steer')}>现在补充给智能体</button>}</div>}
                            </div>)}</div>
                            {assistant.migrationError && <div role="alert" className={styles.error}>{assistant.migrationError}<button onClick={assistant.retryMigration}>重试旧记录同步</button></div>}
                            {error && (
                                <div role="alert" className={styles.error}>
                                    {error}
                                    {assistant.cloudSynced&&assistant.cloudReadError&&!assistant.storageError&&<button onClick={assistant.retryCloudRead}>重新连接</button>}
                                    {assistant.cloudSynced&&assistant.storageError&&!assistant.loadFailed&&<button onClick={assistant.retryLoad}>重试云同步</button>}
                                    {assistant.cloudSynced&&assistant.storageError&&<button onClick={()=>void assistant.readCloudDirectory()}>保留备份并读取云端</button>}
                                </div>
                            )}
                            {readOnly ? (
                                <div className={styles.readOnly}>
                                    {assistant.loadFailed ? (
                                        <>
                                            <button onClick={assistant.retryLoad}>重新读取记录</button>
                                            {assistant.canRecoverHistory&&<button onClick={() => void assistant.recoverHistory()}>保留备份并开始新对话</button>}
                                        </>
                                    ) : assistant.previewId && assistant.active ? (
                                        <>
                                            <span>回收站中的对话仅供预览</span>
                                            <button onClick={() => assistant.restore(assistant.active!.id)}>
                                                <RotateCcw size={14} />
                                                恢复对话
                                            </button>
                                        </>
                                    ) : (
                                        <button disabled={!assistant.ready} onClick={() => assistant.newChat()}>
                                            {assistant.ready ? '开始新对话' : '正在读取对话…'}
                                        </button>
                                    )}
                                </div>
                            ) : (
                                <div className="llm-chat-composer p-3 border-t border-gray-800 shrink-0" onDragOver={event => { event.preventDefault(); event.stopPropagation(); }} onDrop={event => { event.preventDefault(); event.stopPropagation(); if (!busy && !preparingImages && !assistant.awaitingReply) addFiles(Array.from(event.dataTransfer.files)); }}>
                                    <div className={`llm-chat-composer__field ${styles.composerField} ${attachments.length ? "has-image-attachments" : ""}`}>
                                        {open && <AssistantReferenceStrip references={assistant.canvasReferences} scope={assistant.mediaScope} picking={picking} disabled={readOnly || assistant.awaitingReply || preparingImages || (busy && !assistant.cloudSynced)}
                                            hasUploads={!!(assistant.canvasReferences.length || attachments.length || assistant.documents.length)} onPick={() => onPickingChange(true)} onFocus={id => { const narrow = window.innerWidth < layout.width + 300; if (narrow) setOpen(false); onFocusNode(id, narrow ? 0 : layout.width + 6); }} onRemove={assistant.removeCanvasReference} onClear={assistant.clearUploads} />}
                                        <AssistantDocumentCards documents={assistant.documents} remove={assistant.awaitingReply ? undefined : assistant.removeDocument} retry={assistant.awaitingReply ? undefined : assistant.retryDocument} />
                                        {preparingImages && <span className={styles.documentPreparing}>正在准备附件…</span>}
                                        <ImageAttachments scope={assistant.mediaScope} images={attachments} onRemove={assistant.awaitingReply ? undefined : removeAttachment} composer />
                                        <div className="prompt-reference-editor prompt-reference-editor--chat-composer">
                                            <textarea
                                                ref={textRef}
                                                rows={2}
                                                className="llm-chat-composer__input w-full px-3 text-xs focus:outline-none"
                                                aria-label="向图片智能体输入"
                                                placeholder={director ? "上传或粘贴剧本，告诉我想制作哪一场、使用哪个视频模型…" : "说出你的点子、情绪、人物或修改意图..."}
                                                value={prompt}
                                                disabled={(busy && !assistant.cloudSynced) || assistant.awaitingReply}
                                                onChange={(event) => setPrompt(event.target.value)}
                                                onBlur={assistant.flushDraft}
                                                onKeyDown={(event) => {
                                                    if (event.nativeEvent.isComposing) return;
                                                    if (event.key === "Backspace" && !prompt && attachments.length) {
                                                        event.preventDefault();
                                                        removeAttachment(attachments[attachments.length - 1].id);
                                                    }
                                                    if (isPlainEnterKey(event)) {
                                                        event.preventDefault();
                                                        if (canSend && !canvas?.blocked()) send();
                                                    }
                                                }}
                                            />
                                        </div>
                                        <input
                                            ref={fileRef}
                                            hidden
                                            type="file"
                                            accept={assistantFileAccept}
                                            multiple
                                            onChange={(event) => {
                                                addFiles(Array.from(event.target.files || []));
                                                event.target.value = "";
                                            }}
                                        />
                                        <div className={styles.composerToolbar}>
                                        <button type="button" className="llm-chat-composer__upload" aria-label="上传图片、音频或剧本" title="上传图片、音频或剧本" disabled={busy || preparingImages || assistant.awaitingReply} onClick={() => fileRef.current?.click()}>
                                            <Upload size={16} />
                                        </button>
                                        <div className={styles.modePicker}>
                                            <button type="button" aria-expanded={modeOpen} disabled={busy || assistant.awaitingReply || preparingImages} onClick={() => setModeOpen(!modeOpen)}>{director ? "导演执行" : "全能创作"} <ChevronDown size={12} /></button>
                                            {modeOpen && <><button className={styles.modeDismiss} aria-label="关闭模式菜单" onClick={() => setModeOpen(false)} /><div className={styles.modeMenu} role="menu">
                                                {([['general', '全能创作'], ['director', '导演执行']] as const).map(([mode, label]) => <button role="menuitemradio" aria-checked={(assistant.active?.mode || "general") === mode} key={mode} onClick={() => { assistant.newChat(null, mode); setModeOpen(false); }}>{label}</button>)}
                                            </div></>}
                                        </div>
                                        <AgentControls key={displayedId} projectId={assistant.cloudProjectId} value={assistant.active?.generation||{mode:'manual'}} onChange={assistant.setGeneration} disabled={busy||assistant.awaitingReply||preparingImages||readOnly}/>
                                        <div className="llm-chat-composer__actions">
                                            <AssistantModelPicker models={models} model={model} effort={assistant.active?.reasoningEffort??undefined} rememberedEfforts={assistant.rememberedEfforts} disabled={modelDisabled} scope={`${displayedId}:${open}`} onChange={setModel} onOpen={refreshModels}/>
                                            {showStop ? (
                                                <button type="button" className="llm-chat-composer__stop" aria-label="停止" title="停止" disabled={!!tasks.working && tasks.adoption?.status !== "saving"} onClick={()=>assistant.submitting?assistant.pauseSubmission():taskAction==="stop"&&currentTask?void tasks.act({action:"pause",taskId:currentTask.id}):assistant.cloudSynced?void tasks.pauseRunning():stop()}>
                                                    <Square size={14} fill="currentColor" />
                                                </button>
                                            ) : taskAction === "resume" && currentTask && !assistant.awaitingReply ? (
                                                <button type="button" className="llm-chat-composer__send p-1 rounded-full text-blue-400" aria-label="继续任务" title="继续任务" disabled={!!tasks.working||preparingImages} onClick={()=>void tasks.act({action:"continue",taskId:currentTask.id})}><Play size={16}/></button>
                                            ) : (
                                                <button type="button" className="llm-chat-composer__send p-1 rounded-full text-blue-400 disabled:text-gray-600" aria-label={assistant.awaitingReply ? assistant.resumeLabel : "发送"} title={assistant.awaitingReply ? assistant.resumeLabel : "发送"} disabled={!canSend} onClick={() => { if (!canvas?.blocked()) send(); }}>
                                                    <Send size={16} />
                                                </button>
                                            )}
                                        </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                            <span className="sr-only" role="status">
                                {assistant.storageError ? "保存状态异常，请查看上方提示" : assistant.saving ? "正在保存…" : assistant.cloudSynced ? "对话已保存到云端" : "对话保存在本机"}
                            </span>
                        </div>
                    </div>
                </div>
        </div>
    );
}

function ImageAttachments({ images, scope, composer = false, onRemove, onFocus }: { images: AssistantImage[]; scope: string; composer?: boolean; onRemove?: (id: string) => void; onFocus?: (nodeId: string) => void }) {
    const previews = useCanvasReferenceUrls(images.filter(image => image.source).map(image => ({ id: image.id, kind: "image", storageKey: image.source!.storageKey, previewKey: image.source!.previewKey, previewUrl: image.source!.url })), scope);
    if (!images.length) return null;
    return (
        <div className={`flex flex-wrap gap-2 ${composer ? "px-3 pt-3 pb-1" : "mb-2"}`} aria-label={`${images.length} 张图片`}>
            {images.map((image) => (
                <CanvasImageReferenceItem key={image.id} url={image.source ? previews.get(image.id) : image.url} name={image.name}
                    nodeId={image.canvasSource?.nodeId} actionLabel={onFocus && image.canvasSource?.nodeId ? `定位素材 ${image.name}` : undefined}
                    onInsert={onFocus && image.canvasSource?.nodeId ? () => onFocus(image.canvasSource!.nodeId) : undefined}
                    onRemove={onRemove ? () => onRemove(image.id) : undefined} />
            ))}
        </div>
    );
}

const MessageRow=memo(function MessageRow({ item, scope, onToggleUserText, projectId, onFocus }: { item: AssistantMessage; scope: string; onToggleUserText: () => void; projectId?: string; onFocus: (id: string) => void }) {
    const copy = useCopyText();
    const isUser = item.role === "user";
    const textId = useId();
    const textRef = useRef<HTMLDivElement>(null);
    const bubbleRef = useRef<HTMLDivElement>(null);
    const [expanded, setExpanded] = useState(false);
    const [overflowing, setOverflowing] = useState(false);
    useEffect(() => {
        const text = textRef.current;
        if (!text || expanded) return;
        const measure = () => setOverflowing(text.scrollHeight > text.clientHeight + 1);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(text);
        return () => observer.disconnect();
    }, [item.text, expanded]);
    return (
        <div className={isUser ? styles.userMessage : styles.assistantMessage} data-message-role={item.role}>
            {isUser ? (
                <div ref={bubbleRef} className={styles.userBubble}>
                    <AssistantDocumentCards documents={item.documents || []} />
                    <ImageAttachments scope={scope} images={item.images || []} onFocus={onFocus} />
                    {!!item.media?.length && <AssistantMessageMedia media={item.media} scope={scope} projectId={projectId} onFocus={onFocus} />}
                    <div id={textId} ref={textRef} className={styles.userText} data-user-message-text data-expanded={expanded} data-collapsed={overflowing && !expanded}>{item.text}</div>
                    {overflowing && <button type="button" className={styles.expandUserText} aria-expanded={expanded} aria-controls={textId} onClick={() => {
                        onToggleUserText();
                        setExpanded(!expanded);
                        if (expanded) requestAnimationFrame(() => bubbleRef.current?.scrollIntoView({ block: "nearest" }));
                    }}>{expanded ? "收起" : "显示更多"}<ChevronDown size={14} aria-hidden="true" style={{ transform: expanded ? "rotate(180deg)" : undefined }} /></button>}
                </div>
            ) : (
                <>
                    <AssistantExecutionDetails execution={item.execution}/>
                    <AssistantReply item={item} />
                    <AssistantResultFooter item={item} projectId={projectId} onFocus={onFocus} />
                    <button type="button" className={styles.copyReply} onClick={() => copy(item.text)}>
                        <Copy size={12} />
                        复制
                    </button>
                </>
            )}
        </div>
    );
});
