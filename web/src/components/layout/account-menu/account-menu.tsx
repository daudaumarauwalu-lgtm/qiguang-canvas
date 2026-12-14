import { PLATFORM_BILLING_EVENT } from "@/services/api/platform-generation-billing";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { App, Avatar, Button, Dropdown, Typography, theme as antdTheme, type MenuProps } from "antd";
import { Coins, KeyRound, Link2, LogOut, RefreshCcw, Shield, SquareTerminal, UserRound } from "lucide-react";
import { AccountOtherMenu } from "./account-other-menu";

import { type PlatformSessionUser } from "@/services/api/platform-session";
import { readAccountProfile, type AccountProfile } from "@/services/api/platform-account";

import { buildAccountMenuItems, type AccountMenuItemKey } from "./account-menu-items";
import { mergeLateLoadedProfile, mergeSavedProfile, mergeSessionProfile } from "./account-profile-merge";
import { CreditLedgerModal } from "./credit-ledger-modal";
import { PasswordModal } from "./password-modal";
import { ProfileModal } from "./profile-modal";
import { QiguangAgentPanel } from "./qiguang-agent-panel";
import { useAccountProfileDraft } from "./use-account-profile-draft";

type AccountMenuProps = {
    user: PlatformSessionUser;
    compact?: boolean;
    dense?: boolean;
    canOpenAdmin: boolean;
    color?: CSSProperties["color"];
    logout: (destination?: "home" | "login") => Promise<boolean>;
    refreshSession: () => Promise<unknown>;
    onProfileSaved: (profile: Pick<AccountProfile, "id" | "name" | "image">) => void;
};

const menuIcons: Record<AccountMenuItemKey, ReactNode> = {
    bind: <Link2 className="size-4" />,
    agent: <SquareTerminal className="size-4 text-blue-500" />,
    profile: <UserRound className="size-4" />,
    password: <KeyRound className="size-4" />,
    admin: <Shield className="size-4" />,
    other: null,
    switch: <RefreshCcw className="size-4" />,
    logout: <LogOut className="size-4" />,
};

function initialProfile(user: PlatformSessionUser): AccountProfile {
    return {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: null,
        image: user.image || null,
        profile: null,
        role: user.role,
        credits: user.credits,
    };
}

function errorText(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}

