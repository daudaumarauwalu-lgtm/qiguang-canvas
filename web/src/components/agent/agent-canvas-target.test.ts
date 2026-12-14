import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { AgentCanvasContext, AgentCanvasTarget } from "@/stores/use-agent-store";

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { value: { getItem: (key: string) => storage.get(key) || null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key), clear: () => storage.clear() }, configurable: true });
const { useAgentStore } = await import("@/stores/use-agent-store");
const { canvasTargetIdentity, invalidAgentCanvasReferences, observeAgentNavigationLocation, requireCanvasTargetContext, waitForCanvasNavigationTarget } = await import("./agent-canvas-target");
const { parseAgentInlineTokens, withUniqueAgentReferenceLabel } = await import("./agent-chat-inline-tokens");

test("cross-project references remain in the draft and are reported invalid even when node ids match", () => {
    const context = canvasContext(canvasTarget("project-b", "account-1", "page-b", "edit-b"));
    const references = [
        { projectId: "project-a", nodeId: "same-node", label: "1", title: "A image", kind: "image" as const },
        { projectId: "project-b", nodeId: "same-node", label: "1", title: "B image", kind: "image" as const },
    ];

    assert.deepEqual(invalidAgentCanvasReferences(references, context), [references[0]]);
    assert.equal(references.length, 2);
});

test("cross-project references get stable unique markers across reorder, redraw, and deletion", () => {
    const first = { projectId: "project-a", nodeId: "same-node", label: "1", title: "A image", kind: "image" as const };
    const second = withUniqueAgentReferenceLabel({ projectId: "project-b", nodeId: "same-node", label: "1", title: "B image", kind: "image" as const }, [first]);
    assert.equal(second.label, "1 (2)");

    const text = `@${second.label} before @${first.label}`;
    const references = [second, first];
    const parsed = parseAgentInlineTokens(text, references).filter((token) => token.type === "reference");
    assert.deepEqual(parsed.map((token) => token.type === "reference" ? token.reference.projectId : ""), ["project-b", "project-a"]);

    const redrawn = parseAgentInlineTokens(text, [...references].reverse()).filter((token) => token.type === "reference");
    assert.deepEqual(redrawn.map((token) => token.type === "reference" ? token.reference.projectId : ""), ["project-b", "project-a"]);

    const afterDeletion = parseAgentInlineTokens(`@${second.label}`, references).filter((token) => token.type === "reference");
    assert.deepEqual(afterDeletion.map((token) => token.type === "reference" ? token.reference.projectId : ""), ["project-b"]);
});

test("legacy duplicate markers stay plain text instead of guessing a project by array order", () => {
    const references = [
        { projectId: "project-a", nodeId: "node-a", label: "1", title: "A image", kind: "image" as const },
        { projectId: "project-b", nodeId: "node-b", label: "1", title: "B image", kind: "image" as const },
    ];
    assert.deepEqual(parseAgentInlineTokens("@1", references), [{ type: "text", value: "@1" }]);
    assert.deepEqual(parseAgentInlineTokens("@1", [...references].reverse()), [{ type: "text", value: "@1" }]);
});

test("a pending or post-await operation cannot use a newer edit identity on the same project", (t) => {
    resetAgentContext(t);
    const original = canvasTarget("project-a", "account-1", "page-a", "edit-1");
    useAgentStore.getState().setCanvasContext(canvasContext(canvasTarget("project-a", "account-1", "page-a", "edit-2")));

    assert.throws(() => requireCanvasTargetContext(canvasTargetIdentity(original, "client-1"), "client-1"), /编辑身份已变化/);
});

test("navigation resolves only for its route request and matching account", async (t) => {
    resetAgentContext(t);
    const waiting = waitForCanvasNavigationTarget({
        requestId: "navigation-1",
        intendedProjectId: "project-b",
        expectedAccountId: "account-1",
        clientId: "client-1",
        sourcePath: "/canvas/project-a",
        targetPath: "/canvas/project-b",
        expiresAt: Date.now() + 1_000,
    });
    useAgentStore.getState().setCanvasContext(canvasContext(canvasTarget("project-b", "account-1", "page-b", "edit-b"), "navigation-1"));
    observeAgentNavigationLocation("/canvas/project-b", { agentNavigation: { requestId: "navigation-1", intendedProjectId: "project-b" } });

    assert.deepEqual(await waiting, { projectId: "project-b", accountId: "account-1", pageId: "page-b", editId: "edit-b", clientId: "client-1" });
});

