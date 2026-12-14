type PasswordChangeDraft = {
    hasPassword: boolean;
    currentPassword: string;
    password: string;
    confirmation: string;
};

export function validatePasswordChange({ hasPassword, currentPassword, password, confirmation }: PasswordChangeDraft): string | null {
    if (hasPassword && !currentPassword) return "请输入旧密码";
    if (password.length < 8 || password.length > 72) return "新密码需要 8–72 个字符";
    if (password !== confirmation) return "两次输入的新密码不一致";
    return null;
}
