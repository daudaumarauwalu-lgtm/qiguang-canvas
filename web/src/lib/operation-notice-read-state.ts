import type { PublicCanvasNotice, PublicImportantReminder } from "@/services/api/platform-operation-settings";

const NOTICE_READ_STORAGE_PREFIX = "qiguang:canvas-notice:last-seen";

type NoticeReadItem = Pick<PublicCanvasNotice, "id" | "title" | "body" | "createdAt" | "updatedAt">;

export function getLatestCanvasNoticeMarker(notices: NoticeReadItem[]) {
    const visible = notices.filter((notice) => notice.id && (notice.title || notice.body));
    if (visible.length === 0) return null;
    const latest = visible.reduce((current, notice) => noticeTime(notice) > noticeTime(current) ? notice : current);
    return [latest.id, latest.updatedAt || latest.createdAt, hashNoticeContent(`${latest.title}\n${latest.body}`)].join("|");
}

export function canvasNoticeReadItems(items: PublicCanvasNotice[], importantReminders: PublicImportantReminder[]): NoticeReadItem[] {
    return [
        ...items,
        ...importantReminders.map((item) => ({ id: item.id, title: "重要提醒", body: item.body, createdAt: item.createdAt, updatedAt: item.updatedAt })),
    ];
}

export function hasUnreadCanvasNotice(latestMarker: string | null, seenMarker: string | null) {
    return Boolean(latestMarker && latestMarker !== seenMarker);
}

export function readSeenCanvasNoticeMarker(viewerId: string | null | undefined) {
    try {
        return typeof window === "undefined" ? null : window.localStorage.getItem(canvasNoticeReadStorageKey(viewerId));
    } catch {
        return null;
    }
}

export function markCanvasNoticeAsRead(viewerId: string | null | undefined, latestMarker: string | null) {
    if (!latestMarker || typeof window === "undefined") return null;
    try {
        window.localStorage.setItem(canvasNoticeReadStorageKey(viewerId), latestMarker);
        return latestMarker;
    } catch {
        return null;
    }
}

function canvasNoticeReadStorageKey(viewerId: string | null | undefined) {
    const scope = (viewerId?.trim() || "anonymous").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 96);
    return `${NOTICE_READ_STORAGE_PREFIX}:${scope}`;
}

function noticeTime(notice: NoticeReadItem) {
    const updatedAt = Date.parse(notice.updatedAt);
    if (Number.isFinite(updatedAt)) return updatedAt;
    const createdAt = Date.parse(notice.createdAt);
    return Number.isFinite(createdAt) ? createdAt : 0;
}

function hashNoticeContent(value: string) {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
    return Math.abs(hash).toString(36);
}
