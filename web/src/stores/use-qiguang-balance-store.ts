import { create } from "zustand";

import { QIGUANG_CHANNEL_ID, QIGUANG_RECHARGE_WECHAT, QIGUANG_RELAY_BASE_URL } from "@/lib/qiguang-relay-preset";
import { useConfigStore, withLocalProxy } from "@/stores/use-config-store";

export type QiguangBalanceStatus = "idle" | "loading" | "ready" | "error";

export type QiguangStatusMeta = {
    quotaPerUnit: number;
    exchangeRate: number;
    currencySymbol: string;
    quotaDisplayType?: string;
};

export type QiguangBalanceResult = {
    balance: number | null;
    currencySymbol: string;
    unlimitedQuota: boolean;
    tokenName: string;
    balanceSource?: "user" | "token" | "billing";
};

const DEFAULT_STATUS_META: QiguangStatusMeta = {
    quotaPerUnit: 500000,
    exchangeRate: 1,
    currencySymbol: "¥",
    quotaDisplayType: "",
};

const NEW_API_UNLIMITED_BILLING_SENTINEL = 99999999;

const roundBalance = (v: number) => Math.round(Math.max(0, v) * 10000) / 10000;

const STATUS_CACHE_TTL_MS = 10 * 60 * 1000;
const statusMetaCache = new Map<string, { meta: QiguangStatusMeta; fetchedAt: number }>();

export function parseQiguangBalancePayload(
    payload: unknown,
    options?: Partial<QiguangStatusMeta>,
): QiguangBalanceResult | null {
    if (!payload || typeof payload !== "object") return null;
    const obj = payload as Record<string, unknown>;
    const quotaPerUnit =
        typeof options?.quotaPerUnit === "number" && Number.isFinite(options.quotaPerUnit) && options.quotaPerUnit > 0
            ? options.quotaPerUnit
            : DEFAULT_STATUS_META.quotaPerUnit;
    const exchangeRate =
        typeof options?.exchangeRate === "number" && Number.isFinite(options.exchangeRate) && options.exchangeRate > 0
            ? options.exchangeRate
            : DEFAULT_STATUS_META.exchangeRate;
    const currencySymbol = String(options?.currencySymbol || DEFAULT_STATUS_META.currencySymbol).trim() || "¥";

    const data = obj.data && typeof obj.data === "object" && !Array.isArray(obj.data) ? (obj.data as Record<string, unknown>) : null;
    if (data) {
        const unlimitedQuota = data.unlimited_quota === true;
        const tokenName = typeof data.name === "string" ? data.name.trim() : "";
        const userQuota =
            data.user_quota && typeof data.user_quota === "object" && !Array.isArray(data.user_quota)
                ? (data.user_quota as Record<string, unknown>)
                : null;
        const hasUserAvailable = userQuota !== null && typeof userQuota.total_available === "number" && Number.isFinite(userQuota.total_available);
        const hasTokenAvailable = typeof data.total_available === "number" && Number.isFinite(data.total_available);

        if (hasUserAvailable) {
            const userBalance = roundBalance(((userQuota!.total_available as number) / quotaPerUnit) * exchangeRate);
            if (unlimitedQuota || !hasTokenAvailable) {
                return {
                    balance: userBalance,
                    currencySymbol,
                    unlimitedQuota,
                    tokenName,
                    balanceSource: "user",
                };
            }
            const tokenBalance = roundBalance(((data.total_available as number) / quotaPerUnit) * exchangeRate);
            return {
                balance: Math.min(tokenBalance, userBalance),
                currencySymbol,
                unlimitedQuota: false,
                tokenName,
                balanceSource: "token",
            };
        }

        if (hasTokenAvailable) {
            const tokenAvailable = data.total_available as number;
            if (unlimitedQuota && tokenAvailable <= 0) {
                return {
                    balance: null,
                    currencySymbol,
                    unlimitedQuota: true,
                    tokenName,
                    balanceSource: "token",
                };
            }
            return {
                balance: roundBalance((tokenAvailable / quotaPerUnit) * exchangeRate),
                currencySymbol,
                unlimitedQuota,
                tokenName,
                balanceSource: "token",
            };
        }
    }

    if (typeof obj.hard_limit_usd === "number" && Number.isFinite(obj.hard_limit_usd)) {
        if (obj.hard_limit_usd >= NEW_API_UNLIMITED_BILLING_SENTINEL) {
            return {
                balance: null,
                currencySymbol,
                unlimitedQuota: true,
                tokenName: "",
                balanceSource: "billing",
            };
        }
        const usedUnits = typeof obj.total_usage === "number" && Number.isFinite(obj.total_usage) ? obj.total_usage / 100 : 0;
        const displayType = String(options?.quotaDisplayType || "").trim().toUpperCase();
        const scale =
            displayType === "CUSTOM"
                ? exchangeRate
                : displayType === "TOKENS"
                  ? exchangeRate / quotaPerUnit
                  : 1;
        return {
            balance: roundBalance((obj.hard_limit_usd - usedUnits) * scale),
            currencySymbol,
            unlimitedQuota: false,
            tokenName: "",
            balanceSource: "billing",
        };
    }

    return null;
}

