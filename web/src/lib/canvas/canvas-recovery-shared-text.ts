import * as Y from 'yjs';
import { readCanvasSharedPrompt, readCanvasSharedText } from './canvas-shared-text';
import { canvasEditItemPath } from './canvas-edit-order';
import { canvasPromptDocumentsEqual } from './canvas-prompt-document';
import type { CanvasCloudDocument } from '@/types/canvas-cloud';
import type { CanvasPromptDocument } from '@/types/canvas-prompt';

/** Read-only recovery check, never an editor/undo document. Include delete sets,
 * not just state vectors or visible text: an unseen delete is still local work. */
export function canvasRecoverySharedText(local: { name: string; document: CanvasCloudDocument }, remote: CanvasCloudDocument,
    deletedNodeIds: ReadonlySet<string> = new Set()) {
    const paths = new Set<string>();
    if (!local.document.sharedText) return { pending: false, paths };
    if (!remote.sharedText) return { pending: true, paths };
    const source = new Y.Doc(), target = new Y.Doc();
    const decode = (state: string) => Uint8Array.from(atob(state), c => c.charCodeAt(0));
    try {
        Y.applyUpdate(source, decode(local.document.sharedText.state));
        Y.applyUpdate(target, decode(remote.sharedText.state));
        if (source.store.pendingStructs || source.store.pendingDs || target.store.pendingStructs || target.store.pendingDs) return { pending: true, paths };
        const roots = new Map<object, string>();
        for (const name of source.share.keys()) roots.set(target.getText(name), name);
        const changed = new Set<string>();
        let unknownChange = false;
        target.on('afterTransaction', transaction => {
            for (const type of transaction.changed.keys()) {
                const name = roots.get(type);
                if (name === undefined) unknownChange = true;
                else changed.add(name);
            }
        });
        const before = Y.encodeStateAsUpdate(target);
        Y.applyUpdate(target, Y.encodeStateAsUpdate(source));
        const after = Y.encodeStateAsUpdate(target);
        if (before.length !== after.length || before.some((byte, index) => byte !== after[index])) {
            // A proven later entity deletion settles that node's private text
            // operations too. Observe Yjs's actual transaction, including edits
            // whose visible text cancels out; never infer this from plain text.
            const onlyDeletedNodes = !unknownChange && changed.size > 0 && [...changed].every(name => {
                const key: unknown = JSON.parse(name);
                return Array.isArray(key) && key.length >= 2 && deletedNodeIds.has(key[0]);
            });
            if (!onlyDeletedNodes || source.store.pendingStructs || source.store.pendingDs || target.store.pendingStructs || target.store.pendingDs) return { pending: true, paths };
        }
        const field = (key: string[], path: string, scalar: unknown, rich?: unknown) => {
            const name = JSON.stringify(key);
            if (!source.share.has(name)) return;
            const text = source.getText(name), prompt = readCanvasSharedPrompt(text);
            for (const part of prompt.parts) if (part.type === 'snippet') {
                const snippet = JSON.stringify([...key, 'snippet', part.id]);
                if (source.share.has(snippet)) part.text = readCanvasSharedText(source.getText(snippet));
            }
            const visible = prompt.parts.map(part => part.type === 'reference' ? part.label : part.text).join('');
            // Rich projection is authoritative when present, as in the normal
            // cloud projector. Never hide a scalar-only unsynchronized edit.
            if (rich !== undefined ? canvasPromptDocumentsEqual(rich as CanvasPromptDocument, prompt) : (scalar ?? '') === visible) paths.add(path);
        };
        field(['name'], 'name', local.name);
        for (const node of local.document.nodes) {
            const root = canvasEditItemPath('nodes', node.id), data = node.data as Record<string, unknown>;
            field([node.id, 'title'], root + '.title', node.title);
            for (const name of ['prompt', 'composerContent', 'audioInstructions', 'audioLyrics']) {
                const rich = name === 'prompt' ? data.promptDocument : name === 'composerContent' ? data.composerDocument : undefined;
                field([node.id, name], root + '.data.' + name, data[name], rich);
            }
        }
        return { pending: false, paths };
    } catch { return { pending: true, paths: new Set<string>() }; }
    finally { source.destroy(); target.destroy(); }
}
