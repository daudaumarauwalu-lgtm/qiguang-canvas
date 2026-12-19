import { decodeLocalImage, renderLocalImage } from "./canvas-local-image-render";
import type { LocalImageTransform } from "./canvas-local-image-result";

let cachedSourceKey = "";
let cachedDecoded: Awaited<ReturnType<typeof decodeLocalImage>> | undefined;

function clearCachedDecoded() {
    cachedSourceKey = "";
    cachedDecoded?.release();
    cachedDecoded = undefined;
}

self.onmessage = async (event: MessageEvent<{ id?: number; releaseCache?: boolean; sourceKey?: string; blob?: Blob; transform?: LocalImageTransform }>) => {
    const { id, releaseCache, sourceKey, blob, transform } = event.data || {};
    if (releaseCache) {
        clearCachedDecoded();
        return;
    }
    if (!blob || !transform) {
        self.postMessage({ id, error: true });
        return;
    }
    let ephemeral: Awaited<ReturnType<typeof decodeLocalImage>> | undefined;
    try {
        let decoded: Awaited<ReturnType<typeof decodeLocalImage>>;
        if (sourceKey) {
            if (cachedSourceKey !== sourceKey || !cachedDecoded) {
                clearCachedDecoded();
                cachedDecoded = await decodeLocalImage(blob);
                cachedSourceKey = sourceKey;
            }
            decoded = cachedDecoded;
        } else {
            ephemeral = await decodeLocalImage(blob);
            decoded = ephemeral;
        }
        const rendered = await renderLocalImage(decoded.image, decoded.width, decoded.height, transform, Infinity, blob);
        self.postMessage({ id, ...rendered });
    } catch {
        if (sourceKey && cachedSourceKey === sourceKey) clearCachedDecoded();
        self.postMessage({ id, error: true });
    } finally {
        ephemeral?.release();
    }
};