async function fetchQiguangStatusMeta(
    cleanBase: string,
    wrapProxy: (url: string) => string,
    signal?: AbortSignal,
): Promise<QiguangStatusMeta> {
    const cached = statusMetaCache.get(cleanBase);
    if (cached && Date.now() - cached.fetchedAt < STATUS_CACHE_TTL_MS) {
        return cached.meta;
    }
    try {
        const res = await fetch(wrapProxy(`${cleanBase}/api/status`), {
            method: "GET",
            headers: { Accept: "application/json" },
            signal,
        });
        if (!res.ok) return DEFAULT_STATUS_META;
        const json = (await res.json().catch(() => null)) as { data?: Record<string, unknown> } | null;
        const data = json?.data;
        if (!data || typeof data !== "object") return DEFAULT_STATUS_META;
        const quotaPerUnit =
            typeof data.quota_per_unit === "number" && Number.isFinite(data.quota_per_unit) && data.quota_per_unit > 0
                ? data.quota_per_unit
                : DEFAULT_STATUS_META.quotaPerUnit;
        const exchangeRate =
            typeof data.custom_currency_exchange_rate === "number" &&
            Number.isFinite(data.custom_currency_exchange_rate) &&
            data.custom_currency_exchange_rate > 0
                ? data.custom_currency_exchange_rate
                : DEFAULT_STATUS_META.exchangeRate;
        const currencySymbol =
            typeof data.custom_currency_symbol === "string" && data.custom_currency_symbol.trim()
                ? data.custom_currency_symbol.trim()
                : DEFAULT_STATUS_META.currencySymbol;
        const quotaDisplayType =
            typeof data.quota_display_type === "string" ? data.quota_display_type.trim() : DEFAULT_STATUS_META.quotaDisplayType;
        const meta: QiguangStatusMeta = { quotaPerUnit, exchangeRate, currencySymbol, quotaDisplayType };
        statusMetaCache.set(cleanBase, { meta, fetchedAt: Date.now() });
        return meta;
    } catch {
        return DEFAULT_STATUS_META;
    }
}

