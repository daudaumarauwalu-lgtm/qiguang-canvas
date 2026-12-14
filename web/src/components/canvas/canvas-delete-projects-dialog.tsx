import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Modal, Progress } from "antd";
import type { CanvasLibraryProject } from "@/pages/canvas/hooks/use-canvas-project-library";
import type { CanvasProjectDeleteResult } from "@/services/canvas-project-deletion";

export function CanvasDeleteProjectsDialog({
    entries,
    onCancel,
    onConfirm,
    onComplete,
}: {
    entries: CanvasLibraryProject[];
    onCancel: () => void;
    onConfirm: (entries: CanvasLibraryProject[], progress: (done: number, total: number) => void) => Promise<CanvasProjectDeleteResult[]>;
    onComplete: (results: CanvasProjectDeleteResult[]) => void;
}) {
    const { message } = App.useApp();
    const pending = useRef(false);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const [saving, setSaving] = useState(false);
    const [completed, setCompleted] = useState(0);
    const [results, setResults] = useState<CanvasProjectDeleteResult[]>();

    const confirm = async () => {
        if (!entries.length || pending.current || results) return;
        pending.current = true;
        setSaving(true);
        try {
            const result = await onConfirm(entries, (done) => setCompleted(done));
            if (!mounted.current) return;
            onComplete(result);
            if (result.every((item) => item.deleted && !item.reason)) {
                onCancel();
                message.success(`已从本地删除 ${result.length} 个项目`);
            } else {
                setResults(result);
            }
        } catch (error) {
            if (mounted.current) message.error(error instanceof Error ? error.message : "删除项目失败，请稍后重试");
        } finally {
            pending.current = false;
            if (mounted.current) setSaving(false);
        }
    };

    const deleted = results?.filter((item) => item.deleted).length || 0;
    return (
        <Modal
            title={results ? "删除结果" : `删除 ${entries.length} 个本地项目？`}
            open
            centered
            maskClosable={!saving}
            closable={!saving}
            onCancel={() => {
                if (!pending.current) onCancel();
            }}
            footer={
                results ? (
                    <Button type="primary" onClick={onCancel}>
                        知道了
                    </Button>
                ) : (
                    <>
                        <Button disabled={saving} onClick={onCancel}>
                            取消
                        </Button>
                        <Button danger type="primary" loading={saving} onClick={() => void confirm()}>
                            确认删除 {entries.length} 个
                        </Button>
                    </>
                )
            }
        >
            {results ? (
                <Alert type="warning" showIcon title={`已删除 ${deleted} 个，未删除 ${results.length - deleted} 个`} description="请查看下方提示。" />
            ) : (
                <>
                    <p>删除后将从本地移除该画布工程，无法自动撤销。</p>
                    <p className="mt-2 text-sm opacity-65">如果以后还需要用到它，建议先点击项目卡片上的“导出备份 (.zip)”保存到电脑其他文件夹。</p>
                </>
            )}
            <ul className="my-4 max-h-60 space-y-2 overflow-auto rounded-lg border border-current/10 p-3 text-sm">
                {(results || entries).map((item) => (
                    <li key={item.key} className="break-words">
                        <span className="font-medium">{item.title}</span>
                        {"deleted" in item && <p className="mt-1 text-xs opacity-65">{item.reason || (item.deleted ? "已删除" : "未删除")}</p>}
                    </li>
                ))}
            </ul>
            {saving && (
                <div role="status">
                    <Progress percent={Math.round((completed / entries.length) * 100)} showInfo={false} />
                    <p>正在处理 {completed} / {entries.length}</p>
                </div>
            )}
        </Modal>
    );
}
