import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ListFilter, Plus, Search } from "lucide-react";
import { nanoid } from "nanoid";
import { canvasThemes } from "@/lib/canvas-theme";
import { browserPreferenceStorage } from "@/lib/browser-preference-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { listPromptLibrary, listSystemPrompts, mergePromptLibraryRead, type PromptLibraryItem } from "@/services/api/prompt-library";
import { readPromptLibraryDrafts, preservePromptLibraryDraft, type PromptLibraryDraft } from "@/services/prompt-library-draft";
import { CanvasPromptLibraryEntry } from "./canvas-prompt-library-entry";
import { CanvasPromptLibraryFrame } from "./canvas-prompt-library-frame";
import { usePromptLibraryOrder } from "./use-prompt-library-order";
import { usePromptLibraryOrderDrag } from "./use-prompt-library-order-drag";
import styles from "./canvas-prompt-library.module.css";

const EXPANDED_KEY = "canvas-prompt-library-expanded";

// This preference belongs to the display control. Keeping its subscription here
// avoids rebuilding the library's draft/order projections when only the view changes.
function PromptSnippetDisplaySwitch() {
    const mode = useCanvasPreferencesStore((state) => state.promptSnippetDisplay);
    const setMode = useCanvasPreferencesStore((state) => state.setPromptSnippetDisplay);
    return <div role="group" aria-label="提示词显示样式" title="只更新当前提示词框，其他节点打开时应用；不改变正文" className={styles.displaySwitch}>
        <button type="button" className={styles.control} aria-pressed={mode === "chip"} onPointerDown={event => event.preventDefault()} onClick={() => setMode("chip")}>标签样式</button>
        <button type="button" className={styles.control} aria-pressed={mode === "full"} onPointerDown={event => event.preventDefault()} onClick={() => setMode("full")}>完整提示词</button>
    </div>;
}

