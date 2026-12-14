import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

export type RechargePackage = {
    id: string;
    name: string;
    description: string | null;
    packageType: "fixed" | "custom";
    amountFen: number;
    currency: string;
    creditsPerYuan: number;
    grantCredits: number;
    bonusCredits: number;
    totalCredits: number;
    creditYuanRate?: string | null;
    cloudStorageGb?: number;
    creditValidityDays?: number;
    storageValidityDays?: number;
    pricingRevision: string;
};
export type RechargeCatalog = {
    packages: RechargePackage[];
    customAmount: { minYuan: number; maxYuan: number; wholeYuanOnly: boolean };
};
export type RechargeOrder = {
    orderNo: string;
    status: "pending" | "paid" | "credited" | "closed" | "failed" | "refunded";
    amountFen: number;
    credits: number;
    codeUrl: string | null;
    expiresAt: string;
    paidAt?: string | null;
    creditedAt?: string | null;
};
export type RechargeOrderInput = { packageId: string; customAmountYuan?: number; expectedPricingRevision: string };

const orderStates = new Set(["pending", "paid", "credited", "closed", "failed", "refunded"]);
const nonnegativeInteger = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    return readPlatformJson<T>(await fetch(path, { credentials: "include", ...options }));
}

export async function readRechargePackages(signal?: AbortSignal): Promise<RechargeCatalog> {
    const catalog = await request<RechargeCatalog>("/api/recharge/packages?includeModelPrices=false", { signal });
    const rules = catalog?.customAmount;
    if (!Array.isArray(catalog?.packages) || !rules || !nonnegativeInteger(rules.minYuan) || !nonnegativeInteger(rules.maxYuan) || rules.minYuan > rules.maxYuan || typeof rules.wholeYuanOnly !== "boolean") {
        throw platformResponseInvalid(200);
    }
    return { packages: catalog.packages.map(parseRechargePackage), customAmount: { minYuan: rules.minYuan, maxYuan: rules.maxYuan, wholeYuanOnly: rules.wholeYuanOnly } };
}

export function parseRechargePackage(value: unknown): RechargePackage {
    if (!value || typeof value !== "object") throw platformResponseInvalid(200);
    const item = value as RechargePackage;
    if (
        typeof item.id !== "string" ||
        !item.id.trim() ||
        typeof item.name !== "string" ||
        !item.name.trim() ||
        !["fixed", "custom"].includes(item.packageType) ||
        item.currency !== "CNY" ||
        !nonnegativeInteger(item.amountFen) ||
        !nonnegativeInteger(item.totalCredits) ||
        !nonnegativeInteger(item.grantCredits) ||
        !nonnegativeInteger(item.bonusCredits) ||
        !Number.isSafeInteger(item.creditsPerYuan) ||
        item.creditsPerYuan <= 0 ||
        item.totalCredits !== item.grantCredits + item.bonusCredits ||
        (item.packageType === "fixed" && (!item.amountFen || !item.totalCredits)) ||
        typeof item.pricingRevision !== "string" ||
        !item.pricingRevision.trim() ||
        item.pricingRevision.length > 200 ||
        !(item.description === null || typeof item.description === "string") ||
        !(item.cloudStorageGb === undefined || (nonnegativeInteger(item.cloudStorageGb) && item.cloudStorageGb > 0)) ||
        !(item.creditValidityDays === undefined || (Number.isSafeInteger(item.creditValidityDays) && item.creditValidityDays > 0)) ||
        !(item.storageValidityDays === undefined || (Number.isSafeInteger(item.storageValidityDays) && item.storageValidityDays > 0)) ||
        !(item.creditYuanRate == null || (typeof item.creditYuanRate === "string" && /^\d+\.\d{6}$/.test(item.creditYuanRate)))
    ) {
        throw platformResponseInvalid(200);
    }
    return {
        id: item.id,
        name: item.name,
        description: item.description,
        packageType: item.packageType,
        amountFen: item.amountFen,
        currency: item.currency,
        creditsPerYuan: item.creditsPerYuan,
        grantCredits: item.grantCredits,
        bonusCredits: item.bonusCredits,
        totalCredits: item.totalCredits,
        creditYuanRate: item.creditYuanRate ?? null,
        cloudStorageGb: item.cloudStorageGb,
        creditValidityDays: item.creditValidityDays,
        storageValidityDays: item.storageValidityDays,
        pricingRevision: item.pricingRevision,
    };
}

function readOrder(payload: { order: RechargeOrder }): RechargeOrder {
    const order = payload?.order;
    if (
        !order ||
        typeof order.orderNo !== "string" ||
        !order.orderNo ||
        !orderStates.has(order.status) ||
        !nonnegativeInteger(order.amountFen) ||
        !nonnegativeInteger(order.credits) ||
        typeof order.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(order.expiresAt)) ||
        !(order.codeUrl === null || typeof order.codeUrl === "string")
    ) {
        throw platformResponseInvalid(200);
    }
    return order;
}

export async function createRechargeOrder(input: RechargeOrderInput): Promise<RechargeOrder> {
    // The server chooses the account and calculates the amount and credits from its live package.
    // Do not automatically replay this POST: the payment API has no client idempotency key.
    if (typeof input.expectedPricingRevision !== "string" || !input.expectedPricingRevision.trim()) {
        throw new Error("套餐信息需要更新，请重新读取后选择");
    }
    const body: RechargeOrderInput = { packageId: input.packageId, expectedPricingRevision: input.expectedPricingRevision };
    if (input.customAmountYuan !== undefined) body.customAmountYuan = input.customAmountYuan;
    return readOrder(await request("/api/recharge/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

export async function readRechargeOrder(orderNo: string, signal?: AbortSignal): Promise<RechargeOrder> {
    return readOrder(await request(`/api/recharge/orders/${encodeURIComponent(orderNo)}`, { signal }));
}

export async function closeRechargeOrder(orderNo: string): Promise<RechargeOrder> {
    return readOrder(await request(`/api/recharge/orders/${encodeURIComponent(orderNo)}/close`, { method: "POST" }));
}