async function fetchBillingAccountBalance(
    cleanBase: string,
    cleanKey: string,
    meta: QiguangStatusMeta,
    wrapProxy: (url: string) => string,
    signal?: AbortSignal,
): Promise<QiguangBalanceResult | null> {
    try {
        const headers = {
            Accept: "application/json",
            Authorization: `Bearer ${cleanKey}`,
        };
        const [subRes, usageRes] = await Promise.all([
            fetch(wrapProxy(`${cleanBase}/v1/dashboard/billing/subscription`), { method: "GET", headers, signal }),
            fetch(wrapProxy(`${cleanBase}/v1/dashboard/billing/usage`), { method: "GET", headers, signal }),
        ]);
        if (!subRes.ok || !usageRes.ok) return null;
        const [sub, usage] = (await Promise.all([
            subRes.json().catch(() => null),
            usageRes.json().catch(() => null),
        ])) as [Record<string, unknown> | null, Record<string, unknown> | null];
        if (!sub || !usage || sub.error || usage.error) return null;
        if (typeof sub.hard_limit_usd !== "number" || !Number.isFinite(sub.hard_limit_usd)) return null;
        if (typeof usage.total_usage !== "number" || !Number.isFinite(usage.total_usage)) return null;
        const parsed = parseQiguangBalancePayload(
            { hard_limit_usd: sub.hard_limit_usd, total_usage: usage.total_usage },
            meta,
        );
        return parsed && parsed.balance !== null ? parsed : null;
    } catch {
        return null;
    }
}