export const CanvasPromptLibraryPanel = memo(function CanvasPromptLibraryPanel({ open, accountId, onClose, onInsert }: { open: boolean; accountId: string; onClose: () => void; onInsert: (item: PromptLibraryItem) => boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [expanded, setExpanded] = useState(() => browserPreferenceStorage.getItem(EXPANDED_KEY) === "true");
    const client = useQueryClient();
    const [source, setSource] = useState<"mine" | "system">("mine");
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollPositions = useRef({ mine: 0, system: 0 });
    const [searches, setSearches] = useState({ mine: "", system: "" });
    const search = searches[source];
    const setSearch = (value: string) => setSearches(previous => ({ ...previous, [source]: value }));
    const sourceRef = useRef(source); sourceRef.current = source;
    const switchSource = useCallback((next: "mine" | "system") => {
        if (scrollRef.current) scrollPositions.current[sourceRef.current] = scrollRef.current.scrollTop;
        setSource(next); setHint("");
    }, []);
    useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollPositions.current[source]; }, [source]);
    const systemVersion = useRef<string | undefined>(undefined);
    const systemQuery = useQuery({ queryKey: ["canvas-system-prompts", accountId], queryFn: async ({ signal }) => {
        const key = ["canvas-system-prompts", accountId];
        const before = client.getQueryData<PromptLibraryItem[]>(key) || [];
        const response = await listSystemPrompts(signal, systemVersion.current);
        systemVersion.current = response.version;
        const current = client.getQueryData<PromptLibraryItem[]>(key) || [];
        return response.unchanged ? current : mergePromptLibraryRead(before, current, response.items!);
    }, staleTime: 0, enabled: open && source === "system" && accountId !== "local",
       refetchOnWindowFocus: true, refetchOnReconnect: true, refetchInterval: 60_000, refetchIntervalInBackground: false });
    const query = useQuery({ queryKey: ["canvas-prompt-library", accountId], queryFn: async ({ signal }) => {
        const key = ["canvas-prompt-library", accountId];
        const before = client.getQueryData<PromptLibraryItem[]>(key) || [];
        const latest = await listPromptLibrary(signal);
        return mergePromptLibraryRead(before, client.getQueryData<PromptLibraryItem[]>(key) || [], latest);
    // A recovered write can populate the cache while closed; it is not a full list.
    }, staleTime: 0, enabled: open && accountId !== "local" });
    const [filtering, setFiltering] = useState(false);
    const deleted = useRef<PromptLibraryItem[]>([]);
    const restoring = useRef(false);
    const restoredPositions = useRef(new Map<string, number>());
    const [drafts, setDrafts] = useState<PromptLibraryDraft[]>([]);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState("");
    const [hint, setHint] = useState("");
    const [newItemId, setNewItemId] = useState<string | null>(null);
    const didFocusNew = useCallback(() => setNewItemId(null), []);
    const [pending, setPending] = useState<Record<string, false | "saving" | "failed">>({});
    const adding = useRef(false);
    const sessions = useRef(new Map<string, { pending: boolean; read: () => PromptLibraryDraft }>());
    useEffect(() => {
        let disposed = false;
        void readPromptLibraryDrafts(accountId)
            .then((value) => {
                if (!disposed) {
                    setDrafts(value);
                    setReady(true);
                }
            })
            .catch((cause) => {
                if (!disposed) setError(cause instanceof Error ? cause.message : "本机草稿读取失败，请刷新后重试");
            });
        return () => {
            disposed = true;
        };
    }, [accountId]);
    const publish = useCallback(
        (saved: PromptLibraryItem, sourceId?: string) => {
            setDrafts(previous => previous.filter(draft => draft.item.id !== saved.id && draft.item.id !== sourceId));
            client.setQueryData<PromptLibraryItem[]>([saved.source === "system" ? "canvas-system-prompts" : "canvas-prompt-library", accountId], (previous) => {
                const items = (previous || []).filter(item => item.id !== sourceId || item.id === saved.id);
                return items.some((item) => item.id === saved.id) ? items.map((item) => (item.id === saved.id ? { ...saved, sortOrder: item.sortOrder } : item)) : [...items, saved];
            });
        },
        [client, accountId],
    );
    const remove = useCallback(
        (item: PromptLibraryItem) => {
            const id = item.id;
            const latest = client.getQueryData<PromptLibraryItem[]>(["canvas-prompt-library", accountId]);
            const position = latest ? [...latest].sort((a, b) => a.sortOrder - b.sortOrder).findIndex(saved => saved.id === id) : -1;
            deleted.current.push({ ...item, sortOrder: position >= 0 ? position : item.sortOrder });
            const active = document.activeElement as HTMLElement | null;
            if (active === document.body || active?.closest<HTMLElement>("[data-prompt-library-entry]")?.dataset.promptLibraryEntry === id) {
                document.querySelector<HTMLElement>("[data-canvas-prompt-library]")?.focus({ preventScroll: true });
            }
            for (const [key, session] of sessions.current) if (session.read().item.id === id) sessions.current.delete(key);
            client.setQueryData<PromptLibraryItem[]>(["canvas-prompt-library", accountId], (previous) => previous?.filter((item) => item.id !== id));
            setDrafts((previous) => previous.filter((draft) => draft.item.id !== id));
            setPending((previous) => {
                const next = { ...previous };
                delete next[id];
                return next;
            });
        },
        [client, accountId],
    );
    const fork = useCallback(
        (draft: PromptLibraryDraft, sourceId?: string) => {
            setDrafts((previous) => [...previous.filter(item => item.item.id !== sourceId), draft]);
            if (sourceId) setPending(previous => { const next = { ...previous }; delete next[sourceId]; return next; });
            switchSource("mine");
            void client.invalidateQueries({ queryKey: ["canvas-prompt-library", accountId] });
        },
        [client, accountId],
    );
    const state = useCallback((id: string, dirty: boolean, read: () => PromptLibraryDraft, failed: boolean) => {
        sessions.current.set(id, { pending: dirty, read });
        const status = failed ? "failed" : dirty ? "saving" : false;
        setPending(previous => previous[id] === status ? previous : { ...previous, [id]: status });
    }, []);
    const insert = useCallback(
        (item: PromptLibraryItem) => {
            try {
                setHint(onInsert(item) ? "" : "请先点击需要填写的节点提示词框");
            } catch (cause) {
                setHint(cause instanceof Error ? cause.message : "暂时无法插入，请重试");
            }
        },
        [onInsert],
    );
    const activeDrafts = [...sessions.current.values()].map(session => ({ ...session, draft: session.read() }));
    const retainedDrafts = [...drafts, ...activeDrafts.filter(session => session.pending).map(session => session.draft)];
    const editorKeys = new Map(activeDrafts.map(session => [session.draft.item.id, session.draft.editorId || session.draft.item.id]));
    const order = usePromptLibraryOrder(accountId, query.data || []);
    const undoDelete = async () => {
        const item = deleted.current.at(-1);
        if (!item || restoring.current) return;
        restoring.current = true;
        const draft: PromptLibraryDraft = { item: { ...item, id: nanoid(), revision: "" }, base: null };
        try {
            await preservePromptLibraryDraft(accountId, draft);
            deleted.current.pop();
            restoredPositions.current.set(draft.item.id, item.sortOrder);
            setDrafts(previous => [...previous, draft]);
            setSearch("");
            setError("");
            setHint("已撤销删除");
        } catch { setError("撤销暂未完成，请再次按 Ctrl+Z 重试"); }
        finally { restoring.current = false; }
    };
    useEffect(() => {
        if (order.busy || order.dirty || order.failed || order.stale) return;
        for (const [id, position] of restoredPositions.current) {
            if (!order.orderedIds.includes(id)) continue;
            restoredPositions.current.delete(id);
            const target = order.orderedIds[Math.min(position, order.orderedIds.length - 1)];
            if (target && target !== id) { order.move(id, target); break; }
        }
    }, [query.data, order.busy, order.dirty, order.failed, order.stale]);
    const beginOrderDrag = usePromptLibraryOrderDrag(open && expanded && source === "mine" && !order.busy && !order.failed && !order.stale && !search, order.move);
    const replacedIds = new Set(retainedDrafts.flatMap(draft => draft.editorId && draft.editorId !== draft.item.id ? [draft.editorId] : []));
    const allSaved = [...(query.data || []), ...(systemQuery.data || [])];
    const activeQuery = source === "system" ? systemQuery : query;
    const byId = new Map(allSaved.filter(item => !replacedIds.has(item.id)).map(item => [item.id, item]));
    const items = order.orderedIds.flatMap(id => { const item = byId.get(id); return item ? [item] : []; });
    const listed = new Set(items.map(item => item.id));
    for (const item of allSaved) if (!replacedIds.has(item.id) && !listed.has(item.id)) { items.push(item); listed.add(item.id); }
    for (const draft of retainedDrafts) if (!replacedIds.has(draft.item.id) && !listed.has(draft.item.id)) { items.push(draft.item); listed.add(draft.item.id); }
    const draftById = new Map(retainedDrafts.map(draft => [draft.item.id, draft]));
    const orderIndex = new Map(order.orderedIds.map((id, index) => [id, index]));
    const visibleItems = items.filter(item => (item.source === "system") === (source === "system"));
    const visiblePending = visibleItems.map(item => pending[item.id]);
    const pendingCount = visiblePending.filter(Boolean).length;
    const failedCount = visiblePending.filter(status => status === "failed").length;
    const changeExpanded = () => {
        setExpanded((value) => {
            browserPreferenceStorage.setItem(EXPANDED_KEY, String(!value));
            return !value;
        });
        setHint("");
    };
    const add = async () => {
        if (adding.current) return;
        adding.current = true;
        const draft: PromptLibraryDraft = { item: { id: nanoid(), title: "新提示词", content: "", sortOrder: (query.data || []).length, revision: "" }, base: null };
        try {
            await preservePromptLibraryDraft(accountId, draft);
            setDrafts((previous) => [...previous, draft]);
            switchSource("mine");
            setSearches(previous => ({ ...previous, mine: "" }));
            setExpanded(true);
            browserPreferenceStorage.setItem(EXPANDED_KEY, "true");
            setNewItemId(draft.item.id);
        } catch {
            setError("新提示词草稿未能保存，请重试");
        } finally {
            adding.current = false;
        }
    };
    return (
        <CanvasPromptLibraryFrame open={open} expanded={expanded} count={visibleItems.length} onClose={onClose} onUndoDelete={() => { if (source !== "mine" || !deleted.current.length) return false; void undoDelete(); return true; }}>
            <div className="mb-3 flex shrink-0 flex-wrap items-center gap-2 border-b pb-3" style={{ borderColor: theme.toolbar.border }}>
                <button
                    type="button"
                    aria-label={expanded ? "折叠使用" : "展开编辑"}
                    title={expanded ? "折叠使用" : "展开编辑"}
                    className={styles.control}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={changeExpanded}
                >
                    {expanded ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
                </button>
                <label className={styles.search}>
                    <Search size={14} />
                    <input className="min-w-0 flex-1 bg-transparent text-sm outline-none" aria-label="搜索提示词" placeholder="搜索名称或正文" value={search} onChange={(event) => setSearch(event.target.value)} />
                </label>
                {expanded ? <div className="ml-auto flex items-center gap-2">
                    <PromptSnippetDisplaySwitch />
                    <button hidden={source === "system"} type="button" aria-pressed={filtering} className={styles.control} onPointerDown={event => event.preventDefault()} onClick={() => setFiltering(value => !value)}><ListFilter size={16} /><span>筛选</span></button>
                </div> : null}
            </div>
            {expanded && source === "mine" ? <p className="mb-2 text-xs opacity-60">{search ? "清空搜索后可调整完整列表顺序" : "拖动手柄或上下移动，顺序自动保存"}</p> : null}
            <div ref={scrollRef} className="thin-scrollbar min-h-0 flex-1 overflow-y-auto" data-prompt-library-scroll>
                {accountId === "local" ? <p className="py-2 text-xs">请登录后使用账号提示词库</p> : activeQuery.isPending && !visibleItems.length ? <p className="py-2 text-xs">正在读取提示词…</p> : null}
                {activeQuery.isError ? (
                    <p role="alert" className="py-2 text-xs">
                        读取失败，已有提示词未更改。<button onClick={() => void activeQuery.refetch()}>重试</button>
                    </p>
                ) : null}
                {!ready &&
                    error &&
                    !expanded &&
                    visibleItems
                        .filter((item) => item.content.trim() && `${item.title}\n${item.content}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
                        .map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                aria-label={`插入${item.title || "未命名"}`}
                                title={item.content}
                                className={styles.tag}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => insert(item)}
                            >
                                {item.title || "未命名"}
                            </button>
                        ))}
                {!ready && error && expanded ? <p className="py-2 text-xs">本机草稿恢复前暂不可编辑，折叠后仍可使用已保存的提示词。</p> : null}
                {ready &&
                    items.map((item) => (
                        <CanvasPromptLibraryEntry
                            key={editorKeys.get(item.id) || draftById.get(item.id)?.editorId || item.id}
                            active={(item.source === "system") === (source === "system")}
                            item={item}
                            initialDraft={draftById.get(item.id)}
                            accountId={accountId}
                            expanded={expanded}
                            open={open}
                            search={search}
                            focusNew={item.id === newItemId}
                            onFocusedNew={didFocusNew}
                            onInsert={insert}
                            onSaved={publish}
                            onRemoved={remove}
                            onFork={fork}
                            onState={state}
                            filtering={filtering}
                            sorting={expanded && item.source !== "system" ? {
                                disabled: order.busy || order.failed || order.stale || Boolean(search) || !orderIndex.has(item.id),
                                previous: order.orderedIds[(orderIndex.get(item.id) ?? -1) - 1],
                                next: orderIndex.has(item.id) ? order.orderedIds[orderIndex.get(item.id)! + 1] : undefined,
                                move: order.move, drag: beginOrderDrag,
                            } : undefined}
                        />
                    ))}
                {ready && !activeQuery.isPending && !activeQuery.isError && !visibleItems.length ? <p className="py-3 text-xs opacity-60">{source === "system" ? "平台暂未提供系统提示词" : "还没有提示词，点击下方新建"}</p> : null}
                {ready && visibleItems.length > 0 && !visibleItems.some((item) => (expanded || item.content.trim()) && `${item.title}\n${item.content}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())) ? (
                    <p className="py-3 text-xs opacity-60">没有匹配的提示词</p>
                ) : null}
            </div>
            <div className="mt-2 shrink-0 border-t pt-2" style={{ borderColor: theme.toolbar.border }}>
                <div className="flex items-center justify-between gap-2">
                    <div role="group" aria-label="提示词来源" className="flex items-center gap-1">
                        <button type="button" className={styles.control} aria-pressed={source === "mine"} onClick={() => switchSource("mine")}>我的</button>
                        <button type="button" className={styles.control} aria-pressed={source === "system"} onClick={() => switchSource("system")}>系统</button>
                    </div>
                    <button type="button" disabled={!ready || accountId === "local" || query.isPending || query.isError} className={`${styles.control} !min-h-7 !px-2 !py-1 !text-xs ml-auto`} onClick={() => void add()}>
                        <Plus size={14} />
                        新建
                    </button>

                </div>
                {expanded && pendingCount === 0 ? <p className="mt-1 text-right text-xs opacity-50">编辑后自动保存</p> : null}
                {source === "mine" && (order.failed || order.stale) ? <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    {order.failed && !order.stale ? <button type="button" disabled={order.busy} className={styles.control} onPointerDown={event => event.preventDefault()} onClick={() => void order.save()}>重试排序</button> : null}
                    <button type="button" disabled={order.busy} title="放弃本次排序，读取账号中的最新顺序" onPointerDown={event => event.preventDefault()} onClick={() => void order.readLatest()}>读取最新顺序</button>
                </div> : null}
            </div>
            {source === "mine" && order.message ? <p role={order.failed ? "alert" : "status"} className="mt-2 text-xs">{order.message}</p> : null}
            {source === "mine" && order.stale ? <p role="status" className="mt-2 text-xs">列表条目已变化，请读取最新顺序后继续整理；正文编辑不受影响。</p> : null}
            {pendingCount ? (
                <p role="status" className="mt-2 text-xs opacity-70">
                    {failedCount ? `${failedCount} 条编辑未保存${!expanded ? "，展开可查看" : ""}` : "正在自动保存…"}
                </p>
            ) : null}
            {error ? (
                <p role="alert" className="mt-2 text-xs">
                    {error}
                </p>
            ) : null}
            {hint ? (
                <p role="status" className="mt-2 text-xs">
                    {hint}
                </p>
            ) : null}
        </CanvasPromptLibraryFrame>
    );
});
