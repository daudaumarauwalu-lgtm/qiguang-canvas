import { App } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";

import { mergeCanvasCloudHistory } from "@/lib/canvas/canvas-cloud-continuity";
import { canSelectHistoryCard, canSelectHistoryResult, historyResultKey } from "@/lib/canvas/canvas-history-bulk-selection";
import { deleteSelectedCanvasHistoryResults, readAllCanvasNodeHistory } from "@/services/canvas-history-bulk";
import { chooseCanvasHistoryDownloadDirectory, downloadCanvasHistoryResult } from "@/services/canvas-history-download";
import type { CanvasGenerationCard } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";

type Selection = { type: "result"; record: GenerationHistoryRecord } | { type: "card"; cardId: string };
const cardKey = (id: string) => `card:${id}`;

export function useCanvasNodeHistoryBulk(input: {
    projectId: string;
    cloudProjectId?: string;
    nodeId: string;
    localResults: readonly GenerationHistoryRecord[];
    cards: readonly CanvasGenerationCard[];
    mediaScope: string;
    onDeleteCards?: (ids: string[]) => void;
    refresh: () => Promise<void>;
}) {
    const { message, modal } = App.useApp();
    const [filtering, setFiltering] = useState(false);
    const [selected, setSelected] = useState<Map<string, Selection>>(() => new Map());
    const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(() => new Set());
    const [allSelected, setAllSelected] = useState(false);
    const [busy, setBusy] = useState<"reading" | "downloading" | "deleting" | null>(null);
    const [progress, setProgress] = useState("");
    const [confirmOpen, setConfirmOpen] = useState(false);
    const abortRef = useRef<AbortController | null>(null);
    useEffect(() => () => abortRef.current?.abort(), []);

    const selectedResults = useMemo(() => [...selected.values()].flatMap((item) => item.type === "result" ? [item.record] : []), [selected]);
    const selectedCards = useMemo(() => [...selected.values()].flatMap((item) => item.type === "card" ? [item.cardId] : []), [selected]);
    const downloadableCount = selectedResults.filter(canSelectHistoryResult).length;

    const toggleFilter = () => {
        if (busy === "deleting") return;
        abortRef.current?.abort();
        abortRef.current = null;
        setBusy(null);
        setFiltering((value) => !value);
        setSelected(new Map());
        setAllSelected(false);
        setProgress("");
    };
    const toggleEntry = (key: string, item: Selection) => {
        if (busy) return;
        setSelected((current) => {
            const next = new Map(current);
            if (next.has(key)) next.delete(key);
            else next.set(key, item);
            return next;
        });
        setAllSelected(false);
    };
    const toggleResult = (record: GenerationHistoryRecord) => {
        if (canSelectHistoryResult(record)) toggleEntry(historyResultKey(record), { type: "result", record });
    };
    const toggleCard = (card: CanvasGenerationCard) => {
        if (canSelectHistoryCard(card)) toggleEntry(cardKey(card.id), { type: "card", cardId: card.id });
    };
    const toggleAll = async () => {
        if (busy) return;
        if (allSelected) {
            setSelected(new Map());
            setAllSelected(false);
            return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy("reading");
        setProgress("正在读取全部记录…");
        try {
            const cloud = input.cloudProjectId ? await readAllCanvasNodeHistory(input.cloudProjectId, input.nodeId, controller.signal) : [];
            if (controller.signal.aborted) return;
            const results = mergeCanvasCloudHistory(input.localResults, cloud, input.projectId, input.nodeId);
            const next = new Map<string, Selection>();
            for (const record of results) if (canSelectHistoryResult(record) && !hiddenKeys.has(historyResultKey(record))) next.set(historyResultKey(record), { type: "result", record });
            for (const card of input.cards) if (canSelectHistoryCard(card) && !hiddenKeys.has(cardKey(card.id))) next.set(cardKey(card.id), { type: "card", cardId: card.id });
            setSelected(next);
            setAllSelected(true);
        } catch (error) {
            if (!controller.signal.aborted) message.error(error instanceof Error ? error.message : "读取全部记录失败，请重试");
        } finally {
            if (abortRef.current === controller) {
                abortRef.current = null;
                setBusy(null);
                setProgress("");
            }
        }
    };
    const download = async () => {
        if (busy || !downloadableCount) return;
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy("downloading");
        let saved = 0;
        let handedOff = 0;
        let failed = 0;
        let failureMessage = "";
        try {
            const directory = await chooseCanvasHistoryDownloadDirectory();
            for (const [index, record] of selectedResults.entries()) {
                if (controller.signal.aborted) break;
                setProgress(`读取并保存 ${index + 1}/${selectedResults.length}`);
                try {
                    const result = await downloadCanvasHistoryResult(record, input.mediaScope, { signal: controller.signal, directory, index, interactive: false });
                    if (result === "saved") saved += 1;
                    else handedOff += 1;
                } catch (error) {
                    if (controller.signal.aborted) break;
                    failed += 1;
                    failureMessage = error instanceof Error ? error.message : "原件读取失败";
                }
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") controller.abort();
            else { failed += 1; failureMessage = error instanceof Error ? error.message : "无法打开保存目录"; }
        } finally {
            if (abortRef.current === controller) {
                abortRef.current = null;
                setBusy(null);
                setProgress("");
            }
        }
        const summary = `已保存 ${saved} 项${handedOff ? `，已交给浏览器保存 ${handedOff} 项` : ""}`;
        if (failed || controller.signal.aborted) message.warning(`${summary}${failed ? `，失败 ${failed} 项：${failureMessage}` : ""}${controller.signal.aborted ? "，其余已取消" : ""}`);
        else message.success(summary);
    };
    const confirmDelete = () => {
        if (busy || !selected.size) return;
        setConfirmOpen(true);
        modal.confirm({
            title: `删除选中的 ${selected.size} 条记录？`,
            content: "只移除这些历史记录；节点正在使用的画面和素材库收藏会保留。",
            okText: "确认删除",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onCancel: () => setConfirmOpen(false),
            onOk: async () => {
                setBusy("deleting");
                setProgress("正在核对历史…");
                try {
                    const result = await deleteSelectedCanvasHistoryResults({
                        cloudProjectId: input.cloudProjectId,
                        nodeId: input.nodeId,
                        selected: selectedResults,
                        localRecords: input.localResults,
                        onProgress: (done, total) => setProgress(`删除中 ${done}/${total}`),
                    });
                    input.onDeleteCards?.(selectedCards);
                    const deleted = new Set([...result.deletedKeys, ...selectedCards.map(cardKey)]);
                    setHiddenKeys((current) => new Set([...current, ...deleted]));
                    setSelected((current) => new Map([...current].filter(([key]) => !deleted.has(key))));
                    setAllSelected(false);
                    if (result.failedKeys.size) message.warning(`已删除 ${deleted.size} 项，${result.failedKeys.size} 项未删除，可重试`);
                    else message.success(`已删除 ${deleted.size} 项`);
                    if (deleted.size) await input.refresh().catch(() => message.warning("删除已保存，历史列表刷新失败，重新打开可重试"));
                } catch (error) {
                    message.error(error instanceof Error ? error.message : "删除失败，请重试");
                } finally {
                    setBusy(null);
                    setProgress("");
                    setConfirmOpen(false);
                }
            },
        });
    };
    return { filtering, selected, hiddenKeys, allSelected, busy, progress, confirmOpen, downloadableCount, toggleFilter, toggleResult, toggleCard, toggleAll, download, confirmDelete };
}
