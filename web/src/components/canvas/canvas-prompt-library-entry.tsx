import { memo, useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import type { PromptLibraryItem } from "@/services/api/prompt-library";
import type { PromptLibraryDraft } from "@/services/prompt-library-draft";
import { usePromptLibraryEntry } from "./use-prompt-library-entry";
import styles from "./canvas-prompt-library.module.css";

export const CanvasPromptLibraryEntry = memo(function CanvasPromptLibraryEntry({
    active = true,
    item,
    initialDraft,
    accountId,
    expanded,
    open,
    search,
    focusNew,
    onFocusedNew,
    onInsert,
    onSaved,
    onRemoved,
    onFork,
    onState,
    sorting,
    filtering,
}: {
    active?: boolean;
    item: PromptLibraryItem;
    initialDraft?: PromptLibraryDraft;
    accountId: string;
    expanded: boolean;
    open: boolean;
    search: string;
    focusNew?: boolean;
    onFocusedNew?: () => void;
    onInsert: (item: PromptLibraryItem) => void;
    onSaved: (item: PromptLibraryItem, sourceId?: string) => void;
    onRemoved: (item: PromptLibraryItem) => void;
    filtering: boolean;
    onFork: (draft: PromptLibraryDraft, releasedSourceId?: string) => void;
    onState: (id: string, pending: boolean, read: () => PromptLibraryDraft, failed: boolean) => void;
    sorting?: { disabled: boolean; previous?: string; next?: string; move: (id: string, target: string) => void; drag: (event: PointerEvent<HTMLButtonElement>, id: string) => void };
}) {
    const entry = usePromptLibraryEntry({ item, initialDraft, accountId, editing: active && expanded && open, onSaved, onRemoved, onFork });
    const [focused, setFocused] = useState(false);
    const titleRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!active || !open || !expanded || !focusNew) return;
        const input = titleRef.current;
        if (!input) return;
        input.focus({ preventScroll: true });
        input.select();
        const row = input.closest<HTMLElement>("[data-prompt-library-entry]");
        const scroll = row?.closest<HTMLElement>("[data-prompt-library-scroll]");
        if (row && scroll) scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
        onFocusedNew?.();
    }, [active, open, expanded, focusNew, onFocusedNew]);
    const current = entry.draft.item;
    useEffect(() => {
        onState(entry.draft.editorId || item.id, entry.dirty || Boolean(entry.error), entry.readDraft, Boolean(entry.error));
    }, [item.id, entry.dirty, entry.error, onState]);
    if (!active) return null;
    const matches = `${current.title}\n${current.content}`.toLocaleLowerCase().includes(search.toLocaleLowerCase());
    const empty = !current.content.trim();
    return (
        <div data-prompt-library-entry={item.id} data-sortable={Boolean(item.revision)} data-prompt-library-dirty={entry.dirty || Boolean(entry.error)} hidden={(!matches && !focused) || (!expanded && empty)} className="py-1 data-[sort-target=true]:outline data-[sort-target=true]:outline-1 data-[sort-target=true]:outline-current">
            <button
                hidden={expanded}
                type="button"
                aria-label={`插入${current.title || "未命名"}`}
                title={current.content}
                className={styles.tag}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onInsert(current)}
            >
                {current.title || "未命名"}
            </button>
            <div
                hidden={!expanded}
                className={`grid grid-cols-1 gap-2 px-1 py-1 ${sorting ? "@min-[560px]:grid-cols-[230px_minmax(0,1fr)]" : "@min-[560px]:grid-cols-[190px_minmax(0,1fr)]"}`}
                onFocus={() => setFocused(true)}
                onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
                }}
            >
                <div className="flex min-w-0 items-stretch gap-2">
                    {sorting ? <div className="flex shrink-0 flex-col justify-center gap-1">
                        <button type="button" aria-label="拖动排序" title={item.revision ? "拖动调整顺序" : "保存到账号后可排序"} disabled={sorting.disabled} className={`${styles.control} touch-none !cursor-grab !min-h-6 !p-1`} onPointerDown={event => sorting.drag(event, item.id)}><GripVertical size={14} /></button>
                        <button type="button" aria-label="上移" title="上移" disabled={sorting.disabled || !sorting.previous} className={`${styles.control} !min-h-6 !p-1`} onPointerDown={event => event.preventDefault()} onClick={() => sorting.previous && sorting.move(item.id, sorting.previous)}><ArrowUp size={14} /></button>
                        <button type="button" aria-label="下移" title="下移" disabled={sorting.disabled || !sorting.next} className={`${styles.control} !min-h-6 !p-1`} onPointerDown={event => event.preventDefault()} onClick={() => sorting.next && sorting.move(item.id, sorting.next)}><ArrowDown size={14} /></button>
                    </div> : null}
                    <input
                        ref={titleRef}
                        aria-label="模板标题"
                        placeholder="简短名称"
                        className={`${styles.field} ${styles.title} flex-1`}
                        disabled={entry.resetting}
                        value={current.title}
                        onChange={(event) => entry.change("title", event.target.value)}
                        onBlur={() => void entry.save()}
                        onCompositionStart={entry.compositionStart}
                        onCompositionEnd={entry.compositionEnd}
                    />
                </div>
                <div className={styles.bodyField}>
                    <textarea
                        aria-label="模板正文"
                        placeholder="完整提示词"
                        className={`${styles.field} thin-scrollbar resize-y`}
                        rows={3}
                        disabled={entry.resetting}
                        style={item.source === "system" ? { paddingTop: 38 } : undefined}
                        value={current.content}
                        onChange={(event) => entry.change("content", event.target.value)}
                        onBlur={() => void entry.save()}
                        onCompositionStart={entry.compositionStart}
                        onCompositionEnd={entry.compositionEnd}
                    />
                    {item.source === "system" ? <button type="button" className={`${styles.control} ${styles.resetButton}`} disabled={entry.busy || (!current.modified && !entry.dirty)} onPointerDown={event => event.preventDefault()} onClick={() => void entry.reset()}>重置</button> : null}
                    {filtering && item.source !== "system" ? (
                        <button
                            type="button"
                            aria-label="删除当前模板"
                            title="删除此提示词"
                            disabled={entry.busy}
                            className={`${styles.control} ${styles.deleteButton}`}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => void entry.remove()}
                        >
                            <Trash2 size={14} />
                        </button>
                    ) : null}
                </div>
                <div className="col-span-full h-4 text-xs opacity-70">{entry.busy || (entry.dirty && !entry.error) ? "正在自动保存…" : ""}</div>
                {entry.error ? (
                    <p role="alert" className="col-span-full mt-1 text-xs">
                        {entry.error}{" "}
                        <button disabled={entry.busy} className="underline" onClick={() => void entry.save(true)}>
                            {entry.retryLabel}
                        </button>
                        {entry.conflict && item.source === "system" ? <button disabled={entry.busy} className="ml-2 underline" onClick={() => void entry.readLatest()}>读取最新（放弃本条编辑）</button> : null}
                        {entry.conflict ? (
                            <button disabled={entry.busy} className="ml-2 underline" onClick={() => void entry.fork()}>
                                另存为新提示词
                            </button>
                        ) : null}
                    </p>
                ) : null}
            </div>
        </div>
    );
});
