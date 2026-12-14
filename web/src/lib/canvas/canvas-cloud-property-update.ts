import { canvasEditDataGroupsFor, canvasEditItemPath, canvasEditStampAt, createCanvasEditStampLookup, compareCanvasEditStamps, decodeCanvasEditOrder, type CanvasEditStamp } from './canvas-edit-order';
import { MAX_CANVAS_SHARED_TEXT_BYTES, type CanvasCloudDocument } from '@/types/canvas-cloud';

export type CanvasPropertyEdit = { path: string; stamp: CanvasEditStamp; value?: unknown };
export type CanvasPropertyObservation = { path: string; stamp?: CanvasEditStamp; before?: unknown; value?: unknown };
export type CanvasPropertyUpdate = { version: 1; edits: CanvasPropertyEdit[]; observations: CanvasPropertyObservation[];
    sharedText?: { initialize: true } | { update: string } };
const equal = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => equal(item, b[index]));
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return false;
    const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
    const keys = Object.keys(left).filter(key => left[key] !== undefined);
    return keys.length === Object.keys(right).filter(key => right[key] !== undefined).length && keys.every(key => equal(left[key], right[key]));
};

/** Wire fields mirror the server's document-property-update contract. Arrays
 * that form one choice (media, prompt chips) remain atomic property groups. */
function values(name: string, document: CanvasCloudDocument, recovery = false) {
    const result = new Map<string, unknown>([['name', name], ['document.canvas.backgroundMode', document.canvas.backgroundMode], ['document.canvas.showImageInfo', document.canvas.showImageInfo]]);
    for (const node of document.nodes) {
        const path = canvasEditItemPath('nodes', node.id);
        result.set(path, node);
        for (const key of ['title', 'position', 'size'] as const) result.set(`${path}.${key}`, node[key]);
        // Type is carried by entity creation on the wire; recovery must also
        // compare it without introducing a new server property operation.
        if (recovery) result.set(`${path}.type`, node.type);

        result.set(`${path}.position`, { position: node.position, ...(node.type !== 'group' && node.data.groupId ? { groupId: node.data.groupId } : {}) });
        const data = node.data as Record<string, unknown>, grouped = new Set<string>();
        for (const keys of canvasEditDataGroupsFor(node.type)) {
            result.set(`${path}.data.${keys[0]}`, Object.fromEntries(keys.filter(key => data[key] !== undefined).map(key => [key, data[key]])));
            keys.forEach(key => grouped.add(key));
        }
        for (const [key, value] of Object.entries(data)) if (key !== 'groupId' && !grouped.has(key)) result.set(`${path}.data.${key}`, value);
    }
    for (const edge of document.edges) result.set(canvasEditItemPath('edges', edge.id), edge);
    return result;
}

/** The existing ledger's last local projection identifies changed fields. It is
 * not a server base snapshot and is never needed by the server to apply edits. */
export function createCanvasPropertyUpdate(previous: { name: string; document: CanvasCloudDocument }, next: { name: string; document: CanvasCloudDocument }, confirmed: { name: string; document: CanvasCloudDocument }): CanvasPropertyUpdate {
    const before = values(previous.name, previous.document), after = values(next.name, next.document), saved = values(confirmed.name, confirmed.document);
    const nextStamp = createCanvasEditStampLookup(next.document.editOrder), previousStamp = createCanvasEditStampLookup(previous.document.editOrder), confirmedStamp = createCanvasEditStampLookup(confirmed.document.editOrder);
    const edits: CanvasPropertyEdit[] = [], observations: CanvasPropertyObservation[] = [];
    const nodeRoot = /^(document\.nodes\{id="(?:[^"\\]|\\.)*"\})(?:\.|$)/u;
    for (const path of new Set([...before.keys(), ...after.keys()])) {
        // Text has one authority once initialized. Its plain projection is for
        // old readers only and must never compete with a Yjs update.
        if (next.document.sharedText && (path === 'name' || /\.title$|\.data\.(prompt|composerContent|audioInstructions|audioLyrics)$/u.test(path))) continue;
        const root = nodeRoot.exec(path)?.[1];
        if (root && path === root && before.has(root) && after.has(root)) continue;
        if (root && path !== root && !after.has(root)) continue;
        const stamp = nextStamp(path);
        const oldStamp = previousStamp(path);
        const unconfirmedTaskCompletion = path.endsWith('.data.generationCards') && equal(stamp, confirmedStamp(path))
            && Array.isArray(after.get(path)) && (after.get(path) as Array<{ status: string }>).some(card => card.status === 'success' || card.status === 'error')
            && !equal(saved.get(path), after.get(path));
        if (equal(before.get(path), after.get(path)) && equal(stamp, oldStamp) && !unconfirmedTaskCompletion) continue;
        if (equal(saved.get(path), after.get(path)) && equal(stamp, confirmedStamp(path))) continue;
        const value = after.get(path);
        if (stamp && (!oldStamp || compareCanvasEditStamps(stamp, oldStamp) === 1)) {
            edits.push({ path, stamp, ...(value === undefined ? {} : { value }) });
        } else if (/\.data\.(mediaId|referenceMediaIds|generationCards|errorDetails)$/u.test(path)) {
            // Restoring a task may locally pause its card. That projection was
            // never a server value; compare against the confirmed card while
            // retaining its edit stamp and the server's same-task guards.
            const observedBefore = path.endsWith('.data.generationCards') && equal(stamp, confirmedStamp(path)) ? saved.get(path) : before.get(path);
            observations.push({ path, ...(stamp ? { stamp } : {}), ...(observedBefore === undefined ? {} : { before: observedBefore }), ...(value === undefined ? {} : { value }) });
        } else {
            // Missing/contradictory edit evidence is not license to mark an old
            // import as a new edit. Keep it recoverable through existing conflict UI.
            throw Object.assign(new Error('部分修改缺少可核对的编辑顺序，本机内容已保留'), { code: 'CANVAS_MERGE_CONFLICT', status: 409 });
        }
    }
    const text = next.document.sharedText;
    return { version: 1, edits, observations,
        ...(text && text.state !== confirmed.document.sharedText?.state ? { sharedText: { update: text.state } } : {}) };
}

