import { useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Typography } from "antd";

import { changeAccountPassword } from "@/services/api/platform-account";

import { validatePasswordChange } from "./password-validation";

type PasswordModalProps = {
    open: boolean;
    hasPassword: boolean;
    onPasswordSet: () => void;
    onClose: () => void;
};

export function PasswordModal({ open, hasPassword, onPasswordSet, onClose }: PasswordModalProps) {
    const [currentPassword, setCurrentPassword] = useState("");
    const [password, setPassword] = useState("");
    const [confirmation, setConfirmation] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const clearSensitiveFields = () => {
        setCurrentPassword("");
        setPassword("");
        setConfirmation("");
    };

    useEffect(() => {
        if (!open) {
            clearSensitiveFields();
            setError(null);
        }
    }, [open]);

    const submit = async () => {
        const validationError = validatePasswordChange({ hasPassword, currentPassword, password, confirmation });
        if (validationError) {
            setError(validationError);
            return;
        }
        setSaving(true);
        setError(null);
        try {
            await changeAccountPassword({ password, ...(hasPassword ? { currentPassword } : {}) });
            clearSensitiveFields();
            onPasswordSet();
            onClose();
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "密码保存失败，请检查后重试");
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            centered
            width={420}
            open={open}
            title={hasPassword ? "更改密码" : "设置密码"}
            onCancel={saving ? undefined : onClose}
            footer={
                <>
                    <Button disabled={saving} onClick={onClose}>
                        取消
                    </Button>
                    <Button type="primary" loading={saving} onClick={() => void submit()}>
                        {hasPassword ? "保存新密码" : "设置密码"}
                    </Button>
                </>
            }
        >
            <Typography.Paragraph type="secondary">{hasPassword ? "先验证旧密码，再设置一个 8–72 个字符的新密码。" : "当前账号还没有密码，请设置一个 8–72 个字符的密码。"}</Typography.Paragraph>
            <div className="space-y-4">
                {hasPassword ? (
                    <label className="block">
                        <span className="mb-1.5 block text-sm font-medium">旧密码</span>
                        <Input.Password autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
                    </label>
                ) : null}
                <label className="block">
                    <span className="mb-1.5 block text-sm font-medium">新密码</span>
                    <Input.Password autoComplete="new-password" maxLength={72} value={password} onChange={(event) => setPassword(event.target.value)} />
                </label>
                <label className="block">
                    <span className="mb-1.5 block text-sm font-medium">确认新密码</span>
                    <Input.Password autoComplete="new-password" maxLength={72} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} onPressEnter={() => void submit()} />
                </label>
                {error ? <Alert type="error" showIcon title={error} /> : null}
            </div>
        </Modal>
    );
}
