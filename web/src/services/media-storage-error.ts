export type UnstoredMedia = { storageKey: string; bytes: number; mimeType: string; width?: number; height?: number };
export function mediaLocalStorageError(cause: unknown, media?: UnstoredMedia) {
    return Object.assign(new Error("浏览器未能暂存文件", { cause }), { name: "MediaLocalStorageError", media });
}
