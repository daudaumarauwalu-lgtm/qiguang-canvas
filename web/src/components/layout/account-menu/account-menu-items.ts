export type AccountMenuItemKey = "bind" | "agent" | "profile" | "password" | "admin" | "other" | "switch" | "logout";

export type AccountMenuItemModel = {
    key: AccountMenuItemKey;
    label: string;
    disabled?: boolean;
    danger?: boolean;
    dividerBefore?: boolean;
    href?: string;
    target?: "_blank";
    rel?: "noopener";
};

export function buildAccountMenuItems(canOpenAdmin: boolean): AccountMenuItemModel[] {
    const items: AccountMenuItemModel[] = [
        { key: "bind", label: "绑定账号", disabled: true },
        { key: "agent", label: "栖光Plugin/cli" },
        { key: "profile", label: "个人资料" },
        { key: "password", label: "更改密码" },
    ];

    if (canOpenAdmin) {
        items.push({
            key: "admin",
            label: "管理后台",
            href: "/manage/models",
            target: "_blank",
            rel: "noopener",
        });
    }

    items.push({ key: "other", label: "其他" }, { key: "switch", label: "切换账号", dividerBefore: true }, { key: "logout", label: "退出登录", danger: true });
    return items;
}
