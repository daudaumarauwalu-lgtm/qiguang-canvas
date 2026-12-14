import { getCanvasRecoveryEvidence } from './api/canvas-projects';
import { normalizeCanvasProjectMediaContentPath } from './api/canvas-project-media';
import { canvasCloudMediaStorageKey, parseCanvasCloudMediaStorageKey } from './canvas-cloud-media-identity';
import type { CanvasCloudDocument, CanvasCloudLocalSnapshot } from '@/types/canvas-cloud';

type Identity = { id: string; kind: 'image' | 'video' | 'audio'; identity: string };

/** One short-lived cache per project check. Facts are never written to a second
 * ledger. Missing identities remain missing; the next scheduled check retries. */
export function createRecoveryMediaCheck(projectId: string, revision: string) {
    const checked = new Set<string>(), identities = new Map<string, Identity>();
    return async (source: CanvasCloudLocalSnapshot, remote: CanvasCloudDocument, bindings: Record<string, string>) => {
        const ids = new Set<string>();
        const contentId = (value: unknown) => {
            if (typeof value !== 'string') return undefined;
            const path = normalizeCanvasProjectMediaContentPath(value);
            const match = path && /^\/api\/v1\/canvas-projects\/([^/]+)\/media\/([^/]+)$/u.exec(path);
            return match && decodeURIComponent(match[1]) === projectId ? decodeURIComponent(match[2]) : undefined;
        };
        const keyId = (key: string | undefined) => key && (bindings[key] || parseCanvasCloudMediaStorageKey(key)?.mediaId);
        for (const node of source.nodes) {
            const data = node.metadata;
            for (const id of [keyId(data?.storageKey), keyId(data?.sourceVideoStorageKey), contentId(data?.content),
                ...(data?.retainedMedia || []).flatMap(output => [keyId(output.storageKey), contentId(output.content)]),
                ...(data?.images || []).flatMap(image => [keyId(image.storageKey), contentId(image.content)]),
                ...(data?.references || []).map(keyId)]) if (id) ids.add(id);
        }
        if (!ids.size) return { source, aliases: new Map<string, string>() };
        for (const node of remote.nodes) {
            const data = node.data;
            if ('mediaId' in data && data.mediaId) ids.add(data.mediaId);
            if ('sourceMediaId' in data && data.sourceMediaId) ids.add(data.sourceMediaId);
            if ('retainedMedia' in data) for (const output of data.retainedMedia || []) ids.add(output.mediaId);
            if ('images' in data) for (const image of data.images || []) ids.add(image.mediaId);
            if ('referenceMediaIds' in data) for (const id of data.referenceMediaIds || []) ids.add(id);
        }
        const missing = [...ids].filter(id => !checked.has(id));
        for (let offset = 0; offset < missing.length; offset += 2000) {
            const batch = missing.slice(offset, offset + 2000);
            const result = await getCanvasRecoveryEvidence(projectId, revision, [], batch);
            if (result.deleted) throw new Error('画布已删除，请重新核对');
            for (const id of batch) checked.add(id);
            for (const item of result.mediaIdentities || []) identities.set(item.id, item);
        }
        // Choosing an existing request ID preserves the existing HEAD route.
        const canonical = new Map<string, string>(), aliases = new Map<string, string>();
        for (const item of identities.values()) {
            const key = item.kind + ':' + item.identity;
            if (!canonical.has(key)) canonical.set(key, item.id);
            aliases.set(item.id, canonical.get(key)!);
        }
        const keyFor = (kind: Identity['kind'], content: unknown) => {
            const id = contentId(content), confirmed = id && identities.get(id);
            return confirmed && confirmed.kind === kind ? canvasCloudMediaStorageKey(kind, projectId, confirmed.id) : undefined;
        };
        const nodes = source.nodes.map(node => {
            const data = node.metadata;
            if (!data) return node;
            const kind = (node.type === 'panorama:viewer' || node.type === 'scene-plan') ? 'image' : node.type;
            const storageKey = !data.storageKey && ['image', 'video', 'audio'].includes(kind)
                ? keyFor(kind as Identity['kind'], data.content) : data.storageKey;
            const images = data.images?.map(image => image.storageKey ? image : { ...image, storageKey: keyFor('image', image.content) });
            return storageKey !== data.storageKey || images ? { ...node, metadata: { ...data, storageKey, ...(images ? { images } : {}) } } : node;
        });
        return { source: { ...source, nodes }, aliases };
    };
}
