export type CanvasImportError = { code: string; message: string };

/** Safe, actionable reasons only. Never expose raw browser errors or file paths. */
export function describeCanvasImportError(error: unknown): CanvasImportError {
    if (error && typeof error === "object" && "code" in error && error.code === "CANVAS_MEDIA_UPLOAD_TOO_LARGE"
        && "actualBytes" in error && typeof error.actualBytes === "number" && "maxBytes" in error && typeof error.maxBytes === "number") {
        const mib = (bytes: number) => Math.ceil(bytes / 1024 / 1024 * 100) / 100;
        return { code: "CANVAS_MEDIA_UPLOAD_TOO_LARGE", message: `文件过大（${mib(error.actualBytes)} MiB），单文件最多 ${mib(error.maxBytes)} MiB，请压缩或裁剪后重新选择` };
    }
    const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
    if (name === "MediaLocalStorageError") {
        const cause = (error as Error).cause;
        const quota = cause && typeof cause === "object" && "name" in cause && cause.name === "QuotaExceededError";
        return { code: quota ? "LOCAL_SPACE_FULL" : "LOCAL_WRITE_FAILED", message: quota ? "浏览器暂存空间不足，文件已保留，可稍后重试" : "浏览器暂时无法保存此文件，可重试" };
    }
    if (name === "QuotaExceededError") return { code: "LOCAL_SPACE_FULL", message: "浏览器暂存空间不足，可稍后重试" };
    if (name === "NotReadableError" || name === "NotFoundError") return { code: "FILE_READ_FAILED", message: "无法读取所选文件，请确认原文件仍可访问" };
    if (name === "MediaValidationError") return { code: "MEDIA_INVALID", message: "未识别为有效的图片、视频或音频，请检查文件格式" };
    if (name === "MediaInspectionTimeoutError") return { code: "INSPECTION_TIMEOUT", message: "文件检查超时，可重试" };
    if (name === "MediaInspectionUnavailableError") return { code: "INSPECTION_UNAVAILABLE", message: "文件检查组件暂时不可用，可重试" };
    return { code: "IMPORT_PREPARE_FAILED", message: "文件准备未完成，可重试；持续失败时请复制诊断信息" };
}
