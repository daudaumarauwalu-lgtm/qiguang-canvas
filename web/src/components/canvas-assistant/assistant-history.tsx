// Layout and markup ported from 智能体开发@d097d6b7 ChatHistorySidebar.
// Only persistence and canvas integration use the new assistant controller.
import { useState, useRef, useEffect, type MouseEvent, type KeyboardEvent } from "react";
import { Check, ChevronRight, CircleHelp, Folder, FolderPlus, MessageCircle, Pencil, Pin, Plus, RotateCcw, Trash2 } from "lucide-react";
import { TRASH_RETENTION, folderDescendants, type ConversationFolder, type Conversation } from "./assistant-conversations";
import type { CanvasAssistantController } from "./use-canvas-assistant";

export function AssistantHistory({ assistant, onSelect, hidden }: { assistant: CanvasAssistantController; onSelect: () => void; hidden: boolean }) {
    const { history, dispatch } = assistant;
    const threads = history.threads.filter((t) => t.deletedAt === null);
    const trashThreads = history.threads.filter((t) => t.deletedAt !== null);
    const boxes = history.folders.filter(f => f.deletedAt == null);
    const [boxParent, setBoxParent] = useState<string | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<ConversationFolder | null>(null);
    const boxInput = useRef<HTMLTextAreaElement>(null);
    const activeThreadId = assistant.previewId ? null : history.activeId;
    const pinnedThreadIds = new Set(threads.filter((t) => t.pinned).map((t) => t.id));
    const previewTrashThreadId = assistant.previewId;
    const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
    const [editingThreadTitle, onEditingThreadTitleChange] = useState("");
    const [newBoxName, onNewBoxNameChange] = useState("");
    const [showNewBoxInput, onShowNewBoxInputChange] = useState(false);
    const [trashOpen, onTrashOpenChange] = useState(false);
    const [dragging, setDragging] = useState<string | null>(null);
    useEffect(() => { const node = boxInput.current; if (node) { node.style.height = "auto"; node.style.height = `${Math.min(node.scrollHeight, 72)}px`; } }, [newBoxName, showNewBoxInput]);
    const startBox = (parent: string | null) => { setBoxParent(parent); onShowNewBoxInputChange(true); onNewBoxNameChange(""); };
    const onSwitchThread = (id: string) => {
        assistant.select(id);
        onSelect();
    };
    const onNewThread = (id?: string | null) => {
        assistant.newChat(id || undefined);
        onSelect();
    };
    const onDeleteThread = (thread: Conversation, event: MouseEvent) => {
        event.stopPropagation();
        assistant.trash(thread.id);
        onTrashOpenChange(true);
    };
    const onTogglePinned = (id: string, event: MouseEvent) => {
        event.stopPropagation();
        dispatch({ type: "pin", id });
    };
    const onStartRename = (thread: Conversation, event: MouseEvent) => {
        event.stopPropagation();
        setEditingThreadId(thread.id);
        onEditingThreadTitleChange(thread.title);
    };
    const onCommitRename = (thread: Conversation) => {
        if (editingThreadTitle.trim()) dispatch({ type: "patch", id: thread.id, patch: { title: editingThreadTitle.trim(), titleState: "manual" } });
        setEditingThreadId(null);
    };
    const onRenameKeyDown = (thread: Conversation, event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") onCommitRename(thread);
        if (event.key === "Escape") setEditingThreadId(null);
    };
    const onCreateBox = () => {
        if (!newBoxName.trim()) return;
        dispatch({ type: "folder-add", folder: { id: crypto.randomUUID(), name: newBoxName.trim(), collapsed: false, parentId: boxParent, kind: "box" } });
        onShowNewBoxInputChange(false);
    };
    const onDeleteBox = (id: string, event: MouseEvent) => {
        event.stopPropagation();
        setConfirmDelete(history.folders.find(f => f.id === id) || null);
    };
    const onToggleBox = (id: string) => dispatch({ type: "folder-toggle", id });
    const onPreviewTrashThread = (thread: Conversation) => {
        assistant.setPreviewId(thread.id);
        onSelect();
    };
    const onRestoreThread = (thread: Conversation, event: MouseEvent) => {
        event.stopPropagation();
        assistant.restore(thread.id);
    };
    const week = new Date();
    week.setHours(0, 0, 0, 0);
    week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
    const isThreadInThisWeek = (thread: Conversation) => thread.createdAt >= week.getTime();
    const formatThreadCreatedTime = (thread: Conversation) => `${new Date(thread.createdAt).getMonth() + 1}月${new Date(thread.createdAt).getDate()}号`;
    const formatTrashRemainingTime = (thread: Conversation) => `还剩${Math.max(0, Math.ceil((TRASH_RETENTION - (Date.now() - thread.deletedAt!)) / 86400000))}天`;
    const CHAT_TRASH_TOOLTIP_TEXT = "回收站对话记录仅保存3天";
    const pinnedThreads = threads.filter((thread) => !thread.folderId && pinnedThreadIds.has(thread.id));
    const folderThreads = (boxId: string) => threads.filter((thread) => thread.folderId === boxId).sort((a, b) => Number(b.pinned) - Number(a.pinned));
    const rootThreads = threads.filter((thread) => !thread.folderId && !pinnedThreadIds.has(thread.id));
    const thisWeekThreads = rootThreads.filter(isThreadInThisWeek);
    const olderThreads = rootThreads.filter((thread) => !isThreadInThisWeek(thread));

    const renderThreadItem = (thread: Conversation) => {
        const isActive = thread.id === activeThreadId;
        const isEditing = editingThreadId === thread.id;
        const isPinned = pinnedThreadIds.has(thread.id);
        return (
            <div
                key={thread.id}
                data-thread-id={thread.id}
                className={`llm-chat-thread-row group ${isActive ? "is-active" : ""}`}
                draggable={!editingThreadId}
                onDragStart={(event) => {
                    event.dataTransfer.setData("text/plain", thread.id);
                    setDragging(thread.id);
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(event) => {
                    if (dragging) event.preventDefault();
                }}
                onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (dragging) dispatch({ type: "reorder", id: dragging, target: thread.id, after: event.clientY > event.currentTarget.getBoundingClientRect().top + event.currentTarget.offsetHeight / 2 });
                    setDragging(null);
                }}
            >
                {isEditing ? (
                    <input
                        aria-label="对话名称"
                        value={editingThreadTitle}
                        onChange={(event) => onEditingThreadTitleChange(event.target.value)}
                        onKeyDown={(event) => onRenameKeyDown(thread, event)}
                        onBlur={() => onCommitRename(thread)}
                        onMouseDown={(event) => event.stopPropagation()}
                        className="llm-chat-thread-rename-input"
                        autoFocus
                    />
                ) : (
                    <button type="button" onClick={() => onSwitchThread(thread.id)} className="llm-chat-thread-row__main">
                        <MessageCircle size={10} />
                        <span className="llm-chat-thread-row__title">{thread.title}</span>
                    </button>
                )}
                <div className="llm-chat-thread-row__meta">
                    <div className="llm-chat-thread-row__actions" aria-label="对话操作">
                        <button
                            aria-pressed={isPinned}
                            type="button"
                            onClick={(event) => onTogglePinned(thread.id, event)}
                            title={isPinned ? "取消置顶" : "置顶对话"}
                            className={`llm-chat-thread-row__icon llm-chat-thread-row__pin ${isPinned ? "is-pinned" : ""}`}
                        >
                            <Pin size={10} />
                        </button>
                        <button type="button" onClick={(event) => onStartRename(thread, event)} title="重命名对话" className="llm-chat-thread-row__icon">
                            <Pencil size={10} />
                        </button>
                        <button type="button" onClick={(event) => onDeleteThread(thread, event)} title="删除对话" className="llm-chat-thread-row__icon llm-chat-thread-row__delete">
                            <Trash2 size={10} />
                        </button>
                    </div>
                    <span className="llm-chat-thread-row__time">{formatThreadCreatedTime(thread)}</span>
                </div>
            </div>
        );
    };

    const renderThreadSection = (label: string, sectionThreads: Conversation[]) =>
        sectionThreads.length > 0 && (
            <section className="llm-chat-thread-section">
                <div role="heading" aria-level={3} className="llm-chat-thread-section__title">
                    {label}
                </div>
                {sectionThreads.map(renderThreadItem)}
            </section>
        );

    const renderTrashThread = (thread: Conversation) => <div key={thread.id} className={`llm-chat-trash-row ${previewTrashThreadId === thread.id ? "is-active" : ""}`}>
        <button type="button" className="llm-chat-trash-row__preview" onClick={() => onPreviewTrashThread(thread)}>
            <span className="llm-chat-trash-row__title">{thread.title}</span><span className="llm-chat-trash-row__time">{formatTrashRemainingTime(thread)}</span>
        </button><button type="button" className="llm-chat-trash-row__restore" title="恢复对话" onClick={event => onRestoreThread(thread, event)}><RotateCcw size={11} /></button>
    </div>;
    const hasTrash = (box: ConversationFolder) => { const ids = folderDescendants(history, box.id); return history.folders.some(f => ids.has(f.id) && f.deletedAt != null) || trashThreads.some(t => t.folderId && ids.has(t.folderId)); };
    const renderBox = (box: ConversationFolder, trash: boolean): React.ReactNode => <div key={box.id} data-folder-id={box.id}
        onDragOver={event => { if (!trash && dragging) { event.preventDefault(); event.stopPropagation(); } }}
        onDrop={event => { if (!trash) { event.preventDefault(); event.stopPropagation(); if (dragging) dispatch({ type: "move", id: dragging, folderId: box.id }); setDragging(null); } }}>
        <div className="llm-chat-folder-heading group flex items-center">
            <button aria-expanded={!box.collapsed} onClick={() => onToggleBox(box.id)} className="flex items-center gap-1 flex-1 min-w-0 px-3 py-1.5 text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800/50 transition-colors">
                <ChevronRight size={10} className={box.collapsed ? "" : "rotate-90"} /><Folder size={11} /><span title={box.name} className="llm-chat-folder-name flex-1 text-left" style={{ whiteSpace: box.kind === "director" ? "nowrap" : "pre-wrap", overflowWrap: "anywhere" }}>{box.name}</span>
            </button>
            {trash ? box.deletedAt != null && <button title="恢复对话箱" className="p-1" onClick={() => dispatch({ type: "folder-restore", id: box.id })}><RotateCcw size={12} /></button> : <>
                <button title="新建对话" className="p-1" onClick={() => onNewThread(box.id)}><Plus size={12} /></button>
                {box.kind === "director" && <button title="新建对话箱" className="p-1" onClick={() => startBox(box.id)}><FolderPlus size={12} /></button>}
                <button title={box.kind === "director" ? "删除导演执行栏目" : "删除对话箱"} className="p-1" onClick={event => onDeleteBox(box.id, event)}><Trash2 size={12} /></button>
            </>}
        </div>
        {!box.collapsed && <div className="ml-3">
            {history.folders.filter(f => f.parentId === box.id && (trash ? hasTrash(f) : f.deletedAt == null)).map(f => renderBox(f, trash))}
            {(trash ? trashThreads.filter(t => t.folderId === box.id) : folderThreads(box.id)).map(trash ? renderTrashThread : renderThreadItem)}
        </div>}
    </div>;
    const deleteIds = confirmDelete ? folderDescendants(history, confirmDelete.id) : new Set<string>();
    return (
        <div role="complementary" aria-label="对话记录" aria-hidden={hidden} inert={hidden} className="llm-chat-sidebar llm-chat-sidebar--right flex flex-col border-r border-gray-800 shrink-0" style={{ width: "var(--chat-sidebar-width)" }}>
            <div className="llm-chat-sidebar__header flex items-center justify-between px-3 py-3 border-b border-gray-800 shrink-0">
                <span className="text-xs font-medium text-gray-400">对话记录</span>
                <div className="flex items-center gap-1">
                    <button onClick={() => onNewThread(null)} title="新建对话" className="p-1 text-gray-500 hover:text-gray-300 hover:bg-gray-800 rounded transition-colors">
                        <Plus size={14} />
                    </button>
                    <button
                        onClick={() => {
                            startBox(null);
                        }}
                        title="新建对话箱"
                        className="p-1 text-gray-500 hover:text-gray-300 hover:bg-gray-800 rounded transition-colors"
                    >
                        <FolderPlus size={14} />
                    </button>
                </div>
            </div>

            <div
                className="llm-chat-thread-list flex-1 overflow-y-auto min-h-0 py-1"
                onDragOver={(event) => {
                    if (dragging) event.preventDefault();
                }}
                onDrop={(event) => {
                    event.preventDefault();
                    if (dragging) dispatch({ type: "move", id: dragging, folderId: null });
                    setDragging(null);
                }}
            >
                {showNewBoxInput && (
                    <div className="px-2 py-1">
                        <div className="flex items-center gap-1">
                            <textarea
                                ref={boxInput}
                                rows={1}
                                aria-label="文件夹名称"
                                style={{ maxHeight: 72, lineHeight: "20px", overflowY: "auto", resize: "none", scrollbarWidth: "thin", scrollbarColor: "var(--agent-muted) transparent" }}
                                value={newBoxName}
                                onChange={(event) => onNewBoxNameChange(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.nativeEvent.isComposing) return;
                                    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onCreateBox(); }
                                    if (event.key === "Escape") onShowNewBoxInputChange(false);
                                }}
                                placeholder="箱子名称"
                                className="min-w-0 flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 focus:outline-none focus:border-blue-500"
                                autoFocus
                            />
                            <button title="确认创建对话箱" disabled={!newBoxName.trim()} onClick={onCreateBox} className="text-blue-400 hover:text-blue-300 p-0.5">
                                <Check size={14} />
                            </button>
                        </div>
                    </div>
                )}
                {renderThreadSection("置顶", pinnedThreads)}
                {boxes.filter(f => !f.parentId).map(box => renderBox(box, false))}
                {renderThreadSection("本周", thisWeekThreads)}
                {renderThreadSection("更早", olderThreads)}
            </div>

            {confirmDelete && <div role="alertdialog" aria-label="确认删除" className="p-3 text-xs" style={{ borderTop: "1px solid var(--agent-border)" }}>
                <p>删除“{confirmDelete.name}”？</p><p>将一起移入回收站：{threads.filter(t => t.folderId && deleteIds.has(t.folderId)).length} 条对话、{boxes.filter(f => f.id !== confirmDelete.id && deleteIds.has(f.id)).length} 个对话箱。保留 3 天，可恢复。</p>
                <div className="flex justify-end gap-3 mt-2"><button onClick={() => setConfirmDelete(null)}>取消</button><button onClick={() => { assistant.trashFolder(confirmDelete.id); setConfirmDelete(null); onTrashOpenChange(true); }}>移入回收站</button></div>
            </div>}
            <div className="llm-chat-trash-dock">
                <button type="button" className="llm-chat-trash-dock__button" aria-expanded={trashOpen} onClick={() => onTrashOpenChange(!trashOpen)}>
                    <Trash2 size={12} />
                    <span className="llm-chat-trash-dock__label">回收站</span>
                    {trashThreads.length > 0 && <span className="llm-chat-trash-dock__count">{trashThreads.length}</span>}
                    <span className="llm-chat-trash-dock__help" title={CHAT_TRASH_TOOLTIP_TEXT} aria-label={CHAT_TRASH_TOOLTIP_TEXT}>
                        <CircleHelp size={11} />
                    </span>
                </button>
                {trashOpen && (
                    <div className="llm-chat-trash-panel">
                        {trashThreads.length === 0 && !history.folders.some(f => f.deletedAt != null) && <div className="llm-chat-trash-panel__empty">暂无已删除对话</div>}
                        {history.folders.filter(f => !f.parentId && hasTrash(f)).map(f => renderBox(f, true))}
                        {trashThreads.filter(t => !t.folderId).map(renderTrashThread)}
                    </div>
                )}
            </div>
        </div>
    );
}
