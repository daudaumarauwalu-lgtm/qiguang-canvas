import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";

type PromptMetadata = NonNullable<CanvasNodeData["metadata"]> & {
    promptDocument?: CanvasPromptDocument;
    composerDocument?: CanvasPromptDocument;
};

/** Keep the editable prompt projection identical for the live panel and history targets. */
export function canvasNodePromptProjection(node: CanvasNodeData | undefined) {
    const metadata = node?.metadata as PromptMetadata | undefined;
    const hasTextContent = node?.type === CanvasNodeType.Text && Boolean(metadata?.content?.trim());
    const hasImageContent = node?.type === CanvasNodeType.Image && Boolean(metadata?.content || metadata?.storageKey);
    const editsExistingContent = hasTextContent || hasImageContent;
    const usesComposerProjection = metadata?.composerContent !== undefined;
    return {
        hasTextContent,
        editsExistingContent,
        value: editsExistingContent ? (metadata?.composerContent ?? metadata?.prompt ?? "") : (metadata?.prompt ?? ""),
        document: editsExistingContent && usesComposerProjection ? metadata?.composerDocument : metadata?.promptDocument,
    };
}

/** Route an editor result back to the same metadata projection currently shown by the panel. */
export function canvasNodePromptEditPatch(node: CanvasNodeData, edit: { value: string; document?: CanvasPromptDocument }) {
    return canvasNodePromptProjection(node).editsExistingContent
        ? { composerContent: edit.value, composerDocument: edit.document }
        : { prompt: edit.value, promptDocument: edit.document };
}
