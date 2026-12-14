import type { CanvasNodeMetadata } from "@/types/canvas";

// A prepared request owns its loading/result slots. Edits made while preparation
// was awaiting media or model lookup belong to the next request and stay visible.
const taskStartFields = new Set<keyof CanvasNodeMetadata>([
    "status", "errorDetails", "images", "texts", "generationPrompt", "primaryImageId", "primaryTextId",
    "imageTaskId", "videoTaskId", "videoTaskProvider", "audioTaskId", "latestGeneratedPrimaryTaskId",
    "imageTaskRecoveryBlocked", "deletedImageResults", "references",
]);
const draftFields = new Set<keyof CanvasNodeMetadata>(["prompt", "composerContent", "promptDocument", "composerDocument"]);

export function mergeCanvasGenerationStart(
    current: CanvasNodeMetadata | undefined,
    captured: CanvasNodeMetadata | undefined,
    prepared: CanvasNodeMetadata | undefined,
): CanvasNodeMetadata {
    const next = { ...current, ...prepared };
    for (const key of Object.keys(prepared || {}) as Array<keyof CanvasNodeMetadata>) {
        if (taskStartFields.has(key)) continue;
        if ((draftFields.has(key) && Object.hasOwn(current || {}, key)) || current?.[key] !== captured?.[key]) {
            if (Object.hasOwn(current || {}, key)) Object.assign(next, { [key]: current?.[key] });
            else delete next[key];
        }
    }
    return next;
}
