import { readCanvasRecoveryDiagnosticState } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import { createCanvasCloudSyncLedgerRepository } from "./canvas-cloud-sync-ledger";
import { readRecoveryCheckRecords } from "./canvas-cloud-recovery-storage";

/** User-requested local evidence export. No uploads, original-file downloads,
 * writes or cleanup; restricted to recovery projects owned by the signed-in account. */
export async function collectCanvasRecoveryDiagnostics(userId: string, progress: (stage: string) => void = () => undefined) {
    const assertAccount = () => {
        const account = useUserStore.getState();
        if (account.sessionStatus !== "authenticated" || account.user?.id !== userId) throw new Error("账号已变化，请重新打开后再导出");
    };
    assertAccount();
    progress("读取本机副本");
    const { copies, projects } = await readCanvasRecoveryDiagnosticState(userId);
    const ids = new Set(copies.map(copy => copy.project.id));
    const repository = createCanvasCloudSyncLedgerRepository();
    const ledgers = [];
    progress("读取原有同步记录");
    for (const id of ids) { const ledger = await repository.get(userId, id); if (ledger) ledgers.push(ledger); }
    progress("读取核对结果");
    const checks = await readRecoveryCheckRecords(userId);
    assertAccount();
    return { version: 1, exportedAt: new Date().toISOString(), copies,
        projects,
        ledgers, checks: Object.fromEntries(copies.map(copy => [copy.id, checks?.[copy.id] || null])) };
}

/** Explicit, local-only comparison. No prompts, media URLs or identifiers are exported. */
export async function collectCanvasSaveReceiptDiagnostics() {
    const [{ useCanvasStore, readCanvasCanonicalState }, { canvasSaveContent, canvasSaveContentFingerprint }, { readCanvasPageReceiptStatus }] = await Promise.all([
        import('@/stores/canvas/use-canvas-store'), import('./canvas-save-content'), import('./canvas-page-persistence'),
    ]);
    const account = useUserStore.getState();
    const userId = account.sessionStatus === 'authenticated' ? account.user?.id : undefined;
    if (!userId) return [];
    const canonical = await readCanvasCanonicalState();
    const repository = createCanvasCloudSyncLedgerRepository();
    const result = [];
    for (const live of useCanvasStore.getState().projects) {
        const page = readCanvasPageReceiptStatus(live.id);
        if (!page.registered || live.cloud?.userId !== userId) continue;
        const saved = canonical.projects.find(item => item.id === live.id && item.cloud?.userId === userId);
        const ledger = await repository.get(userId, live.id);
        const content = canvasSaveContent(live);
        const localBody = JSON.parse(content), savedBody = saved ? JSON.parse(canvasSaveContent(saved)) : null;
        const differingPaths: string[] = [];
        const projectedNodeDifferences: string[] = [];
        const compare = (left: unknown, right: unknown, path: string, paths = differingPaths) => {
            if (paths.length >= 20 || JSON.stringify(left) === JSON.stringify(right)) return;
            if (left && right && typeof left === 'object' && typeof right === 'object') {
                const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
                for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) compare(a[key], b[key], `${path}.${key}`, paths);
            } else paths.push(path);
        };
        if (savedBody) compare(localBody, savedBody, 'document');
        if (ledger?.projectedDocument && ledger.confirmedDocument) compare(ledger.projectedDocument.nodes, ledger.confirmedDocument.nodes, 'nodes', projectedNodeDifferences);
        result.push({ ...page, cloudState: live.cloud.state, ledgerState: ledger?.state,
            currentFingerprint: await canvasSaveContentFingerprint(content),
            canonicalFingerprint: saved ? await canvasSaveContentFingerprint(canvasSaveContent(saved)) : null,
            savedSourceFingerprint: ledger?.savedSnapshot?.sourceContentFingerprint,
            queued: Boolean(ledger?.latestQueuedSnapshot), working: Boolean(ledger?.workingSnapshot),
            differingFields: savedBody ? Object.keys(localBody).filter(key => JSON.stringify(localBody[key]) !== JSON.stringify(savedBody[key])) : [],
            differingPaths,
            // Only explicit receipt inspection pays for these counts, never save
            // timing or startup. Node schema paths contain no IDs or field values.
            projectedNodeDifferences,
            ledgerCharacters: ledger ? JSON.stringify(ledger).length : 0,
            sourceSnapshotCharacters: ledger?.savedSnapshot ? JSON.stringify(ledger.savedSnapshot.snapshot).length : 0,
            retainedTransfers: Object.keys(ledger?.mediaTransfers || {}).length,
        });
    }
    const current = useUserStore.getState();
    return current.sessionStatus === 'authenticated' && current.user?.id === userId ? result : [];
}
