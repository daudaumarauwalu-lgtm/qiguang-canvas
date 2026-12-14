import type { CanvasClipboard } from "@/stores/canvas/use-canvas-ui-store";
import type { CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";
import { parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { canvasClipboardError, type CanvasClipboardTransfers } from "./canvas-clipboard";

type Kind = "image" | "video" | "audio";
type Source = { key: string; mediaKind: Kind; mediaId: string };

/** Source receipts are only hints for token requests; the server checks project use. */
export function clipboardTransferSources(clipboard: CanvasClipboard, ledger: CanvasCloudSyncLedger | null) {
    if (!ledger?.cloudProjectId) return [];
    const sources = new Map<string, Source>();
    for (const node of clipboard.nodes) {
        const metadata = node.metadata;
        if (!metadata) continue;
        const primary = kindOfNode(node.type);
        if (primary) add(metadata.storageKey, primary);
        if (node.type === "video") add(metadata.sourceVideoStorageKey, "video");
        if (node.type === "image") for (const image of metadata.images || []) add(image.storageKey, "image");
        for (const reference of metadata.references || []) add(reference, "image");
    }
    return [...sources.values()];

    function add(key: string | undefined, expectedKind: Kind) {
        if (!key) return;
        const cloud = parseCanvasCloudMediaStorageKey(key);
        if (cloud && cloud.projectId === ledger!.cloudProjectId && cloud.mediaKind === expectedKind) {
            sources.set(key, { key, mediaKind: expectedKind, mediaId: cloud.mediaId }); return;
        }
        const binding = ledger!.mediaBindings[key];
        const confirmedWrite = binding && Object.values(ledger!.mediaTransfers || {}).some(transfer =>
            transfer.plan.localKey === key && transfer.plan.storageKey === key && !transfer.plan.requiresVerification
            && transfer.fingerprint === binding.fingerprint && Boolean(transfer.physicalMediaId)
            && (transfer.physicalMediaId === binding.mediaId || binding.mediaId === `upload:${transfer.plan.uploadId}`));
        if (binding?.mediaId && binding.mediaKind === expectedKind && binding.sourceIdentityComplete
            && (key === `${binding.mediaKind}:cloud:${binding.fingerprint}` || confirmedWrite)) {
            sources.set(key, { key, mediaKind: expectedKind, mediaId: binding.mediaId });
        }
    }
}

export function mapClipboardTransferTokens(sources: ReturnType<typeof clipboardTransferSources>,
    issued: Record<string, string>): CanvasClipboardTransfers {
    const transfers: CanvasClipboardTransfers = {};
    for (const source of sources) {
        const token = issued[source.mediaId];
        if (!token) throw canvasClipboardError("CLIPBOARD_INVALID");
        transfers[source.key] = { token, mediaKind: source.mediaKind };
    }
    return transfers;
}

/** A foreign account sees only new import plans; source URLs never become display data. */
export function applyCrossAccountClipboardTransfers(clipboard: CanvasClipboard,
    transfers: CanvasClipboardTransfers): CanvasClipboard {
    const copied = structuredClone(clipboard);
    for (const node of copied.nodes) {
        const metadata = node.metadata;
        if (!metadata) continue;
        const primary = kindOfNode(node.type);
        if (primary && (metadata.storageKey || metadata.content)) {
            metadata.storageKey = transferred(metadata.storageKey, primary);
            metadata.content = undefined;
        }
        if (node.type === "video" && metadata.sourceVideoStorageKey)
            metadata.sourceVideoStorageKey = transferred(metadata.sourceVideoStorageKey, "video");
        if (node.type === "image") for (const image of metadata.images || []) {
            if (!image.storageKey && !image.content) continue;
            image.storageKey = transferred(image.storageKey, "image");
            image.content = undefined;
        }
        if (metadata.references?.length) metadata.references = metadata.references.map(key => transferred(key, "image"));
    }
    return copied;

    function transferred(key: string | undefined, kind: Kind) {
        const found = key ? transfers[key] : undefined;
        if (!found || found.mediaKind !== kind) throw canvasClipboardError("CLIPBOARD_INVALID");
        return `${kind}:transfer:${found.token}`;
    }
}

function kindOfNode(value: string): Kind | undefined {
    return value === "image" || value === "video" || value === "audio" ? value : undefined;
}
