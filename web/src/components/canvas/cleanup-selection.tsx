import { useState } from "react";
import { Alert, Button } from "antd";
import type { CleanupResult } from "@/services/cleanup-batch";

export function useCleanupSelection(scope: string, eligibleIds: string[]) {
    const [state, setState] = useState<{ scope: string; keys: Set<string> }>();
    const selecting = state?.scope === scope;
    const ids = selecting ? eligibleIds.filter(id => state!.keys.has(id)) : [];
    const all = eligibleIds.length > 0 && ids.length === eligibleIds.length;
    return {
        selecting, ids, all,
        reset: () => setState(undefined),
        toggleMode: () => setState(selecting ? undefined : { scope, keys: new Set() }),
        toggle: (id: string) => setState(current => {
            if (current?.scope !== scope || !eligibleIds.includes(id)) return current;
            const keys = new Set(current.keys);
            if (keys.has(id)) keys.delete(id); else keys.add(id);
            return { scope, keys };
        }),
        toggleAll: () => setState({ scope, keys: new Set(all ? [] : eligibleIds) }),
        remove: (removed: string[]) => setState(current => current?.scope === scope
            ? { scope, keys: new Set([...current.keys].filter(id => !removed.includes(id))) } : current),
    };
}

export function CleanupSelectionActions({ selection, disabled, total, onDelete, label = "删除" }: {
    selection: ReturnType<typeof useCleanupSelection>; disabled: boolean; total: number; onDelete: () => void; label?: string;
}) {
    return <div className="flex flex-wrap items-center justify-between gap-2" aria-label="筛选与批量操作">
        <Button disabled={disabled || (!total && !selection.selecting)} type={selection.selecting ? "primary" : "default"} onClick={selection.toggleMode}>{selection.selecting ? "完成" : "筛选"}</Button>
        {selection.selecting && <>
            <span className="text-sm" aria-live="polite">已选 {selection.ids.length} 个</span>
            <Button disabled={disabled || !total} onClick={selection.toggleAll}>{selection.all ? "取消全选" : "全选"}</Button>
            <Button danger disabled={disabled || !selection.ids.length} onClick={onDelete}>{label}（{selection.ids.length}）</Button>
        </>}
    </div>;
}

export function CleanupResults({ results, accepted = false }: { results?: CleanupResult[]; accepted?: boolean }) {
    if (!results?.length) return null;
    const done = results.filter(item => item.status === "completed").length;
    const skipped = results.filter(item => item.status === "skipped").length;
    const failed = results.length - done - skipped;
    return <Alert className="my-3" type={failed || skipped ? "warning" : "success"} showIcon
        title={`${accepted ? "已提交" : "已删除"} ${done} 个，跳过 ${skipped} 个，未完成 ${failed} 个`}
        description={<><p>{accepted ? "已提交的项目会在后台继续处理；受保护素材仍会保留。" : "云空间按服务器实际结果刷新；未完成的素材仍保留在列表中。"}</p>
            {[...new Set(results.filter(item => item.status !== "completed").map(item => item.reason))].map(reason => <p key={reason}>{reason}</p>)}</>} />;
}
