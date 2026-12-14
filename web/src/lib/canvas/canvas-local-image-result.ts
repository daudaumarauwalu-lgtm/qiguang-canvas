import type { AnnotationDocument } from "./image-annotation";
import type { ImageCropRect, ImageUpscaleParams } from "./canvas-image-data";
import type { GenerationHistoryInput } from "@/types/generation-history";

// This prefix describes a locally edited image, never a supplier task or a
// thumbnail passed off as an original. It survives the existing sync ledger.
export const isCanvasLocalImageKey = (key?: string) => Boolean(key?.startsWith("image:local-result:"));
export type LocalImageSource = { scope: string; storageKey?: string; content?: string; blob?: Blob };
export type LocalImageTransform =
    | { kind: "crop"; crop: ImageCropRect; split?: boolean }
    | { kind: "annotate"; document: AnnotationDocument; coordinates: { width: number; height: number } }
    | { kind: "upscale"; params: ImageUpscaleParams }
    | { kind: "copy" };
export type LocalImageRecipe =
    | { kind: "image"; source: LocalImageSource; transform: LocalImageTransform }
    | { kind: "scene-plan"; scenePlan: string; references: string[] }
    | { kind: "ready"; blob: Blob };
export type LocalImageResult = {
    type: "canvas-local-image";
    version: 1;
    scope: string;
    preview: Blob;
    recipe?: LocalImageRecipe;
    original?: Blob;
    width?: number;
    height?: number;
    history: GenerationHistoryInput;
    historySaved?: boolean;
};

export function localImageDependencies(result: LocalImageResult): string[] {
    if (result.original || !result.recipe) return [];
    if (result.recipe.kind === "scene-plan") return result.recipe.references;
    if (result.recipe.kind === "image" && result.recipe.source.storageKey) return [result.recipe.source.storageKey];
    return [];
}
