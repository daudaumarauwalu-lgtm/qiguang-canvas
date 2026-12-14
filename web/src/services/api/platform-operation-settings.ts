import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

export type PublicCanvasNotice = {
    id: string;
    title: string;
    body: string;
    createdAt: string;
    updatedAt: string;
};

export type PublicImportantReminder = {
    id: string;
    body: string;
    expiresAt: string | null;
    createdAt: string;
    updatedAt: string;
};

export type PublicCanvasOperationSettings = {
    community: {
        qrImageUrl: string | null;
        title: string;
        description: string;
    };
    notice: {
        enabled: boolean;
        items: PublicCanvasNotice[];
        pinnedItem: PublicCanvasNotice | null;
        importantReminders: PublicImportantReminder[];
    };
};

export async function readPublicCanvasOperationSettings(signal?: AbortSignal) {
    const payload = await readPlatformJson<{ settings?: unknown }>(await fetch("/api/operations/public-settings", { credentials: "include", signal }));
    return parsePublicCanvasOperationSettings(payload.settings);
}

export function parsePublicCanvasOperationSettings(value: unknown): PublicCanvasOperationSettings {
    if (!value || typeof value !== "object") throw platformResponseInvalid(200);
    const settings = value as Record<string, unknown>;
    const community = objectValue(settings.community);
    const notice = objectValue(settings.notice);
    if (!community || !notice) throw platformResponseInvalid(200);

    const items = arrayValue(notice.items).map(parseNotice).filter((item): item is PublicCanvasNotice => Boolean(item));
    const pinnedCandidate = parseNotice(notice.pinnedItem);
    const pinnedItem = pinnedCandidate && items.some((item) => item.id === pinnedCandidate.id) ? pinnedCandidate : null;
    const importantReminders = arrayValue(notice.importantReminders)
        .map(parseImportantReminder)
        .filter((item): item is PublicImportantReminder => Boolean(item));

    return {
        community: {
            qrImageUrl: safeImageUrl(community.qrImageUrl),
            title: textValue(community.title, 80),
            description: textValue(community.description, 240),
        },
        notice: {
            enabled: notice.enabled === true,
            items,
            pinnedItem,
            importantReminders,
        },
    };
}

function parseNotice(value: unknown): PublicCanvasNotice | null {
    const item = objectValue(value);
    if (!item) return null;
    const id = textValue(item.id, 160);
    const title = textValue(item.title, 120);
    const body = textValue(item.body, 2000);
    if (!id || (!title && !body)) return null;
    return {
        id,
        title,
        body,
        createdAt: dateValue(item.createdAt),
        updatedAt: dateValue(item.updatedAt),
    };
}

function parseImportantReminder(value: unknown): PublicImportantReminder | null {
    const item = objectValue(value);
    if (!item) return null;
    const id = textValue(item.id, 160);
    const body = textValue(item.body, 300);
    if (!id || !body) return null;
    return {
        id,
        body,
        expiresAt: nullableDateValue(item.expiresAt),
        createdAt: dateValue(item.createdAt),
        updatedAt: dateValue(item.updatedAt),
    };
}

function objectValue(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function arrayValue(value: unknown) {
    return Array.isArray(value) ? value : [];
}

function textValue(value: unknown, maxLength: number) {
    return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function dateValue(value: unknown) {
    return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : "";
}

function nullableDateValue(value: unknown) {
    return value == null ? null : dateValue(value) || null;
}

function safeImageUrl(value: unknown) {
    if (typeof value !== "string") return null;
    const url = value.trim();
    if (!url) return null;
    return url.startsWith("/") || /^https?:\/\//i.test(url) ? url : null;
}
