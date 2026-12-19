import { type ReactNode, type CSSProperties } from "react";
import { Tooltip } from "antd";
import { RefreshCw, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AnimatedThemeToggler, getNextTheme } from "@/components/ui/animated-theme-toggler";
import { VersionReleaseModal } from "@/components/layout/version-release-modal";
import { changeAppLocale, type AppLocale } from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { formatQiguangPrice, QIGUANG_CHANNEL_ID } from "@/lib/qiguang-relay-preset";
import { useConfigStore } from "@/stores/use-config-store";
import { useQiguangBalanceStore } from "@/stores/use-qiguang-balance-store";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import { useThemeStore } from "@/stores/use-theme-store";

type UserStatusActionsProps = {
    showLanguage?: boolean;
    beforeTheme?: ReactNode;
    variant?: "default" | "canvas";
    compact?: boolean;
};

export function UserStatusActions({ showLanguage = true, beforeTheme, variant = "default", compact = false }: UserStatusActionsProps) {
    const { i18n, t } = useTranslation();
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const channels = useConfigStore((state) => state.config.channels);
    const hasConfiguredKey = channels.some((ch) => ch.enabled !== false && Boolean(ch.apiKey?.trim()));
    const qiguangChannel = channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
    const hasQiguangKey = Boolean(qiguangChannel && qiguangChannel.enabled !== false && qiguangChannel.apiKey?.trim());
    const balanceStatus = useQiguangBalanceStore((state) => state.status);
    const balanceAmount = useQiguangBalanceStore((state) => state.balance);
    const currencySymbol = useQiguangBalanceStore((state) => state.currencySymbol);
    const unlimitedQuota = useQiguangBalanceStore((state) => state.unlimitedQuota);
    const balanceError = useQiguangBalanceStore((state) => state.errorMessage);
    const refreshBalance = useQiguangBalanceStore((state) => state.refreshBalance);

    const balanceLabel =
        balanceAmount !== null
            ? `栖光画境 ${formatQiguangPrice(balanceAmount, currencySymbol)}`
            : balanceStatus === "ready" && unlimitedQuota
              ? "栖光画境 无限额度"
              : balanceStatus === "loading"
                ? "栖光画境 查询中"
                : balanceStatus === "error"
                  ? "栖光画境 余额异常"
                  : "栖光画境";

    const balanceTooltip =
        balanceStatus === "error"
            ? `${balanceError || "余额查询失败"}，点击重试`
            : balanceAmount !== null
              ? `栖光中转站当前可用余额：${formatQiguangPrice(balanceAmount, currencySymbol)}（点击刷新）`
              : balanceStatus === "ready" && unlimitedQuota
                ? "当前密钥为无限额度，暂未获取到账号总余额（在中转站关闭「显示 Token 统计信息」或为密钥开启「允许查询用户额度」后即可显示，点击刷新）"
                : "点击刷新栖光中转站余额";

    const canvasTheme = canvasThemes[theme];
    const nextTheme = getNextTheme(theme);
    const themeToggleLabel = t(nextTheme === "dark" ? "topNav.darkTheme" : "topNav.warmPaperTheme");
    const naturalIconClass =
        "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-600 transition-colors hover:bg-black/5 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-white/10 dark:hover:text-white [&_svg]:size-4";
    const iconStyle: CSSProperties | undefined = variant === "canvas" ? { color: canvasTheme.node.text } : undefined;
    const locale = i18n.resolvedLanguage as AppLocale;
    const nextLocale = locale === "zh-CN" ? "en-US" : "zh-CN";
    const languageLabel = t("topNav.switchLanguage", { language: t(nextLocale === "zh-CN" ? "locale.zhCN" : "locale.enUS") });

    return (
        <div className="inline-flex shrink-0 items-center gap-1.5">
            {showLanguage ? (
                <Tooltip title={languageLabel} mouseEnterDelay={0.2}>
                    <button
                        type="button"
                        className={`${naturalIconClass} text-[11px] font-semibold tracking-tight`}
                        style={iconStyle}
                        onClick={() => void changeAppLocale(nextLocale)}
                        aria-label={languageLabel}
                    >
                        {locale === "zh-CN" ? "中" : "EN"}
                    </button>
                </Tooltip>
            ) : null}
            {beforeTheme}
            <AnimatedThemeToggler
                theme={theme}
                targetTheme={getNextTheme(theme)}
                onThemeChange={setTheme}
                className={naturalIconClass}
                style={iconStyle}
                aria-label={themeToggleLabel}
                title={themeToggleLabel}
            />
            <VersionReleaseModal style={iconStyle} />
            {hasQiguangKey ? (
                <Tooltip title={balanceTooltip} mouseEnterDelay={0.2}>
                    <button
                        type="button"
                        data-qiguang-balance
                        onClick={() => void refreshBalance({ force: true })}
                        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-stone-200 bg-white/80 px-2.5 text-xs font-medium tabular-nums text-stone-800 transition-colors hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900/80 dark:text-stone-100 dark:hover:bg-stone-800"
                        style={variant === "canvas" ? { color: canvasTheme.node.text, borderColor: canvasTheme.toolbar.border, background: canvasTheme.toolbar.panel } : undefined}
                        aria-label={balanceTooltip}
                    >
                        <RefreshCw className={`size-3 shrink-0 opacity-70 ${balanceStatus === "loading" ? "animate-spin" : ""}`} />
                        <span>{balanceLabel}</span>
                    </button>
                </Tooltip>
            ) : null}
            <Tooltip title={hasConfiguredKey ? "设置与模型配置" : "点击配置模型与 API Key"} mouseEnterDelay={0.2}>
                <button
                    type="button"
                    data-settings-trigger
                    onClick={() => useSettingsDialogStore.getState().open({ category: "models" })}
                    className="relative inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white/80 px-2.5 text-xs font-medium text-stone-800 transition-colors hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900/80 dark:text-stone-100 dark:hover:bg-stone-800"
                    style={variant === "canvas" ? { color: canvasTheme.node.text, borderColor: canvasTheme.toolbar.border, background: canvasTheme.toolbar.panel } : undefined}
                >
                    <Settings className="size-3.5 shrink-0" />
                    {!compact && <span>{hasConfiguredKey ? "设置" : "配置模型"}</span>}
                    {!hasConfiguredKey && <span className="size-2 rounded-full bg-amber-500" title="尚未填写 API Key" />}
                </button>
            </Tooltip>
        </div>
    );
}