export async function fetchQiguangBalance(
    baseUrl: string,
    apiKey: string,
    wrapProxy: (url: string) => string = (u) => u,
): Promise<QiguangBalanceResult> {
    const cleanBase = (baseUrl || QIGUANG_RELAY_BASE_URL).trim().replace(/\/+$/, "");
    const cleanKey = apiKey.trim();
    if (!cleanKey) {
        throw new Error("未填写栖光中转站密钥");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("QIGUANG_BALANCE_TIMEOUT")), 12000);
    try {
        const meta = await fetchQiguangStatusMeta(cleanBase, wrapProxy, controller.signal);
        // Trailing slash avoids 301 redirect that could strip Authorization headers.
        const res = await fetch(wrapProxy(`${cleanBase}/api/usage/token/`), {
            method: "GET",
            headers: {
                Accept: "application/json",
                Authorization: `Bearer ${cleanKey}`,
            },
            signal: controller.signal,
        });
        const text = await res.text().catch(() => "");
        let payload: Record<string, unknown> = {};
        try {
            payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
            payload = {};
        }
        if (res.status === 401 || res.status === 403) {
            const detail = typeof payload.message === "string" && payload.message.trim() ? payload.message.trim() : "";
            throw new Error(detail || "密钥无效或已过期");
        }
        if (!res.ok) {
            const detail = typeof payload.message === "string" && payload.message.trim() ? payload.message.trim() : `HTTP ${res.status}`;
            throw new Error(`余额查询失败：${detail}`);
        }
        if (payload.success === false || payload.code === false) {
            const detail = typeof payload.message === "string" && payload.message.trim() ? payload.message.trim() : "余额查询失败";
            throw new Error(detail);
        }
        const parsed = parseQiguangBalancePayload(payload, meta);
        if (!parsed) {
            throw new Error("余额返回格式异常");
        }
        if (parsed.unlimitedQuota && parsed.balanceSource !== "user") {
            const billing = await fetchBillingAccountBalance(cleanBase, cleanKey, meta, wrapProxy, controller.signal);
            if (billing && billing.balance !== null) {
                return {
                    balance: billing.balance,
                    currencySymbol: billing.currencySymbol,
                    unlimitedQuota: true,
                    tokenName: parsed.tokenName,
                    balanceSource: "billing",
                };
            }
        }
        return parsed;
    } catch (error) {
        if (error instanceof Error && (error.name === "AbortError" || error.message.includes("QIGUANG_BALANCE_TIMEOUT"))) {
            throw new Error("余额查询超时");
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

type QiguangBalanceStore = {
    status: QiguangBalanceStatus;
    balance: number | null;
    currencySymbol: string;
    rechargeWechat: string;
    unlimitedQuota: boolean;
    tokenName: string;
    errorMessage: string;
    lastUpdatedAt: number | null;
    keyFingerprint: string;
    setRechargeWechat: (wechat: string) => void;
    refreshBalance: (options?: { force?: boolean }) => Promise<void>;
    reset: () => void;
};

let inFlightPromise: Promise<void> | null = null;
let inFlightFingerprint = "";

export const useQiguangBalanceStore = create<QiguangBalanceStore>((set, get) => ({
    status: "idle",
    balance: null,
    currencySymbol: "¥",
    rechargeWechat: QIGUANG_RECHARGE_WECHAT,
    unlimitedQuota: false,
    tokenName: "",
    errorMessage: "",
    lastUpdatedAt: null,
    keyFingerprint: "",
    setRechargeWechat: (wechat) => {
        const clean = String(wechat || "").trim();
        if (clean) set({ rechargeWechat: clean });
    },
    reset: () =>
        set({
            status: "idle",
            balance: null,
            currencySymbol: "¥",
            unlimitedQuota: false,
            tokenName: "",
            errorMessage: "",
            lastUpdatedAt: null,
            keyFingerprint: "",
        }),
    refreshBalance: async (options) => {
        const channel = useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
        const apiKey = String(channel?.apiKey || "").trim();
        const baseUrl = String(channel?.baseUrl || QIGUANG_RELAY_BASE_URL).trim();
        if (!channel || channel.enabled === false || !apiKey) {
            get().reset();
            return;
        }

        const fingerprint = `${baseUrl}|${apiKey}`;
        const state = get();
        if (inFlightPromise && inFlightFingerprint === fingerprint) {
            return inFlightPromise;
        }
        if (
            !options?.force &&
            state.keyFingerprint === fingerprint &&
            state.status === "ready" &&
            state.lastUpdatedAt !== null &&
            Date.now() - state.lastUpdatedAt < 5000
        ) {
            return;
        }

        const keyChanged = state.keyFingerprint !== fingerprint;
        set({
            status: "loading",
            errorMessage: "",
            ...(keyChanged ? { balance: null, keyFingerprint: fingerprint } : {}),
        });

        inFlightFingerprint = fingerprint;
        const task = fetchQiguangBalance(baseUrl, apiKey, withLocalProxy)
            .then((result) => {
                const latest = useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
                const latestKey = String(latest?.apiKey || "").trim();
                const latestBase = String(latest?.baseUrl || QIGUANG_RELAY_BASE_URL).trim();
                if (!latest || latest.enabled === false || `${latestBase}|${latestKey}` !== fingerprint) return;
                set({
                    status: "ready",
                    balance: result.balance,
                    currencySymbol: result.currencySymbol,
                    unlimitedQuota: result.unlimitedQuota,
                    tokenName: result.tokenName,
                    errorMessage: "",
                    lastUpdatedAt: Date.now(),
                    keyFingerprint: fingerprint,
                });
            })
            .catch((error) => {
                const latest = useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
                const latestKey = String(latest?.apiKey || "").trim();
                const latestBase = String(latest?.baseUrl || QIGUANG_RELAY_BASE_URL).trim();
                if (!latest || latest.enabled === false || `${latestBase}|${latestKey}` !== fingerprint) return;
                set({
                    status: "error",
                    errorMessage: error instanceof Error ? error.message : "余额查询失败",
                    keyFingerprint: fingerprint,
                });
            })
            .finally(() => {
                if (inFlightPromise === task) {
                    inFlightPromise = null;
                    inFlightFingerprint = "";
                }
            });

        inFlightPromise = task;
        return task;
    },
}));

let scheduledRefreshTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleQiguangBalanceRefresh(delayMs = 900) {
    if (typeof window === "undefined") return;
    if (scheduledRefreshTimer) clearTimeout(scheduledRefreshTimer);
    scheduledRefreshTimer = setTimeout(() => {
        scheduledRefreshTimer = null;
        void useQiguangBalanceStore.getState().refreshBalance({ force: true });
    }, delayMs);
}
