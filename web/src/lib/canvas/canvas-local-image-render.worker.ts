import { decodeLocalImage, renderLocalImage } from "./canvas-local-image-render";
import type { LocalImageTransform } from "./canvas-local-image-result";

self.onmessage = async (event: MessageEvent<{ blob: Blob; transform: LocalImageTransform }>) => {
    let decoded: Awaited<ReturnType<typeof decodeLocalImage>> | undefined;
    try {
        decoded = await decodeLocalImage(event.data.blob);
        self.postMessage(await renderLocalImage(decoded.image, decoded.width, decoded.height, event.data.transform, Infinity, event.data.blob));
    } catch { self.postMessage({ error: true }); }
    finally { decoded?.release(); }
};
