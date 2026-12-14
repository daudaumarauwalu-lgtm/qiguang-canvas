import { parseRechargePackage, type RechargePackage } from "./platform-recharge";
import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

export type RechargeModelPriceOption = {
    id: string;
    resolution: string;
    mode: "standard" | "video_input";
    modeLabel: string;
    creditLabel: string;
    yuanLabel: string;
    details: string[];
};
export type RechargeModelPriceVersion = {
    id: string;
    name: string;
    options: RechargeModelPriceOption[];
    unavailableReason?: string;
};
export type RechargeModelPrice = {
    id: string;
    name: string;
    type: "image" | "video";
    versions: RechargeModelPriceVersion[];
};
export type RechargeModelPriceResponse = {
    package: RechargePackage;
    calculatedAt: string;
    models: RechargeModelPrice[];
};

const nonEmptyText = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function parseOption(value: unknown): RechargeModelPriceOption {
    const item = record(value);
    if (
        !item ||
        !nonEmptyText(item.id) ||
        !nonEmptyText(item.resolution) ||
        !nonEmptyText(item.modeLabel) ||
        !nonEmptyText(item.creditLabel) ||
        !nonEmptyText(item.yuanLabel) ||
        !["standard", "video_input"].includes(String(item.mode)) ||
        !Array.isArray(item.details) ||
        item.details.some((detail) => !nonEmptyText(detail))
    )
        throw platformResponseInvalid(200);
    return { id: item.id, resolution: item.resolution, mode: item.mode as RechargeModelPriceOption["mode"], modeLabel: item.modeLabel, creditLabel: item.creditLabel, yuanLabel: item.yuanLabel, details: item.details };
}

function parseVersion(value: unknown): RechargeModelPriceVersion {
    const item = record(value);
    if (!item || !nonEmptyText(item.id) || typeof item.name !== "string" || !Array.isArray(item.options) || (item.unavailableReason !== undefined && !nonEmptyText(item.unavailableReason))) throw platformResponseInvalid(200);
    return { id: item.id, name: item.name, options: item.options.map(parseOption), ...(item.unavailableReason ? { unavailableReason: item.unavailableReason } : {}) };
}

function parseModel(value: unknown): RechargeModelPrice {
    const item = record(value);
    if (!item || !nonEmptyText(item.id) || !nonEmptyText(item.name) || !["image", "video"].includes(String(item.type)) || !Array.isArray(item.versions)) throw platformResponseInvalid(200);
    return { id: item.id, name: item.name, type: item.type as RechargeModelPrice["type"], versions: item.versions.map(parseVersion) };
}

export function parseRechargeModelPriceResponse(value: unknown): RechargeModelPriceResponse {
    const response = record(value);
    if (!response || !nonEmptyText(response.calculatedAt) || !Number.isFinite(Date.parse(response.calculatedAt)) || !Array.isArray(response.models)) throw platformResponseInvalid(200);
    return { package: parseRechargePackage(response.package), calculatedAt: response.calculatedAt, models: response.models.map(parseModel) };
}

export async function readRechargeModelPrices(packageId: string, signal?: AbortSignal): Promise<RechargeModelPriceResponse> {
    if (!nonEmptyText(packageId)) throw platformResponseInvalid(400);
    const query = new URLSearchParams({ packageId });
    const response = await fetch(`/api/recharge/model-prices?${query}`, { credentials: "include", signal });
    const parsed = parseRechargeModelPriceResponse(await readPlatformJson<unknown>(response));
    if (parsed.package.id !== packageId) throw platformResponseInvalid(200);
    return parsed;
}
