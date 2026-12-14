export type CanvasPreviewTier = 320 | 1600;
export type CanvasPreviewVariant =
    | "image-thumbnail"
    | "image-preview"
    | "video-poster"
    | "video-preview"
    | "image-320"
    | "image-1600"
    | "video-poster-320"
    | "video-poster-1600";
export type CanvasPreviewIdentity = {
    scope: string;
    projectIds?: readonly string[];
    storageKey?: string;
    fallback?: string;
    kind: "image" | "video" | "audio";
};

export function canvasTaskNativeDisplayPath(_value: string | undefined): string | undefined {
    return undefined;
}

export function canvasHistoryPreviewProjectIds(canvasNodeIds: readonly string[] | undefined) {
    const ids = new Set<string>();
    for (const value of canvasNodeIds || []) {
        try {
            const parsed: unknown = JSON.parse(value);
            if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && parsed[0] && typeof parsed[1] === "string" && parsed[1]) {
                ids.add(parsed[0]);
            }
        } catch {
            /* Older records may have unrelated node identifiers. */
        }
    }
    return [...ids];
}

export function canvasImageTaskContentPath(_value: string | undefined): string | undefined {
    return undefined;
}

export function canvasTaskVideoContentPath(_value: string | undefined): string | undefined {
    return undefined;
}

export function canvasTaskPreviewDescriptorPath(_content: string): string | undefined {
    return undefined;
}

export function isCanvasPendingUploadContent(_value: string | undefined): boolean {
    return false;
}

export function canvasMediaPreviewPath(_source: string | undefined, _variant: CanvasPreviewVariant): string | undefined {
    return undefined;
}

export async function resolveCanvasPreviewContent(_source: CanvasPreviewIdentity, _signal?: AbortSignal): Promise<string | undefined> {
    return undefined;
}
