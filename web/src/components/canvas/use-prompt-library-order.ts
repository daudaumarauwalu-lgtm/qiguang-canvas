import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { listPromptLibrary, mergePromptLibraryRead, savePromptLibraryOrder, type PromptLibraryItem } from "@/services/api/prompt-library";
import { PlatformHttpError } from "@/services/api/platform-http-error";
import { useUserStore } from "@/stores/use-user-store";

type Order = { expectedIds: string[]; orderedIds: string[] };
export function usePromptLibraryOrder(accountId: string, items: PromptLibraryItem[]) {
    const client = useQueryClient();
    const [draft, setDraft] = useState<Order | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const [failed, setFailed] = useState(false);
    const operation = useRef<AbortController | null>(null);
    const alive = useRef(true);
    const focus = useRef<{ node: HTMLInputElement | HTMLTextAreaElement; start: number | null; end: number | null } | null>(null);
    // Equal legacy positions retain server order; browser and DB collations may differ.
    const confirmed = [...items].sort((a, b) => a.sortOrder - b.sortOrder).map(item => item.id);
    const orderedIds = draft?.orderedIds ?? confirmed;
    const dirty = Boolean(draft && draft.expectedIds.some((id, index) => id !== draft.orderedIds[index]));
    const members = new Set(confirmed);
    const stale = Boolean(draft && (draft.expectedIds.length !== confirmed.length || draft.expectedIds.some(id => !members.has(id))));
    const valid = () => alive.current && (accountId === "local" || (useUserStore.getState().user?.id === accountId && useUserStore.getState().sessionStatus === "authenticated"));
    useEffect(() => {
        alive.current = true;
        const unsubscribe = useUserStore.subscribe(() => { if (!valid()) operation.current?.abort(); });
        return () => { alive.current = false; operation.current?.abort(); unsubscribe(); };
    }, [accountId]);
    useLayoutEffect(() => {
        const previous = focus.current;
        focus.current = null;
        if (previous?.node.isConnected) {
            previous.node.focus({ preventScroll: true });
            previous.node.setSelectionRange(previous.start, previous.end);
        }
    }, [draft]);
    const move = (id: string, targetId: string) => {
        if (busy || failed || stale || !valid()) return;
        const source = orderedIds.indexOf(id), target = orderedIds.indexOf(targetId);
        if (source < 0 || target < 0 || source === target) return;
        const active = document.activeElement;
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) focus.current = { node: active, start: active.selectionStart, end: active.selectionEnd };
        const next = [...orderedIds];
        next.splice(source, 1); next.splice(target, 0, id);
        setDraft({ expectedIds: draft?.expectedIds ?? confirmed, orderedIds: next });
        setMessage("");
    };
    const save = async () => {
        if (!draft || !dirty || stale || operation.current || !valid()) return;
        const controller = new AbortController(); operation.current = controller;
        setBusy(true); setMessage("");
        try {
            await client.cancelQueries({ queryKey: ["canvas-prompt-library", accountId] });
            if (!valid() || controller.signal.aborted) return;
            await savePromptLibraryOrder(draft.expectedIds, draft.orderedIds, accountId, controller.signal);
            if (!valid() || controller.signal.aborted) return;
            // An order acknowledgement owns only order, never title/content/revision.
            const positions = new Map(draft.orderedIds.map((id, index) => [id, index]));
            client.setQueryData<PromptLibraryItem[]>(["canvas-prompt-library", accountId], previous => previous?.map(item => ({ ...item, sortOrder: positions.get(item.id) ?? item.sortOrder })));
            setDraft(null); setFailed(false); setMessage("顺序已保存");
        } catch (cause) {
            if (alive.current) {
                setFailed(true);
                setMessage(cause instanceof PlatformHttpError ? cause.message : "顺序保存结果待确认，请重试保存或读取最新顺序");
            }
        } finally { operation.current = null; if (alive.current) setBusy(false); }
    };
    const readLatest = async () => {
        if (operation.current || !valid()) return;
        const controller = new AbortController(); operation.current = controller;
        setBusy(true);
        try {
            await client.cancelQueries({ queryKey: ["canvas-prompt-library", accountId] });
            const before = client.getQueryData<PromptLibraryItem[]>(["canvas-prompt-library", accountId]) || [];
            const latest = await listPromptLibrary(controller.signal);
            if (!valid() || controller.signal.aborted) return;
            const current = client.getQueryData<PromptLibraryItem[]>(["canvas-prompt-library", accountId]) || [];
            client.setQueryData(["canvas-prompt-library", accountId], mergePromptLibraryRead(before, current, latest));
            setDraft(null); setFailed(false); setMessage("已读取最新顺序，可以重新整理");
        } catch { if (alive.current) setMessage("读取失败，当前顺序已保留，请重试"); }
        finally { operation.current = null; if (alive.current) setBusy(false); }
    };
    // Persist the drop as one order operation, including when the panel closes.
    useEffect(() => {
        if (dirty && !busy && !failed && !stale) void save();
    }, [draft, dirty, busy, failed, stale]);
    return { orderedIds, dirty, busy, failed, stale, message, move, save, readLatest };
}
