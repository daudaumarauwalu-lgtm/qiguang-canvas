import { requestCanvasSpacing } from './api/canvas-preferences';
import { useUserStore } from '@/stores/use-user-store';
import { useCanvasPreferencesStore } from '@/stores/canvas/use-canvas-preferences-store';
import { browserPreferenceStorage } from '@/lib/browser-preference-storage';
import { CANVAS_NODE_SPACING_DEFAULT } from '@/lib/canvas/canvas-node-spacing';

let retry = () => {};
export function retryAccountCanvasSpacing() { retry(); }

// Spacing is account-owned; other interaction preferences remain local.
export function startAccountCanvasSpacingSync() {
    let stopAccount = () => {};
    let currentAccount: string | null = null;
    const activate = () => {
        const session = useUserStore.getState();
        const accountId = session.sessionStatus === 'authenticated' ? session.user?.id ?? null : null;
        if (accountId === currentAccount) return;
        stopAccount(); currentAccount = accountId;
        if (!accountId) { retry = () => {}; useCanvasPreferencesStore.setState({ nodeSpacingSyncStatus: 'local' }); return; }
        let stopped = false, applying = false, ready = false, running = false;
        let pending: number | undefined;
        const previousOwner = browserPreferenceStorage.getItem('canvas-spacing-owner');
        const initial = previousOwner && previousOwner !== accountId ? CANVAS_NODE_SPACING_DEFAULT : useCanvasPreferencesStore.getState().nodeArrangementGap;
        browserPreferenceStorage.setItem('canvas-spacing-owner', accountId);
        const apply = (gap: number) => {
            if (stopped) return;
            applying = true;
            useCanvasPreferencesStore.getState().setNodeArrangementGap(gap);
            applying = false;
        };
        apply(initial);
        const status = (value: 'loading' | 'saving' | 'saved' | 'error') => {
            if (!stopped) useCanvasPreferencesStore.setState({ nodeSpacingSyncStatus: value });
        };
        async function drain() {
            if (stopped || running || !ready || pending === undefined) return;
            running = true;
            try {
                while (!stopped && pending !== undefined) {
                    const gap = pending; pending = undefined; status('saving');
                    try { await requestCanvasSpacing(accountId!, { gap }); }
                    catch { if (pending === undefined) pending = gap; status('error'); return; }
                }
                status('saved');
            } finally { running = false; }
        }
        async function initialize() {
            status('loading');
            try {
                let gap = await requestCanvasSpacing(accountId!);
                if (stopped) return;
                if (gap === null) gap = await requestCanvasSpacing(accountId!, { gap: initial, initialize: true });
                if (stopped) return;
                ready = true;
                browserPreferenceStorage.setItem('canvas-spacing-owner', accountId!);
                if (pending === undefined && gap !== null) apply(gap);
                status('saved');
                await drain();
            } catch { status('error'); }
        }
        const unsubscribe = useCanvasPreferencesStore.subscribe((state, before) => {
            if (applying || state.nodeArrangementGap === before.nodeArrangementGap) return;
            pending = state.nodeArrangementGap;
            void drain();
        });
        retry = () => { void (ready ? drain() : initialize()); };
        stopAccount = () => { stopped = true; unsubscribe(); };
        void initialize();
    };
    activate();
    const unsubscribe = useUserStore.subscribe(activate);
    return () => { stopAccount(); unsubscribe(); retry = () => {}; };
}
