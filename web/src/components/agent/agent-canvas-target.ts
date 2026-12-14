import { useAgentStore, type AgentCanvasContext, type AgentCanvasReference, type AgentCanvasTarget, type AgentCanvasTargetIdentity } from "@/stores/use-agent-store";

export function canvasTargetIdentity(target: AgentCanvasTarget, clientId: string): AgentCanvasTargetIdentity {
    return { ...target, clientId };
}

export function sameAgentCanvasTarget(left: AgentCanvasTargetIdentity | undefined | null, right: AgentCanvasTargetIdentity | undefined | null) {
    return Boolean(left && right && left.clientId === right.clientId && left.projectId === right.projectId && left.accountId === right.accountId && left.pageId === right.pageId && left.editId === right.editId);
}

export function contextMatchesTarget(context: AgentCanvasContext | undefined | null, target: AgentCanvasTargetIdentity | undefined | null, clientId: string) {
    return Boolean(context && target && sameAgentCanvasTarget(canvasTargetIdentity(context.target, clientId), target));
}

export function requireCanvasTargetContext(target: AgentCanvasTargetIdentity | undefined, clientId: string) {
    const context = useAgentStore.getState().canvasContext;
    if (!contextMatchesTarget(context, target, clientId)) throw new Error("原操作画布已离开或编辑身份已变化，请返回原画布后重新发送");
    return context as AgentCanvasContext;
}

type NavigationAttempt = {
    requestId: string;
    intendedProjectId: string | null;
    expectedAccountId: string | null | undefined;
    clientId: string;
    sourcePath: string;
    targetPath: string;
    leftSource: boolean;
    routeConfirmed: boolean;
    resolve: (target: AgentCanvasTargetIdentity | null) => void;
    reject: (error: Error) => void;
    unsubscribe: () => void;
    timer: ReturnType<typeof setTimeout>;
};

const navigationAttempts = new Map<string, NavigationAttempt>();

export function waitForCanvasNavigationTarget(options: {
    requestId: string;
    intendedProjectId: string | null;
    expectedAccountId?: string | null;
    clientId: string;
    sourcePath: string;
    targetPath: string;
    expiresAt: number;
}) {
    if (navigationAttempts.has(options.requestId)) cancelCanvasNavigation(options.requestId, "导航请求已被替换");
    return new Promise<AgentCanvasTargetIdentity | null>((resolve, reject) => {
        const remaining = options.expiresAt - Date.now();
        if (!Number.isFinite(remaining) || remaining <= 0) return reject(new Error("画布导航请求已失效"));
        const attempt: NavigationAttempt = {
            ...options,
            expectedAccountId: options.expectedAccountId,
            leftSource: false,
            routeConfirmed: false,
            resolve,
            reject,
            unsubscribe: () => {},
            timer: setTimeout(() => cancelCanvasNavigation(options.requestId, "画布导航等待已结束"), remaining),
        };
        attempt.unsubscribe = useAgentStore.subscribe(() => resolveCanvasNavigation(attempt));
        navigationAttempts.set(options.requestId, attempt);
        resolveCanvasNavigation(attempt);
    });
}

export function observeAgentNavigationLocation(pathname: string, state: unknown) {
    const routeNavigation = agentNavigationState(state);
    navigationAttempts.forEach((attempt) => {
        if (pathname === attempt.sourcePath && pathname !== attempt.targetPath && !attempt.leftSource) return;
        if (pathname === attempt.targetPath) {
            attempt.leftSource = true;
            if (routeNavigation.requestId === attempt.requestId && routeNavigation.intendedProjectId === attempt.intendedProjectId) {
                attempt.routeConfirmed = true;
                resolveCanvasNavigation(attempt);
            }
            else cancelCanvasNavigation(attempt.requestId, "导航期间页面已被手动切换");
            return;
        }
        cancelCanvasNavigation(attempt.requestId, "导航期间页面已被手动切换");
    });
}

function resolveCanvasNavigation(attempt: NavigationAttempt) {
    if (!attempt.leftSource || !attempt.routeConfirmed) return;
    if (!attempt.intendedProjectId) {
        finishCanvasNavigation(attempt);
        attempt.resolve(null);
        return;
    }
    const context = useAgentStore.getState().canvasContext;
    if (!context || context.navigationReady?.requestId !== attempt.requestId || context.navigationReady.intendedProjectId !== attempt.intendedProjectId || context.target.projectId !== attempt.intendedProjectId) return;
    if (attempt.expectedAccountId !== undefined && context.target.accountId !== attempt.expectedAccountId) return cancelCanvasNavigation(attempt.requestId, "导航后的账号身份已变化");
    finishCanvasNavigation(attempt);
    attempt.resolve(canvasTargetIdentity(context.target, attempt.clientId));
}

function cancelCanvasNavigation(requestId: string, message: string) {
    const attempt = navigationAttempts.get(requestId);
    if (!attempt) return;
    finishCanvasNavigation(attempt);
    attempt.reject(new Error(message));
}

function finishCanvasNavigation(attempt: NavigationAttempt) {
    navigationAttempts.delete(attempt.requestId);
    attempt.unsubscribe();
    clearTimeout(attempt.timer);
}

function agentNavigationState(value: unknown) {
    const state = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const navigation = state.agentNavigation && typeof state.agentNavigation === "object" ? state.agentNavigation as Record<string, unknown> : {};
    return {
        requestId: String(navigation.requestId || ""),
        intendedProjectId: navigation.intendedProjectId == null ? null : String(navigation.intendedProjectId),
    };
}

export function agentCanvasReferenceKey(reference: Pick<AgentCanvasReference, "projectId" | "nodeId">) {
    return `${reference.projectId}\0${reference.nodeId}`;
}

export function invalidAgentCanvasReferences(references: AgentCanvasReference[], context: AgentCanvasContext | null) {
    if (!references.length) return [];
    if (!context) return references;
    const nodeIds = new Set(context.snapshot.nodes.map((node) => node.id));
    return references.filter((reference) => reference.projectId !== context.target.projectId || !nodeIds.has(reference.nodeId));
}
