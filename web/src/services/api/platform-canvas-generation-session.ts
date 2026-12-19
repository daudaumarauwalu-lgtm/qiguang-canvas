export function withPlatformCanvasGenerationSession<T>(
    _body: Record<string, unknown>,
    submit: (editorSessionId?: string) => Promise<T>,
) {
    return submit();
}
