import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

export type RechargeFaq = {
    id: string;
    title: string;
    content: string;
    sortOrder: number;
};

export async function readRechargeFaqs(signal?: AbortSignal): Promise<RechargeFaq[]> {
    const response = await fetch("/api/recharge/faqs", { credentials: "include", signal });
    const payload = await readPlatformJson<unknown>(response);
    if (!payload || typeof payload !== "object" || !Array.isArray((payload as { faqs?: unknown }).faqs)) throw platformResponseInvalid(response.status);
    const faqs = (payload as { faqs: unknown[] }).faqs;
    if (!faqs.every(isRechargeFaq)) throw platformResponseInvalid(response.status);
    return [...faqs].sort((left, right) => left.sortOrder - right.sortOrder);
}

function isRechargeFaq(value: unknown): value is RechargeFaq {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const item = value as Record<string, unknown>;
    return typeof item.id === "string" && Boolean(item.id.trim())
        && typeof item.title === "string" && Boolean(item.title.trim())
        && typeof item.content === "string" && Boolean(item.content.trim())
        && Number.isSafeInteger(item.sortOrder);
}
