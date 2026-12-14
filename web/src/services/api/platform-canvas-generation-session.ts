import { withCanvasEditorSession } from "@/services/canvas-editor-session";

export function withPlatformCanvasGenerationSession<T>(
    body: Record<string, unknown>,
    submit: (editorSessionId?: string) => Promise<T>,
) {
    const canvasTarget = body.canvasTarget;
    const projectId = canvasTarget && typeof canvasTarget === "object"
        ? (canvasTarget as { projectId?: unknown }).projectId
        : undefined;
    return typeof projectId === "string" && projectId
        ? withCanvasEditorSession(projectId, submit)
        : submit();
}