/** Durable active requests replay exactly their original operations/stamps. */
export function decodeCanvasPropertyUpdate(value: unknown): CanvasPropertyUpdate {
    const fail = (): never => { throw new Error('Invalid canvas property update'); };
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
    const input = value as CanvasPropertyUpdate;
    if (input.version !== 1 || Object.keys(input).some(key => !['version', 'edits', 'observations', 'sharedText'].includes(key)) || !Array.isArray(input.edits) || !Array.isArray(input.observations) || input.edits.length + input.observations.length > 16000) return fail();
    if (input.sharedText !== undefined) {
        const text = input.sharedText;
        if (!text || typeof text !== 'object' || Object.keys(text).length !== 1) return fail();
        if ('initialize' in text) { if (text.initialize !== true) return fail(); }
        else if (typeof text.update !== 'string' || !text.update.length || text.update.length > MAX_CANVAS_SHARED_TEXT_BYTES
            || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(text.update)) return fail();
    }
    const seen = new Set<string>();
    for (const [entries, observation] of [[input.edits, false], [input.observations, true]] as const) for (const entry of entries) {
        if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || seen.has(entry.path)
            || Object.keys(entry).some(key => !(observation ? ['path', 'stamp', 'before', 'value'] : ['path', 'stamp', 'value']).includes(key))) return fail();
        decodeCanvasEditOrder({ version: 1, fields: { [entry.path]: entry.stamp || { actor: 'validate', sequence: 1, time: 0, calibrated: false } } });
        if (!observation && !entry.stamp) return fail();
        if (observation && !/\.data\.(mediaId|referenceMediaIds|generationCards|errorDetails)$/u.test(entry.path)) return fail();
        seen.add(entry.path);
    }
    return structuredClone(input);
}

/** A recovery copy is settled only when every value is equal or its own edit
 * has been superseded by proven later evidence. Missing clocks never mean older.
 * This is evaluated by the background recovery worker, not during interaction. */
export function canvasRecoveryPropertiesSettled(local: { name: string; document: CanvasCloudDocument }, remote: { name: string; document: CanvasCloudDocument },
    evidence: { sharedTextPaths?: ReadonlySet<string>; base?: { name: string; document: CanvasCloudDocument } } = {}): boolean {
    const before = values(local.name, local.document, true), after = values(remote.name, remote.document, true);
    const base = evidence.base && values(evidence.base.name, evidence.base.document, true);
    const deleted = canvasRecoveryDeletedNodePaths(local.document, remote.document);
    const paths = new Set([...before.keys(), ...Object.keys(local.document.editOrder?.fields || {})]);
    for (const path of paths) {
        if (evidence.sharedTextPaths?.has(path)) continue;
        const root = /^(document\.nodes\{id="(?:[^"\\]|\\.)*"\})(?:\.|$)/u.exec(path)?.[1];
        if (root && deleted.has(root)) continue;
        if (root === path && before.has(path) && after.has(path)) continue;
        const left = canvasEditStampAt(local.document.editOrder, path);
        const right = canvasEditStampAt(remote.document.editOrder, path);
        const order = left && right ? compareCanvasEditStamps(right, left) : undefined;
        // Task observations deliberately retain their admission stamp. A cloud
        // terminal result settles the same pending card without a new user edit.
        if (order === 0 && path.endsWith('.data.generationCards') && completedRecoveryCards(before.get(path), after.get(path))) continue;
        if (recoveryValueEqual(path, before.get(path), after.get(path))) continue;
        // The acknowledged base proves this particular value was saved; it is
        // not permission to drop a different or later offline field.
        const baseStamp = evidence.base && canvasEditStampAt(evidence.base.document.editOrder, path);
        if (base?.has(path) && recoveryValueEqual(path, before.get(path), base.get(path))
            && (!left || (baseStamp && (compareCanvasEditStamps(baseStamp, left) ?? -1) >= 0))) continue;
        if (!left || order !== 1) return false;
    }
    return true;
}

