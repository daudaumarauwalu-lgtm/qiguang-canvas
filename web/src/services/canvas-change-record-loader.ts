import type { CanvasChangeRecord, CanvasChangeRecordPage, CanvasChangeRecordQuery } from "@/types/canvas-change-records";

export type CanvasChangeRecordQueryState = {
    projectId: string;
    /** 已应用的节点筛选；空串表示不过滤。 */
    filter: string;
};

export type CanvasChangeRecordsView = {
    records: CanvasChangeRecord[];
    nextCursor: string | null;
    loading: boolean;
    loadingMore: boolean;
    error?: string;
};

export const emptyCanvasChangeRecordsView: CanvasChangeRecordsView = { records: [], nextCursor: null, loading: false, loadingMore: false };

/**
 * 面板的按需分页读取：只负责请求顺序、取消和追加一致性。
 * 筛选或项目变化会作废旧的请求代次，旧页即使晚到也不会追加到新结果里。
 */
export function createCanvasChangeRecordLoader(dependencies: {
    load: (projectId: string, query: CanvasChangeRecordQuery, signal?: AbortSignal) => Promise<CanvasChangeRecordPage>;
    onChange: (view: CanvasChangeRecordsView) => void;
    onError: (error: unknown) => string;
    pageSize?: number;
}) {
    const pageSize = dependencies.pageSize || 30;
    let query: CanvasChangeRecordQueryState = { projectId: "", filter: "" };
    let epoch = 0;
    let view: CanvasChangeRecordsView = emptyCanvasChangeRecordsView;
    let controller: AbortController | undefined;

    const publish = (next: CanvasChangeRecordsView) => {
        view = next;
        dependencies.onChange(next);
    };

    /** 项目或筛选变化：作废旧请求代次并取消在途请求。 */
    function open(next: CanvasChangeRecordQueryState) {
        epoch += 1;
        controller?.abort();
        controller = undefined;
        query = next;
        publish({ ...emptyCanvasChangeRecordsView, loading: true });
        return load(false);
    }

    async function load(more: boolean) {
        const ticket = epoch;
        const current = query;
        const cursor = more ? view.nextCursor : null;
        if (!current.projectId) return;
        if (more && (!cursor || view.loadingMore)) return;
        const next = new AbortController();
        controller?.abort();
        controller = next;
        publish({ ...view, loading: !more, loadingMore: more, error: undefined });
        try {
            const page = await dependencies.load(current.projectId, { ...(current.filter ? { nodeId: current.filter } : {}), ...(cursor ? { before: cursor } : {}), limit: pageSize }, next.signal);
            // 已取消或代次/游标已变化的响应不进入结果，旧页不会污染新的筛选或项目。
            if (next.signal.aborted || ticket !== epoch || cursor !== view.nextCursor) return;
            publish({ records: more ? [...view.records, ...page.records] : page.records, nextCursor: page.nextCursor, loading: false, loadingMore: false });
        } catch (error) {
            if (next.signal.aborted || ticket !== epoch) return;
            publish({ ...view, loading: false, loadingMore: false, error: dependencies.onError(error) });
        }
    }

    return {
        getView: () => view,
        open,
        loadMore: () => load(true),
        dispose() {
            epoch += 1;
            controller?.abort();
            controller = undefined;
        },
    };
}
