import { useState } from "react";
import { clearCanvasSaveTiming, isCanvasSaveTimingEnabled, readCanvasSaveTiming, setCanvasSaveTimingEnabled } from "@/services/canvas-save-timing";

const showCanvasSaveTimingDiagnostics = typeof window !== "undefined"
    && ["1", "record"].includes(new URLSearchParams(window.location.search).get("canvasSaveTiming") || "");

/** Internal opt-in view: recording never publishes React/store updates. */
export function CanvasSaveTimingDiagnostics() {
    if (!showCanvasSaveTimingDiagnostics) return null;
    return <CanvasSaveTimingDiagnosticsPanel />;
}

function CanvasSaveTimingDiagnosticsPanel() {
    const [enabled, setEnabled] = useState(isCanvasSaveTimingEnabled);
    const [report, setReport] = useState("");
    const refresh = () => {
        setEnabled(isCanvasSaveTimingEnabled());
        setReport(JSON.stringify(readCanvasSaveTiming(), null, 2));
    };
    const inspectReceipts = async () => {
        const { collectCanvasSaveReceiptDiagnostics } = await import('@/services/canvas-recovery-diagnostics');
        const receipts = await collectCanvasSaveReceiptDiagnostics().catch(() => 'unavailable');
        setReport(JSON.stringify({ ...readCanvasSaveTiming(), receipts }, null, 2));
    };
    return <details className="mt-2 text-xs" onToggle={event => { if (event.currentTarget.open) refresh(); }}>
        <summary className="cursor-pointer opacity-70">保存耗时诊断</summary>
        <p className="my-2 opacity-70">默认关闭，仅在当前标签页内记录；返回列表后仍可查看，刷新页面清空。记录区间可能重叠，不可相加。</p>
        <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded px-2 py-1 hover:bg-black/5 dark:hover:bg-white/10" onClick={() => { setCanvasSaveTimingEnabled(!isCanvasSaveTimingEnabled()); refresh(); }}>{enabled ? "停止记录" : "开始记录"}</button>
            <button type="button" className="rounded px-2 py-1 hover:bg-black/5 dark:hover:bg-white/10" onClick={refresh}>刷新报告</button>
            <button type="button" className="rounded px-2 py-1 hover:bg-black/5 dark:hover:bg-white/10" onClick={inspectReceipts}>另行核对保存回执</button>
            <button type="button" className="rounded px-2 py-1 hover:bg-black/5 dark:hover:bg-white/10" onClick={() => { clearCanvasSaveTiming(); refresh(); }}>清空报告</button>
        </div>
        <p className="mt-2 opacity-70">刷新报告只读取计时内存。保存结束后再核对回执，该操作会读取本机画布库，可能影响同时进行的耗时测量。canvasSaveTiming=record 可在首次账号就绪时记录启动；切换账号清空并停止记录。canonical-lock/read/submit 分别表示规范快照等锁、读取解析、提交处理；startup-check 的 reason 是恢复未能跳过的原因。</p>
        <p className="mt-2 opacity-70">copy-total：复制总等待；copy-read：读取完整原图；copy-cache：近期原图复用命中；clipboard-write：原图就绪后浏览器写入等待（不是操作系统独占耗时）；import-prepare：导入本机校验、存储与历史登记；manual-save：手动保存；leave：离开等待；commit-edit：提交当前编辑；local-save：本机保存；drain：执行保存循环；existing-runner / existing-cleanup：等待已有保存或清理；runner-lock：执行锁等待；media-prepare：素材准备；media-read / media-fetch / media-hash：原件读取、下载、校验（bytes为实际校验字节数）；queue-write：保存入队（含账本写入/锁）；save-call：含编辑权检查的保存调用；create-request / upload-request / save-request：创建画布、上传素材、保存文档的调用；cleanup：素材清理；cloud-confirm：本页确认。最多保留200条完成记录和64条进行中记录，dropped表示截断数量。cancelled表示停止观测或本次操作提前结束，不表示取消后台保存。未记录到的时间不能自动归因于服务器。</p>
        <textarea aria-label="保存耗时报告" readOnly value={report} className="mt-2 block h-48 w-full select-text bg-transparent font-mono text-xs" />
    </details>;
}
