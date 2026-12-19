import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

async function bundleTs(entryPath, prefix = "qg-failure-card-test-") {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const outFile = path.join(tmpDir, "bundle.cjs");
    await esbuild.build({
        entryPoints: [path.resolve(entryPath)],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        nodePaths: [path.resolve("web/node_modules")],
        alias: {
            "@": path.resolve("web/src"),
            "#canvas-database-scope": path.resolve("web/src/lib/canvas-database-scope.ts"),
            "#platform-api-url": path.resolve("web/src/services/api/platform-api-url.ts"),
        },
        define: {
            __APP_VERSION__: '"v1.0.0"',
            __APP_RELEASES__: "[]",
        },
    });
    const mod = require(outFile);
    return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

test("视频任务创建失败（无 taskId）保留失败卡片、节点直接展示原因，并支持在历史记录中切换与删除", async (t) => {
    const cardsMod = await bundleTs("web/src/lib/canvas/canvas-generation-cards.ts", "qg-cards-");
    const failureMod = await bundleTs("web/src/lib/canvas/canvas-generation-failure.ts", "qg-failure-");
    const historyMod = await bundleTs("web/src/lib/canvas/canvas-node-history.ts", "qg-history-");
    const assocMod = await bundleTs("web/src/lib/canvas/canvas-generation-history-association.ts", "qg-assoc-");
    t.after(() => {
        cardsMod.cleanup();
        failureMod.cleanup();
        historyMod.cleanup();
        assocMod.cleanup();
    });

    const {
        observeCanvasGenerationCard,
        discardCanvasGenerationPreparationCard,
        isCanvasGenerationHistoryCard,
        selectedCanvasGenerationCardView,
        settleRestoredCanvasGeneration,
        deleteCanvasGenerationCard,
    } = cardsMod.mod;
    const {
        resolveCanvasGenerationFailureError,
        buildCanvasMediaFailureNodeUpdate,
        shouldShowCanvasGenerationErrorToast,
    } = failureMod.mod;

    const klingErrorMsg = "生成任务创建失败，已自动全额退还预扣额度：Kling 4.5 Preview 首尾帧必须同时上传，请提供 start_image_url 和 end_image_url";
    assert.equal(resolveCanvasGenerationFailureError(new Error(klingErrorMsg), "默认失败"), klingErrorMsg);
    assert.equal(resolveCanvasGenerationFailureError("unknown", "默认失败"), "默认失败");
    assert.equal(shouldShowCanvasGenerationErrorToast({ hasObservedTargetNode: true }), false);
    assert.equal(shouldShowCanvasGenerationErrorToast({ hasObservedTargetNode: false }), true);

    // 1. Existing video node with a prior successful video
    const priorRecordId = "hist-video-ok-1";
    const priorNode = {
        id: "vid-node-1",
        type: "video",
        title: "测试视频",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: {
            status: "success",
            content: "https://cdn.example.com/ok.mp4",
            storageKey: "video:sha256:ok1",
            generationHistoryRecordId: priorRecordId,
            generationRunId: "run-ok-1",
            generationCards: [
                { id: "run-ok-1", kind: "video", status: "success", startedAt: 1000, finishedAt: 5000, resultIds: [priorRecordId] },
            ],
        },
    };

    // 2. New generation starts -> preparation card created & selected
    const runId = "run-fail-kling-1";
    const identity = { projectId: "proj-1", nodeId: "vid-node-1", kind: "video", runId };
    const startedRequested = {
        ...priorNode,
        metadata: { ...priorNode.metadata, status: "loading", generationRunId: runId, errorDetails: undefined },
    };
    const afterStart = observeCanvasGenerationCard(priorNode, startedRequested, identity, "started", 10_000);
    assert.equal(afterStart.metadata.selectedGenerationCardId, runId);

    // 3. Task creation fails BEFORE getting taskId -> record failure BEFORE finishGenerationRequest discard
    const failedRequested = buildCanvasMediaFailureNodeUpdate(afterStart, {
        errorDetails: klingErrorMsg,
        clearVideoTaskId: true,
        forceNodeError: true,
    });
    const afterFail = observeCanvasGenerationCard(afterStart, failedRequested, identity, "failed", 11_000);
    const retainedAfterFail = assocMod.mod.retainCanvasMediaOutputs(priorNode, failedRequested, afterFail, () => "ret-1");

    // 4. Subsequent discardCanvasGenerationPreparationCard (in finally) MUST NOT delete the failed card!
    const afterFinallyDiscard = discardCanvasGenerationPreparationCard(retainedAfterFail, retainedAfterFail, runId);
    const failedCard = afterFinallyDiscard.metadata.generationCards.find((c) => c.id === runId);
    assert.ok(failedCard, "失败卡片必须保留在 generationCards 中");
    assert.equal(failedCard.status, "error");
    assert.equal(failedCard.error, klingErrorMsg);
    assert.equal(isCanvasGenerationHistoryCard(failedCard), true);
    assert.equal(afterFinallyDiscard.metadata.selectedGenerationCardId, runId);
    assert.equal(afterFinallyDiscard.metadata.errorDetails, klingErrorMsg);

    // 5. On-node overlay displays the exact failure reason
    const overlayView = selectedCanvasGenerationCardView(afterFinallyDiscard);
    assert.ok(overlayView);
    assert.equal(overlayView.card.status, "error");
    assert.equal(overlayView.card.error, klingErrorMsg);

    // 6. Reload / restore keeps the failure card and its selected state
    const restored = settleRestoredCanvasGeneration(afterFinallyDiscard);
    assert.equal(restored.metadata.selectedGenerationCardId, runId);
    assert.equal(restored.metadata.generationCards.find((c) => c.id === runId)?.error, klingErrorMsg);

    // 7. User switches back to prior successful video in history -> overlay clears, video is shown
    const backToOk = historyMod.mod.applyNodeHistoryResult(
        restored,
        {
            id: priorRecordId,
            kind: "video",
            origin: "ai",
            source: "canvas-video",
            title: "之前成功的视频",
            storageKey: "video:sha256:ok1",
            fallbackUrl: "https://cdn.example.com/ok.mp4",
            createdAt: "2026-12-19T00:00:00.000Z",
            updatedAt: "2026-12-19T00:00:00.000Z",
            detachedAt: null,
            contentIdentity: "cid-ok-1",
            canvasNodeIds: [historyMod.mod.canvasNodeHistoryKey("proj-1", "vid-node-1")],
        },
        "https://cdn.example.com/ok.mp4",
    );
    assert.equal(backToOk.metadata.selectedGenerationCardId, undefined);
    assert.equal(backToOk.metadata.status, "success");
    assert.equal(backToOk.metadata.errorDetails, undefined);
    assert.equal(selectedCanvasGenerationCardView(backToOk), undefined);
    // And the failure card is STILL inspectable in history!
    assert.equal(backToOk.metadata.generationCards.find((c) => c.id === runId)?.error, klingErrorMsg);

    // 8. Deleting the failure card restores node to success state and removes the card
    const afterDelete = deleteCanvasGenerationCard(afterFinallyDiscard, runId);
    assert.equal(afterDelete.metadata.generationCards.some((c) => c.id === runId), false);
    assert.equal(afterDelete.metadata.selectedGenerationCardId, undefined);
    assert.equal(afterDelete.metadata.errorDetails, undefined);
    assert.equal(afterDelete.metadata.status, "success");
});

test("observeCanvasGenerationCard 在未经过 started 直接收到 failed 时也会选中新建失败卡片", async (t) => {
    const cardsMod = await bundleTs("web/src/lib/canvas/canvas-generation-cards.ts", "qg-cards-direct-fail-");
    t.after(cardsMod.cleanup);

    const emptyNode = {
        id: "vid-new-1",
        type: "video",
        title: "新视频",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: { status: "idle" },
    };
    const next = cardsMod.mod.observeCanvasGenerationCard(
        emptyNode,
        { ...emptyNode, metadata: { status: "error", errorDetails: "直接失败原因" } },
        { projectId: "p1", nodeId: "vid-new-1", kind: "video", runId: "run-direct-1" },
        "failed",
        5000,
    );
    assert.equal(next.metadata.selectedGenerationCardId, "run-direct-1");
    assert.equal(cardsMod.mod.selectedCanvasGenerationCardView(next)?.card.error, "直接失败原因");
});