test("non-canvas navigation waits for the exact router receipt", async (t) => {
    resetAgentContext(t);
    const waiting = waitForCanvasNavigationTarget({
        requestId: "navigation-outside",
        intendedProjectId: null,
        expectedAccountId: "account-1",
        clientId: "client-1",
        sourcePath: "/canvas/project-a",
        targetPath: "/assets",
        expiresAt: Date.now() + 1_000,
    });
    let settled = false;
    void waiting.finally(() => { settled = true; });
    await Promise.resolve();
    assert.equal(settled, false);
    observeAgentNavigationLocation("/assets", { agentNavigation: { requestId: "navigation-outside", intendedProjectId: null } });
    assert.equal(await waiting, null);
});

test("manual target navigation cancels the request and a later matching context cannot consume it", async (t) => {
    resetAgentContext(t);
    const waiting = waitForCanvasNavigationTarget({
        requestId: "navigation-2",
        intendedProjectId: "project-b",
        expectedAccountId: "account-1",
        clientId: "client-1",
        sourcePath: "/canvas/project-a",
        targetPath: "/canvas/project-b",
        expiresAt: Date.now() + 1_000,
    });
    observeAgentNavigationLocation("/canvas/project-b", null);
    await assert.rejects(waiting, /手动切换/);

    useAgentStore.getState().setCanvasContext(canvasContext(canvasTarget("project-b", "account-1", "page-b", "edit-b"), "navigation-2"));
    observeAgentNavigationLocation("/canvas/project-b", { agentNavigation: { requestId: "navigation-2", intendedProjectId: "project-b" } });
});

test("leaving for a third project or changing account cancels navigation", async (t) => {
    resetAgentContext(t);
    const leftForThird = waitForCanvasNavigationTarget({
        requestId: "navigation-3",
        intendedProjectId: "project-b",
        expectedAccountId: "account-1",
        clientId: "client-1",
        sourcePath: "/canvas/project-a",
        targetPath: "/canvas/project-b",
        expiresAt: Date.now() + 1_000,
    });
    observeAgentNavigationLocation("/canvas/project-c", null);
    await assert.rejects(leftForThird, /手动切换/);

    const changedAccount = waitForCanvasNavigationTarget({
        requestId: "navigation-4",
        intendedProjectId: "project-b",
        expectedAccountId: "account-1",
        clientId: "client-1",
        sourcePath: "/canvas/project-a",
        targetPath: "/canvas/project-b",
        expiresAt: Date.now() + 1_000,
    });
    useAgentStore.getState().setCanvasContext(canvasContext(canvasTarget("project-b", "account-2", "page-b", "edit-b"), "navigation-4"));
    observeAgentNavigationLocation("/canvas/project-b", { agentNavigation: { requestId: "navigation-4", intendedProjectId: "project-b" } });
    await assert.rejects(changedAccount, /账号身份/);
});

test("expired navigation cleans up instead of accepting a late ready context", async (t) => {
    resetAgentContext(t);
    const waiting = waitForCanvasNavigationTarget({
        requestId: "navigation-5",
        intendedProjectId: "project-b",
        expectedAccountId: "account-1",
        clientId: "client-1",
        sourcePath: "/canvas/project-a",
        targetPath: "/canvas/project-b",
        expiresAt: Date.now() + 15,
    });
    await assert.rejects(waiting, /等待已结束/);
    useAgentStore.getState().setCanvasContext(canvasContext(canvasTarget("project-b", "account-1", "page-b", "edit-b"), "navigation-5"));
    observeAgentNavigationLocation("/canvas/project-b", { agentNavigation: { requestId: "navigation-5", intendedProjectId: "project-b" } });
});

function canvasTarget(projectId: string, accountId: string | null, pageId: string, editId: string): AgentCanvasTarget {
    return { projectId, accountId, pageId, editId };
}

function canvasContext(target: AgentCanvasTarget, navigationRequestId?: string): AgentCanvasContext {
    return {
        target,
        ...(navigationRequestId ? { navigationReady: { requestId: navigationRequestId, intendedProjectId: target.projectId } } : {}),
        signal: new AbortController().signal,
        snapshot: { projectId: target.projectId, title: target.projectId, nodes: [{ id: "same-node", type: "image", title: "image", position: { x: 0, y: 0 }, width: 100, height: 100 }], connections: [], selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } },
        applyOps: () => { throw new Error("not used"); },
    };
}

function resetAgentContext(t: TestContext) {
    useAgentStore.getState().setCanvasContext(null);
    t.after(() => useAgentStore.getState().setCanvasContext(null));
}
