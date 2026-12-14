import { useRef, useState, type ChangeEvent } from "react";
import { Avatar, Button, Input, Modal, Spin, Typography } from "antd";
import { Camera, CheckCircle2, CircleAlert, LoaderCircle, UserRound } from "lucide-react";

import { compressAccountAvatar } from "@/lib/account-avatar";
import type { AccountProfile } from "@/services/api/platform-account";

import type { ProfileDraftController, ProfileDraftSnapshot } from "./profile-draft-controller";

type ProfileModalProps = {
    open: boolean;
    accountProfile: AccountProfile | null;
    loading: boolean;
    loadError: string | null;
    draftState: ProfileDraftSnapshot;
    controller: ProfileDraftController;
    onRetryLoad: () => void;
    onClose: () => void;
};

export function ProfileModal({ open, accountProfile, loading, loadError, draftState, controller, onRetryLoad, onClose }: ProfileModalProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [avatarBusy, setAvatarBusy] = useState(false);
    const [avatarError, setAvatarError] = useState<string | null>(null);
    const [closing, setClosing] = useState(false);

    const requestClose = async () => {
        if (closing || avatarBusy) return;
        setClosing(true);
        const saved = await controller.flush();
        setClosing(false);
        if (saved) onClose();
    };

    const selectAvatar = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        setAvatarBusy(true);
        setAvatarError(null);
        try {
            const image = await compressAccountAvatar(file);
            controller.update({ image }, true);
        } catch (error) {
            setAvatarError(error instanceof Error ? error.message : "头像处理失败，请重新选择");
        } finally {
            setAvatarBusy(false);
        }
    };

    const status = draftState.status;
    return (
        <Modal centered width={440} open={open} title="个人资料" footer={null} maskClosable={false} closable={{ disabled: closing || avatarBusy }} onCancel={() => void requestClose()}>
            <div className="flex flex-col items-center pt-2">
                <button type="button" className="group relative rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current" aria-label="更换头像" disabled={avatarBusy} onClick={() => inputRef.current?.click()}>
                    <Avatar size={80} src={draftState.draft.image || undefined} icon={<UserRound />} />
                    <span className="absolute inset-0 flex items-center justify-center gap-1 rounded-full bg-black/55 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                        {avatarBusy ? <LoaderCircle className="size-4 animate-spin" /> : <Camera className="size-4" />}
                        {avatarBusy ? "处理中" : "更换"}
                    </span>
                </button>
                <input ref={inputRef} type="file" hidden accept="image/jpeg,image/png,image/gif,image/webp" onChange={(event) => void selectAvatar(event)} />
                <Typography.Text className="mt-2 text-center" type="secondary">
                    {accountProfile?.email || accountProfile?.phone || `账号 ${accountProfile?.id.slice(0, 8) || ""}`}
                </Typography.Text>
            </div>

            {loading ? (
                <div className="mt-4 flex justify-center">
                    <Spin size="small" />
                </div>
            ) : null}
            {loadError ? (
                <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-current/15 px-3 py-2 text-sm">
                    <span>{loadError}</span>
                    <Button type="link" size="small" onClick={onRetryLoad}>
                        重试读取
                    </Button>
                </div>
            ) : null}

            <div className="mt-5 space-y-4">
                <label className="block">
                    <span className="mb-1.5 block text-sm font-medium">名字</span>
                    <Input value={draftState.draft.name || ""} maxLength={50} showCount placeholder="输入你的名字" onChange={(event) => controller.update({ name: event.target.value })} onBlur={() => void controller.flush()} />
                </label>
                <label className="block">
                    <span className="mb-1.5 block text-sm font-medium">个人档案</span>
                    <Input.TextArea
                        value={draftState.draft.profile || ""}
                        maxLength={2000}
                        showCount
                        autoSize={{ minRows: 5, maxRows: 9 }}
                        placeholder="介绍一下你自己"
                        onChange={(event) => controller.update({ profile: event.target.value })}
                        onBlur={() => void controller.flush()}
                    />
                </label>
            </div>

            <div className="mt-4 flex min-h-8 items-center justify-between gap-3 text-sm">
                <Typography.Text type="secondary">填写后自动保存</Typography.Text>
                {status === "saving" ? (
                    <span className="inline-flex items-center gap-1.5">
                        <LoaderCircle className="size-4 animate-spin" />
                        保存中…
                    </span>
                ) : null}
                {status === "dirty" ? <Typography.Text type="secondary">等待保存…</Typography.Text> : null}
                {status === "saved" ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-600">
                        <CheckCircle2 className="size-4" />
                        已保存
                    </span>
                ) : null}
                {status === "error" ? (
                    <span className="inline-flex min-w-0 items-center gap-2 text-red-600">
                        <CircleAlert className="size-4 shrink-0" />
                        <span className="max-w-44 truncate" title={draftState.error || undefined}>
                            {draftState.error || "保存失败"}
                        </span>
                        <Button type="link" danger size="small" onClick={() => void controller.retry()}>
                            重试
                        </Button>
                    </span>
                ) : null}
            </div>
            {avatarError ? (
                <Typography.Text className="mt-2 block" type="danger">
                    {avatarError}
                </Typography.Text>
            ) : null}
        </Modal>
    );
}
