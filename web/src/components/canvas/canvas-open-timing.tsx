import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { createCanvasOpenTiming, canvasOpenStart, type CanvasOpenMilestone, type CanvasOpenStart } from "@/services/canvas-open-timing";
import { reportCanvasDiagnostic } from "@/services/canvas-change-diagnostics";
import { observeCanvasStorage, useCanvasLocalReadStatus, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";

const TimingContext = createContext<ReturnType<typeof createCanvasOpenTiming> | null>(null);
const initialNavigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
const initialPath = initialNavigation ? new URL(initialNavigation.name).pathname : undefined;
let documentObserved = false;

/** Page-owned observation only. Never controls leases, storage, uploads or navigation. */
export function CanvasOpenTiming({ projectId, children }: { projectId: string; children: ReactNode }) {
    return <OpenObservation key={projectId} projectId={projectId}>{children}</OpenObservation>;
}

function OpenObservation({ projectId, children }: { projectId: string; children: ReactNode }) {
    const location = useLocation();
    const navigationType = useNavigationType();
    const stopStorage = useRef<(() => void) | undefined>(undefined);
    const [timing] = useState(() => createCanvasOpenTiming({
        ...canvasOpenStart({
            intent: (location.state as { canvasOpenStart?: CanvasOpenStart } | null)?.canvasOpenStart,
            pushed: navigationType === "PUSH",
            firstDocument: !documentObserved && location.pathname === initialPath,
            navigationType: (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type,
            timeOrigin: performance.timeOrigin, now: performance.now(),
        }),
        scope: `open_${crypto.randomUUID()}`, now: () => performance.now(), report: reportCanvasDiagnostic,
        onFinish: () => stopStorage.current?.(),
    }));
    useLayoutEffect(() => {
        const stop = observeCanvasStorage(timing.observeStorage);
        stopStorage.current = stop;
        return stop;
    }, [timing]);
    const lifecycle = useRef(0);
    const userId = useUserStore(state => state.user?.id);
    const sessionStatus = useUserStore(state => state.sessionStatus);
    const localReady = useCanvasLocalReadStatus(state => state.status === "ready");
    const cloud = useCanvasStore(state => state.projects.find(project => project.id === projectId)?.cloud);
    useEffect(() => {
        if (sessionStatus === "authenticated" && userId && cloud?.userId === userId && cloud.cloudProjectId)
            timing.bind({ localProjectId: projectId, projectId: cloud.cloudProjectId, ownerId: userId });
        if (localReady) timing.mark("local_ready");
        if (sessionStatus === "authenticated" || sessionStatus === "anonymous") timing.mark("account_ready");
    }, [cloud?.cloudProjectId, cloud?.userId, localReady, projectId, sessionStatus, timing, userId]);
    useEffect(() => {
        documentObserved = true;
        const generation = ++lifecycle.current;
        timing.mark("route_ready");
        const visibility = () => { if (document.hidden) timing.hidden(); };
        visibility();
        document.addEventListener("visibilitychange", visibility);
        return () => {
            document.removeEventListener("visibilitychange", visibility);
            // React StrictMode reattaches effects immediately; that is not a departure.
            queueMicrotask(() => { if (lifecycle.current === generation) timing.finish("LEFT_BEFORE_READY"); });
        };
    }, [timing]);
    return <TimingContext.Provider value={timing}>{children}</TimingContext.Provider>;
}

export function useCanvasOpenMilestone(stage: CanvasOpenMilestone, reached: boolean) {
    const timing = useContext(TimingContext);
    useEffect(() => { if (reached) timing?.mark(stage); }, [reached, stage, timing]);
}

export function useCanvasOpenReady(ready: boolean) {
    const timing = useContext(TimingContext);
    useEffect(() => {
        if (!ready || !timing) return;
        timing.mark("editable");
        let second = 0;
        // Two frames give React's committed document a paint opportunity. This is
        // not a claim that every image/video has finished downloading or decoding.
        const first = requestAnimationFrame(() => {
            second = requestAnimationFrame(() => timing.finish("READY"));
        });
        return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    }, [ready, timing]);
}
