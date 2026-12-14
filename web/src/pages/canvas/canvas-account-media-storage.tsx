import { useEffect, useState } from "react";
import { Alert, Button, Progress } from "antd";

import { formatAccountMediaStorageBytes, refreshAccountMediaStorage } from "@/services/account-media-storage";
import { useAccountMediaStorage } from "@/pages/canvas/hooks/use-account-media-storage";
import { CanvasAccountMediaCleanupDialog } from "@/pages/canvas/canvas-account-media-cleanup-dialog";

export function CanvasAccountMediaStorage() {
    const [cleanupUserId, setCleanupUserId] = useState<string>();
    const storage = useAccountMediaStorage();
    useEffect(() => setCleanupUserId(undefined), [storage.userId]);
    if (!storage.userId) return null;
    if (!storage.usage) {
        if (storage.status !== "unavailable") return null;
        return <Alert type="warning" showIcon message="暂时无法读取云空间" action={<Button size="small" onClick={() => void refreshAccountMediaStorage(storage.userId!, { fresh: true })}>重试</Button>} />;
    }

    const { usedBytes, limitBytes, full } = storage.usage;
    const percent = limitBytes === 0 ? 100 : Math.min(100, Math.round((usedBytes / limitBytes) * 100));
    return (
        <section aria-label="账号云空间" className="space-y-2 border-b border-stone-200 pb-5 dark:border-stone-800">
            <div className="flex items-center justify-between gap-3 text-sm">
                <span className="font-medium">账号云空间</span>
                <span className="flex items-center gap-3 text-stone-500"><span>{formatAccountMediaStorageBytes(usedBytes)} / {formatAccountMediaStorageBytes(limitBytes)}</span><Button size="small" onClick={() => setCleanupUserId(storage.userId)}>清理素材</Button></span>
            </div>
            <Progress percent={percent} showInfo={false} status={full ? "exception" : "normal"} size="small" />
            {full ? <Alert type="error" showIcon message="云空间已满" description="空间已满，暂不能提交新的上传或生成。请清理后再试。" /> : null}
            <CanvasAccountMediaCleanupDialog userId={storage.userId} open={cleanupUserId === storage.userId} onClose={() => setCleanupUserId(undefined)} />
        </section>
    );
}
