import { useEffect, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { savePromptLibraryItem, deletePromptLibraryItem, writeSystemPrompt, listSystemPrompts, type PromptLibraryItem } from "@/services/api/prompt-library";
import { PlatformHttpError } from "@/services/api/platform-http-error";
import { preservePromptLibraryDraft, clearSavedPromptLibraryDraft, forkPromptLibraryDraft, enqueuePromptLibraryDraftWrite, type PromptLibraryDraft, type PromptLibraryPendingWrite } from "@/services/prompt-library-draft";
import { useUserStore } from "@/stores/use-user-store";

const same = (a: PromptLibraryItem, b: PromptLibraryItem | null) => Boolean(b && a.title === b.title && a.content === b.content);
const AUTOSAVE_DELAY = 600;
const pendingMessage = (operation: PromptLibraryPendingWrite) => operation.kind === "delete"
    ? "上次删除结果待确认，本机编辑已保留，请重试删除"
    : operation.kind === "reset" ? "上次重置结果待确认，原内容已保留，请重试重置"
    : "上次保存结果待确认，本机编辑已保留，重新打开或连接恢复后自动重试";

/** Owns one account's editing session, its local drafts and one pending operation. */
export function usePromptLibraryEntry({ item, initialDraft, accountId, editing, onSaved, onRemoved, onFork }: {
    item: PromptLibraryItem;
    initialDraft?: PromptLibraryDraft;
    accountId: string;
    editing: boolean;
    onSaved: (item: PromptLibraryItem, sourceId?: string) => void;
    onRemoved: (item: PromptLibraryItem) => void;
    onFork: (draft: PromptLibraryDraft, releasedSourceId?: string) => void;
}) {
    const [draft, setDraft] = useState<PromptLibraryDraft>(() => initialDraft || { item, base: item });
    const current = useRef(draft);
    const [busy, setBusy] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const busyRef = useRef(false);
    const [error, setError] = useState(initialDraft?.pendingWrite ? pendingMessage(initialDraft.pendingWrite) : "");
    const [conflict, setConflict] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const composing = useRef(false);
    const owner = useRef(accountId);
    const session = useRef({ mounted: true, revoked: false, unsubscribe: null as (() => void) | null });
    const controller = useRef(new AbortController());
    const resumeRequested = useRef(false);
    const valid = () => {
        if (session.current.revoked || owner.current !== accountId) return false;
        if (owner.current === "local") return true;
        const user = useUserStore.getState();
        return user.user?.id === owner.current
            && (user.sessionStatus === "authenticated" || user.sessionStatus === "unavailable");
    };
    const editable = () => session.current.mounted && valid();
    const canWrite = () => valid() && (owner.current === "local" || useUserStore.getState().sessionStatus === "authenticated");
    const update = (next: PromptLibraryDraft) => {
        current.current = next;
        if (session.current.mounted) setDraft(next);
    };
    const enqueue = (operation: () => Promise<unknown>) => enqueuePromptLibraryDraftWrite(owner.current, operation);
    const persist = (next: PromptLibraryDraft) => enqueue(() => preservePromptLibraryDraft(owner.current, next));
    const stopTimer = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
    };
    const release = () => {
        stopTimer();
        session.current.unsubscribe?.();
        session.current.unsubscribe = null;
    };
    const schedule = () => {
        if (!editable() || !canWrite() || busyRef.current || composing.current || current.current.pendingWrite || same(current.current.item, current.current.base)) return;
        resumeRequested.current = false;
        stopTimer();
        timer.current = setTimeout(() => void saveRef.current(), AUTOSAVE_DELAY);
    };
    const finish = (saved = false) => {
        busyRef.current = false;
        if (session.current.mounted) setBusy(false);
        // A confirmed save may drain later edits during normal unmount flush.
        // Failed/offline work never leaves an unobserved recovery timer behind.
        if (saved && canWrite() && !current.current.pendingWrite && !same(current.current.item, current.current.base)) void saveRef.current();
        if (!session.current.mounted && !busyRef.current) release();
        else if (resumeRequested.current) recoverRef.current();
    };
    const run = async (operation: PromptLibraryPendingWrite) => {
        stopTimer();
        if (!canWrite() || busyRef.current || composing.current) return;
        busyRef.current = true;
        setBusy(true);
        setError("");
        const retry = Boolean(current.current.pendingWrite);
        let sent = false;
        let confirmed: PromptLibraryPendingWrite | undefined;
        let completedSave = false;
        let recovered = false;
        try {
            await persist(current.current);
            if (!canWrite()) return;
            update({ ...current.current, pendingWrite: operation });
            await persist(current.current);
            if (!canWrite()) return;
            if (operation.kind === "save" || operation.kind === "reset") {
                sent = true;
                const saved = operation.saved || (operation.item.source === "system"
                    ? await writeSystemPrompt(operation.item, operation.base!, owner.current, operation.kind, operation.operationId!, controller.current.signal)
                    : await savePromptLibraryItem(operation.item, operation.base, owner.current, controller.current.signal));
                confirmed = { ...operation, saved };
                if (!canWrite()) return;
                update({ ...current.current, pendingWrite: confirmed });
                await persist(current.current);
                if (!canWrite()) return;
                onSaved(saved, current.current.editorId);
                const acknowledged = { editorId: current.current.editorId, item: operation.kind === "reset" ? saved : { ...saved, title: current.current.item.title, content: current.current.item.content }, base: saved };
                update(acknowledged);
                await persist(acknowledged);
                if (!canWrite()) return;
                if (same(acknowledged.item, saved)) await enqueue(() => canWrite() ? clearSavedPromptLibraryDraft(owner.current, acknowledged) : Promise.resolve());
                if (!canWrite()) return;
                setConflict(false);
                completedSave = true;
            } else {
                sent = true;
                if (!operation.deleted) {
                    try {
                        await deletePromptLibraryItem(operation.item, owner.current, controller.current.signal);
                    } catch (cause) {
                        if (!(cause instanceof PlatformHttpError) || cause.status !== 404) throw cause;
                    }
                }
                confirmed = { ...operation, deleted: true };
                if (!canWrite()) return;
                update({ ...current.current, pendingWrite: confirmed });
                const acknowledged = current.current;
                await persist(acknowledged);
                if (!canWrite()) return;
                await enqueue(() => canWrite() ? clearSavedPromptLibraryDraft(owner.current, acknowledged) : Promise.resolve());
                if (!canWrite()) return;
                update({ item: acknowledged.item, base: acknowledged.item });
                onRemoved(acknowledged.item);
            }
        } catch (cause) {
            // Only a rejected UPDATE proves the old record is absent. Network
            // uncertainty, deletes, validation and revision conflicts never fork.
            if (!confirmed && operation.kind === "save" && operation.item.source !== "system" && operation.base && cause instanceof PlatformHttpError && cause.status === 404 && editable()) {
                const source = current.current;
                const next: PromptLibraryDraft = { editorId: source.editorId || source.item.id, item: { ...source.item, id: nanoid(), revision: "" }, base: null };
                update(next);
                try {
                    await enqueue(() => valid() ? forkPromptLibraryDraft(owner.current, source, next) : Promise.resolve());
                    if (!valid()) return;
                    // Typing may have continued during IndexedDB's transaction.
                    update({ ...next, item: { ...next.item, title: current.current.item.title, content: current.current.item.content } });
                    await persist(current.current);
                    recovered = true;
                    setError(""); setConflict(false);
                    return;
                } catch {
                    if (valid()) {
                        update({ ...source, item: { ...source.item, title: current.current.item.title, content: current.current.item.content } });
                        await persist(current.current).catch(() => {});
                    }
                    if (editable()) setError("本机草稿暂时无法恢复，编辑已保留");
                    return;
                }
            }
            if (confirmed && valid()) update({ ...current.current, pendingWrite: confirmed });
            // These input-validation responses occur before repository writes.
            // Editing the rejected text is safe; retrying its exact invalid
            // snapshot forever would prevent the user from fixing it.
            if (!confirmed && cause instanceof PlatformHttpError && [400, 413, 422].includes(cause.status || 0) && valid()) {
                const { pendingWrite: _pending, ...local } = current.current;
                update(local);
                await persist(local).catch(() => {});
            }
            if (editable()) {
                setError(confirmed ? (confirmed.kind !== "delete" ? "云端已保存，本机草稿清理失败，请重试" : "云端已删除，本机草稿清理失败，请重试")
                    : cause instanceof PlatformHttpError ? cause.message : sent ? pendingMessage(operation) : "本机草稿保存失败，请保留编辑后重试");
                setConflict(cause instanceof PlatformHttpError && (cause.status === 409 || cause.status === 404));
            }
        } finally {
            // No network attempt occurred: this remains a normal local edit.
            if (!sent && !retry && current.current.pendingWrite === operation) {
                const { pendingWrite: _pending, ...local } = current.current;
                update(local);
                await persist(local).catch(() => {});
            }
            finish(completedSave);
            if (recovered && canWrite()) void saveRef.current();
        }
    };
    const save = async (manual = false) => {
        stopTimer();
        const pending = current.current.pendingWrite;
        if (pending) { if (manual) await run(pending); return; }
        if (same(current.current.item, current.current.base)) return;
        await run({ kind: "save", item: current.current.item, base: current.current.base, ...(current.current.item.source === "system" ? { operationId: nanoid() } : {}) });
    };
    const saveRef = useRef(save);
    saveRef.current = save;
    const change = (field: "title" | "content", value: string) => {
        if (!editable() || current.current.pendingWrite?.kind === "reset") return;
        const next = { ...current.current, item: { ...current.current.item, [field]: value } };
        update(next);
        if (!next.pendingWrite) setError("");
        void persist(next).catch(() => { if (editable()) setError("本机草稿保存失败，请保留内容后重试"); });
        stopTimer();
        schedule();
    };
    useEffect(() => {
        if (editable() && !current.current.pendingWrite && same(current.current.item, current.current.base) && !busyRef.current) update({ editorId: current.current.editorId, item, base: item });
    }, [item]);
    const recoverRef = useRef(() => {});
    recoverRef.current = () => {
        if (!editable() || !canWrite() || busyRef.current || composing.current) return;
        resumeRequested.current = false;
        const pending = current.current.pendingWrite;
        if (pending && pending.kind !== "delete") void run(pending);
        else if (!pending) schedule();
    };
    const wasEditing = useRef(editing);
    useEffect(() => {
        if (wasEditing.current && !editing) { composing.current = false; void saveRef.current(); }
        if (!wasEditing.current && editing) recoverRef.current();
        wasEditing.current = editing;
    }, [editing]);
    useEffect(() => {
        session.current.mounted = true;
        session.current.unsubscribe?.();
        const observe = (user = useUserStore.getState(), previous?: ReturnType<typeof useUserStore.getState>) => {
            if (owner.current === "local") return;
            if (user.user?.id !== owner.current || ["anonymous", "stale", "blocked"].includes(user.sessionStatus)) {
                session.current.revoked = true;
                stopTimer();
                controller.current.abort();
            } else if (user.sessionStatus === "unavailable") {
                stopTimer();
                controller.current.abort();
                if (current.current.pendingWrite && session.current.mounted) setError(pendingMessage(current.current.pendingWrite));
            } else if (canWrite() && previous?.sessionStatus === "unavailable") {
                if (controller.current.signal.aborted) controller.current = new AbortController();
                resumeRequested.current = true;
                recoverRef.current();
            }
        };
        session.current.unsubscribe = useUserStore.subscribe(observe);
        observe();
        const online = () => recoverRef.current();
        window.addEventListener("online", online);
        recoverRef.current();
        return () => {
            window.removeEventListener("online", online);
            session.current.mounted = false;
            stopTimer();
            void saveRef.current();
            if (!busyRef.current) release();
        };
    }, []);

    const remove = async () => {
        if (!editable() || busyRef.current) return;
        const pending = current.current.pendingWrite;
        if (pending?.kind === "save") { setError("上次保存结果待确认，请先重试保存，再删除"); return; }
        if (pending?.kind === "delete") { await run(pending); return; }
        if (current.current.base) {
            if (!canWrite()) { setError("账号连接暂时中断，恢复后可删除"); return; }
            await run({ kind: "delete", item: current.current.base });
            return;
        }
        stopTimer();
        busyRef.current = true;
        setBusy(true);
        const discarded = current.current;
        try {
            await enqueue(() => valid() ? clearSavedPromptLibraryDraft(owner.current, discarded) : Promise.resolve());
            if (!valid()) return;
            update({ item: discarded.item, base: discarded.item });
            onRemoved(discarded.item);
        } catch { if (editable()) setError("本机草稿删除失败，请重试"); }
        finally { finish(); }
    };
    const fork = async () => {
        if (!editable() || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        stopTimer();
        const pending = current.current;
        const next: PromptLibraryDraft = { item: { id: nanoid(), revision: "", title: pending.item.title, content: pending.item.content, sortOrder: 0 }, base: null };
        try {
            await enqueue(() => valid() ? forkPromptLibraryDraft(owner.current, pending, next) : Promise.resolve());
            if (!valid()) return;
            const releasedSourceId = same(current.current.item, pending.item) ? pending.item.id : undefined;
            if (releasedSourceId) { update({ item, base: item }); setError(""); setConflict(false); }
            onFork(next, releasedSourceId);
        } catch { if (editable()) setError("本机草稿保存失败，未另存，请重试"); }
        finally { finish(); }
    };
    const reset = async () => {
        if (!editable() || busyRef.current || !canWrite() || current.current.item.source !== "system") return;
        if (current.current.pendingWrite) { setError("上次操作结果待确认，请先重试再重置"); return; }
        stopTimer();
        await run({ kind: "reset", item: current.current.item, base: current.current.base!, operationId: nanoid() });
    };
    const readLatest = async () => {
        if (!editable() || busyRef.current || !canWrite()) return;
        busyRef.current = true; setBusy(true); setRefreshing(true); stopTimer();
        try {
            const result = await listSystemPrompts(controller.current.signal);
            const latest = result.items?.find(row => row.id === item.id);
            if (!editable()) return;
            if (!latest) { setError("此系统提示词已停用，编辑已保留，可另存到我的"); return; }
            await enqueue(() => clearSavedPromptLibraryDraft(owner.current, current.current));
            if (!editable()) return;
            update({ item: latest, base: latest }); onSaved(latest); setError(""); setConflict(false);
        } catch { if (editable()) setError("读取失败，当前编辑已保留"); }
        finally { if (session.current.mounted) setRefreshing(false); finish(); }
    };
    return {
        reset, readLatest, resetting: draft.pendingWrite?.kind === "reset" || refreshing,
        readDraft: () => current.current,
        draft, busy, error, conflict, dirty: Boolean(draft.pendingWrite) || !same(draft.item, draft.base), change, save, remove, fork,
        retryLabel: draft.pendingWrite?.kind === "delete" ? "重试删除" : draft.pendingWrite?.kind === "reset" ? "重试重置" : "重试保存",
        compositionStart: () => { if (editable()) { composing.current = true; stopTimer(); } },
        compositionEnd: () => { if (editable()) { composing.current = false; if (resumeRequested.current) recoverRef.current(); else schedule(); } },
    };
}
