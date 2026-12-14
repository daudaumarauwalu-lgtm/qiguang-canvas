export async function fetchCanvasHistoryOriginal(source: string, signal: AbortSignal) {
    const url = new URL(source, window.location.href);
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol)) throw new Error("素材下载地址无效");
    const response = await fetch(url.href, { credentials: "same-origin", signal });
    if (!response.ok) throw new Error(`原件读取失败（${response.status}），请重试`);
    if (!response.body || response.headers.get("Content-Type")?.includes("text/html")) throw new Error("原件暂时无法读取，请重试");
    return response;
}