function recoveryValueEqual(path: string, a: unknown, b: unknown): boolean {
    if (equal(a, b)) return true;
    if (/\.data\.(prompt|composerContent)$/u.test(path)) {
        const empty = (v: unknown) => v && typeof v === 'object' && Object.entries(v).every(([key, value]) =>
            ['prompt', 'composerContent'].includes(key) ? value === '' || value === undefined
                : ['promptDocument', 'composerDocument'].includes(key) && value && typeof value === 'object'
                    && (value as { version?: number }).version === 1 && Array.isArray((value as { parts?: unknown }).parts)
                    && (value as { parts: unknown[] }).parts.length === 0);
        if (empty(a) && empty(b)) return true;
    }
    if (/\.(position|size)$/u.test(path)) {
        // PostgreSQL/JSON round trips can change a few least-significant bits.
        // Restrict tolerance to geometry, about 4 double-precision ULPs.
        const near = (x: unknown, y: unknown): boolean => {
            if (equal(x, y)) return true;
            if (typeof x === 'number' && typeof y === 'number') return Number.isFinite(x) && Number.isFinite(y)
                && Math.abs(x - y) <= 4 * Number.EPSILON * Math.max(Math.abs(x), Math.abs(y));
            if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false;
            const left = Object.entries(x), right = y as Record<string, unknown>;
            return left.length === Object.keys(y).length && left.every(([key, value]) => Object.hasOwn(right, key) && near(value, right[key]));
        };
        return near(a, b);
    }
    if (path.endsWith('.data.mediaId') && a && b && typeof a === 'object' && typeof b === 'object') {
        // History materialization may add provenance without changing a user's
        // selection. Never erase an existing local provenance or result choice.
        const { generationHistoryRecordId: _added, ...rest } = b as Record<string, unknown>;
        if (!(a as Record<string, unknown>).generationHistoryRecordId && equal(a, rest)) return true;
    }
    return false;
}

function completedRecoveryCards(before: unknown, after: unknown): boolean {
    if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return false;
    const pendingFields = new Set(['status', 'error', 'finishedAt', 'failureStage']);
    const records = after.filter(card => card && typeof card === 'object');
    const byId = new Map(records.map(card => [card.id, card]));
    if (byId.size !== after.length || new Set(before.map(card => card?.id)).size !== before.length) return false;
    return before.every(card => {
        const result = byId.get(card?.id);
        if (equal(card, result)) return true;
        if (!card || !result || typeof card.taskId !== 'string' || !card.taskId
            || !['loading', 'paused'].includes(card.status) || !['success', 'error'].includes(result.status)
            || card.taskId !== result.taskId || card.kind !== result.kind || card.startedAt !== result.startedAt) return false;
        // Preserve any local result IDs and unknown fields; only transient
        // pending-state details can be replaced by the confirmed terminal state.
        return Object.keys(card).filter(key => !pendingFields.has(key)).every(key => equal(card[key], result[key]));
    });
}

/** A later explicit deletion settles the whole node, including old fields and
 * media that never had individual clocks. Compare every known local edit: an
 * uncalibrated device or a later offline edit must still remain recoverable. */
export function canvasRecoveryDeletedNodePaths(local: { nodes: readonly { id: string }[]; editOrder?: CanvasCloudDocument['editOrder'] }, remote: CanvasCloudDocument): Set<string> {
    const present = new Set(remote.nodes.map(node => node.id));
    const deleted = new Set<string>();
    for (const node of local.nodes) {
        if (present.has(node.id)) continue;
        const path = canvasEditItemPath('nodes', node.id);
        const removal = remote.editOrder?.fields[path];
        if (!removal) continue;
        const edits = Object.entries(local.editOrder?.fields || {}).filter(([field]) => field === path || field.startsWith(path + '.')).map(([, stamp]) => stamp);
        if (edits.length && edits.every(stamp => compareCanvasEditStamps(removal, stamp) === 1)) deleted.add(path);
    }
    return deleted;
}