export function AccountMenu({ user, compact = false, dense = false, canOpenAdmin, color, logout, refreshSession, onProfileSaved }: AccountMenuProps) {
    const { message } = App.useApp();
    const { token } = antdTheme.useToken();
    const [menuOpen, setMenuOpen] = useState(false);
    const [profileOpen, setProfileOpen] = useState(false);
    const [creditsOpen, setCreditsOpen] = useState(false);
    const [passwordOpen, setPasswordOpen] = useState(false);
    const [agentPanelOpen, setAgentPanelOpen] = useState(false);
    const [profile, setProfile] = useState<AccountProfile>(() => initialProfile(user));
    const [profileLoading, setProfileLoading] = useState(false);
    const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
    const menuTriggerRef = useRef<HTMLButtonElement>(null);
    const menuPopupRef = useRef<HTMLDivElement>(null);
    const loadedProfile = useRef(false);
    const profileRequest = useRef<Promise<void> | null>(null);
    const lifecycleGeneration = useRef(0);

    useEffect(
        () => () => {
            lifecycleGeneration.current += 1;
        },
        [],
    );

    useEffect(() => {
        if (!menuOpen) return;
        const closeOnExternalPointer = (event: PointerEvent) => {
            const path = event.composedPath();
            const trigger = menuTriggerRef.current;
            const popup = menuPopupRef.current;
            if ((trigger && path.includes(trigger)) || (popup && path.includes(popup))) return;
            setMenuOpen(false);
        };
        window.addEventListener("pointerdown", closeOnExternalPointer, true);
        return () => window.removeEventListener("pointerdown", closeOnExternalPointer, true);
    }, [menuOpen]);

    const handleProfileSaved = useCallback(
        (saved: AccountProfile) => {
            setProfile((current) => mergeSavedProfile(current, saved));
            onProfileSaved({ id: saved.id, name: saved.name, image: saved.image });
            // This refreshes the small header copy only. The local draft remains authoritative while its modal is mounted.
            void refreshSession();
        },
        [onProfileSaved, refreshSession],
    );
    const handleCreditsLoaded = useCallback((currentCredits: number) => {
        setProfile((current) => ({ ...current, credits: currentCredits }));
    }, []);

    const draftState = useAccountProfileDraft({
        accountId: user.id,
        initial: { name: profile.name, profile: profile.profile, image: profile.image },
        serverProfile: profile,
        onSaved: handleProfileSaved,
    });

    useEffect(() => {
        setProfile((current) => mergeSessionProfile(current, user));
    }, [user.id, user.name, user.email, user.image, user.role, user.credits]);

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        const refresh = () => { clearTimeout(timer); timer = setTimeout(() => void refreshSession(), 150); };
        window.addEventListener(PLATFORM_BILLING_EVENT, refresh);
        return () => { clearTimeout(timer); window.removeEventListener(PLATFORM_BILLING_EVENT, refresh); };
    }, [refreshSession]);

    const ensureProfile = useCallback(() => {
        if (loadedProfile.current) return Promise.resolve();
        if (profileRequest.current) return profileRequest.current;
        const generation = lifecycleGeneration.current;
        setProfileLoading(true);
        setProfileLoadError(null);
        const request = readAccountProfile()
            .then((loaded) => {
                if (generation !== lifecycleGeneration.current || loaded.id !== user.id) return;
                loadedProfile.current = true;
                const draftStatus = draftState.controller.getSnapshot().status;
                setProfile((current) => {
                    const shared = { ...loaded, hasPassword: loaded.hasPassword ?? current.hasPassword };
                    return draftStatus === "idle" ? shared : mergeLateLoadedProfile(current, shared);
                });
            })
            .catch((error) => {
                if (generation === lifecycleGeneration.current) setProfileLoadError(errorText(error, "个人资料读取失败，请重试"));
            })
            .finally(() => {
                if (generation === lifecycleGeneration.current) setProfileLoading(false);
                if (profileRequest.current === request) profileRequest.current = null;
            });
        profileRequest.current = request;
        return request;
    }, [draftState.controller, user.id]);

    const openProfile = () => {
        setMenuOpen(false);
        setProfileOpen(true);
        void ensureProfile();
    };

    const openPassword = () => {
        setMenuOpen(false);
        setPasswordOpen(true);
        void ensureProfile();
    };

    const flushBeforeAccountAction = async () => {
        const saved = await draftState.controller.flush();
        if (saved) return true;
        setMenuOpen(false);
        setProfileOpen(true);
        message.error("个人资料尚未保存，请重试后再继续");
        return false;
    };

    const exitAccount = async (switchAccount: boolean) => {
        if (!(await flushBeforeAccountAction())) return;
        if (!(await logout(switchAccount ? "login" : "home"))) {
            message.error("退出失败，你的当前工作仍然保留，请重试");
            return;
        }
        setMenuOpen(false);
    };

    const handleMenuAction = ({ key }: { key: string }) => {
        if (key === "agent") {
            setMenuOpen(false);
            setAgentPanelOpen(true);
        } else if (key === "profile") openProfile();
        else if (key === "password") openPassword();
        else if (key === "switch") void exitAccount(true);
        else if (key === "logout") void exitAccount(false);
    };

    const items = useMemo<MenuProps["items"]>(() => {
        const result: NonNullable<MenuProps["items"]> = [];
        for (const item of buildAccountMenuItems(canOpenAdmin)) {
            if (item.dividerBefore) result.push({ type: "divider" });
            result.push({
                key: item.key,
                icon: menuIcons[item.key],
                disabled: item.disabled,
                danger: item.danger,
                label: item.key === "other" ? <AccountOtherMenu active={menuOpen} /> : item.href ? (
                    <a href={item.href} target={item.target} rel={item.rel}>
                        {item.label}
                    </a>
                ) : (
                    item.label
                ),
            });
        }
        return result;
    }, [canOpenAdmin, menuOpen]);

    const displayName = draftState.draft.name || user.email || `账号 ${user.id.slice(0, 8)}`;
    const displayAccount = profile.email || profile.phone || `账号 ${user.id.slice(0, 8)}`;
    const credits = profile.credits;

    const menuHeader = (
        <div className="border-b px-4 py-4" style={{ borderColor: token.colorBorderSecondary }}>
            <div className="flex min-w-0 items-center gap-3">
                <button type="button" className="shrink-0 rounded-full" aria-label="打开个人资料" onClick={openProfile}>
                    <Avatar size={48} src={draftState.draft.image || undefined} icon={<UserRound />} />
                </button>
                <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold" title={displayName}>
                        {displayName}
                    </div>
                    <Typography.Text className="block truncate text-xs" type="secondary" title={displayAccount}>
                        {displayAccount}
                    </Typography.Text>
                    <Button
                        type="link"
                        size="small"
                        className="mt-1 h-auto p-0"
                        icon={<Coins className="size-3.5" />}
                        onClick={() => {
                            setMenuOpen(false);
                            setCreditsOpen(true);
                        }}
                    >
                        {credits.toLocaleString()} 积分 · 查看明细
                    </Button>
                </div>
            </div>
        </div>
    );

    return (
        <>
            <Dropdown
                destroyOnHidden
                trigger={["click"]}
                placement="bottomRight"
                align={{ overflow: { shiftX: 8, shiftY: 8, adjustX: true, adjustY: true } }}
                open={menuOpen}
                onOpenChange={(open) => {
                    setMenuOpen(open);
                    if (open) void ensureProfile();
                }}
                menu={{ items, onClick: handleMenuAction }}
                popupRender={(menu) => (
                    <div ref={menuPopupRef} data-account-menu-popup className="w-[304px] max-w-[calc(100vw-16px)] rounded-xl border" style={{ background: token.colorBgElevated, borderColor: token.colorBorderSecondary, boxShadow: token.boxShadowSecondary }}>
                        {menuHeader}
                        {menu}
                    </div>
                )}
            >
                <button
                    ref={menuTriggerRef}
                    type="button"
                    className={`inline-flex shrink-0 items-center justify-center rounded-lg border text-left transition-colors hover:bg-black/5 dark:hover:bg-white/10 ${dense ? "max-w-40 gap-1.5" : "max-w-44 gap-2"} ${compact ? dense ? "size-9 p-0.5" : "size-11 p-1" : dense ? "h-9 px-1.5" : "px-2 py-1"}`}
                    style={{ color, borderColor: token.colorBorderSecondary, background: token.colorBgContainer }}
                    aria-label={`账号菜单，${displayName}，${credits} 积分`}
                    aria-haspopup="menu"
                >
                    <Avatar size={dense ? compact ? 24 : 26 : 30} src={draftState.draft.image || undefined} icon={<UserRound />} className="shrink-0" />
                    <span className={compact ? "hidden" : "min-w-0 leading-tight"}>
                        <span className={`block truncate text-xs font-medium ${dense ? "max-w-24" : "max-w-28"}`} title={displayName}>
                            {displayName}
                        </span>
                        <span className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-[11px] opacity-70">
                            <Coins className="size-3 shrink-0" />
                            {credits.toLocaleString()} 积分
                        </span>
                    </span>
                </button>
            </Dropdown>

            <ProfileModal
                open={profileOpen}
                accountProfile={profile}
                loading={profileLoading}
                loadError={profileLoadError}
                draftState={draftState}
                controller={draftState.controller}
                onRetryLoad={() => void ensureProfile()}
                onClose={() => setProfileOpen(false)}
            />
            <CreditLedgerModal open={creditsOpen} fallbackCredits={credits} onCreditsLoaded={handleCreditsLoaded} onClose={() => setCreditsOpen(false)} />
            <PasswordModal
                open={passwordOpen}
                hasPassword={profile.hasPassword !== false}
                onPasswordSet={() => {
                    setProfile((current) => ({ ...current, hasPassword: true }));
                    message.success("密码已保存");
                }}
                onClose={() => setPasswordOpen(false)}
            />
            <QiguangAgentPanel open={agentPanelOpen} onClose={() => setAgentPanelOpen(false)} />
        </>
    );
}
