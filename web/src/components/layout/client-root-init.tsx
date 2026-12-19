import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { App, Button, Space } from "antd";

import { flushCanvasLocalSave, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { flushBeforeDesktopClose } from "@/services/desktop-close-flush";
import { initializeGenerationHistory, scheduleGenerationRetention } from "@/services/generation-history-runtime";
import { setMediaPreviewAccount } from "@/services/media-preview-cache";
import { setCanvasOriginalAccount } from "@/services/canvas-original-read";
import { legacyImageFilesStore, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { legacyMediaFilesStore, resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { createCanvasNode, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { listGenerationRecords, recordSuccessfulOutput } from "@/services/generation-history";
import { listPromptLibrary, savePromptLibraryItem } from "@/services/api/prompt-library";
import { useThemeStore } from "@/stores/use-theme-store";
import { scheduleLegacyMediaSilentMigration } from "@/services/desktop-media-storage";
import { seedMissingDesktopStateFilesFromExistingDb } from "@/services/desktop-state-mirror";
import { fetchQiguangModelSquare, QIGUANG_CHANNEL_ID } from "@/lib/qiguang-relay-preset";
import { useConfigStore, withLocalProxy } from "@/stores/use-config-store";
import { useQiguangBalanceStore } from "@/stores/use-qiguang-balance-store";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import { useVersionStore } from "@/stores/use-version-store";

export function ClientRootInit({ children }: { children: ReactNode }) {
    const { notification } = App.useApp();
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const assetsHydrated = useAssetStore((state) => state.hydrated);
    const backupRestoreCheckedRef = useRef(false);
    const desktopSeedCheckedRef = useRef(false);
    const qiguangChannel = useConfigStore((state) => state.config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID));
    const qiguangEnabled = qiguangChannel ? qiguangChannel.enabled !== false : false;
    const qiguangBaseUrl = qiguangChannel?.baseUrl || "";
    const qiguangApiKey = qiguangChannel?.apiKey || "";
    const pricingSyncedRef = useRef(false);
    const updateResult = useVersionStore((state) => state.updateResult);
    const dismissedVersion = useVersionStore((state) => state.dismissedVersion);
    const startupNoticeShownForVersion = useVersionStore((state) => state.startupNoticeShownForVersion);
    const autoCheckOnStartup = useVersionStore((state) => state.autoCheckOnStartup);
    const startupCheckTriggered = useVersionStore((state) => state.startupCheckTriggered);

    useEffect(() => {
        setMediaPreviewAccount("local");
        setCanvasOriginalAccount("local");
    }, []);

    useEffect(() => {
        const unregister = window.desktopApi?.onBeforeWindowClose?.(() => flushBeforeDesktopClose());
        return () => unregister?.();
    }, []);

    useEffect(() => {
        if (!canvasHydrated || backupRestoreCheckedRef.current) return;
        backupRestoreCheckedRef.current = true;
        const listBackups = window.desktopApi?.listProjectBackupJsons;
        if (!listBackups) return;
        const state = useCanvasStore.getState();
        if (state.projects.length > 0 || state.deletedProjects.length > 0) return;
        void listBackups()
            .then(async (backups) => {
                if (!Array.isArray(backups) || backups.length === 0) return;
                const latestState = useCanvasStore.getState();
                if (latestState.projects.length > 0 || latestState.deletedProjects.length > 0) return;
                latestState.replaceProjects(backups as CanvasProject[]);
                await flushCanvasLocalSave().catch(() => undefined);
            })
            .catch(() => undefined);
    }, [canvasHydrated]);

    useEffect(() => {
        if (!canvasHydrated || !assetsHydrated || desktopSeedCheckedRef.current) return;
        desktopSeedCheckedRef.current = true;
        scheduleLegacyMediaSilentMigration(legacyImageFilesStore, legacyMediaFilesStore);
        void seedMissingDesktopStateFilesFromExistingDb();
    }, [assetsHydrated, canvasHydrated]);

    useEffect(() => {
        if (pricingSyncedRef.current) return;
        const runtime = window.desktopApi?.getRuntimeInfo?.();
        if (runtime?.isAutomationRun) return;
        pricingSyncedRef.current = true;
        const currentChannel = useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
        if (!currentChannel) return;
        void fetchQiguangModelSquare(
            currentChannel.baseUrl,
            () => useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID)?.models || [],
            withLocalProxy,
        )
            .then((result) => {
                useQiguangBalanceStore.getState().setRechargeWechat(result.rechargeWechat);
                const latestChannels = useConfigStore.getState().config.channels;
                if (!latestChannels.some((ch) => ch.id === QIGUANG_CHANNEL_ID)) return;
                useConfigStore.getState().updateConfig(
                    "channels",
                    latestChannels.map((ch) => (ch.id === QIGUANG_CHANNEL_ID ? { ...ch, models: result.models } : ch)),
                );
            })
            .catch(() => undefined);
    }, []);

    useEffect(() => {
        const runtime = window.desktopApi?.getRuntimeInfo?.();
        if (runtime?.isAutomationRun) return;
        if (!qiguangEnabled || !qiguangApiKey.trim()) {
            void useQiguangBalanceStore.getState().refreshBalance({ force: true });
            return;
        }
        const timer = setTimeout(() => {
            void useQiguangBalanceStore.getState().refreshBalance({ force: true });
        }, 600);
        return () => clearTimeout(timer);
    }, [qiguangApiKey, qiguangBaseUrl, qiguangEnabled]);

    useEffect(() => {
        const runtime = window.desktopApi?.getRuntimeInfo?.();
        if (!runtime?.isAutomationRun) return;
        const win = window as unknown as { __qiguangAutomationDiag?: unknown };
        win.__qiguangAutomationDiag = {
            isReady: () => useCanvasStore.getState().hydrated && useAssetStore.getState().hydrated,
            async runWritePhase() {
                const canvasEl = document.createElement("canvas");
                canvasEl.width = 2;
                canvasEl.height = 2;
                const ctx = canvasEl.getContext("2d")!;
                ctx.fillStyle = "#f59e0b";
                ctx.fillRect(0, 0, 2, 2);
                const pngBlob = await new Promise<Blob>((resolve, reject) => {
                    canvasEl.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png encode failed"))), "image/png");
                });
                const uploadedImg = await uploadImage(pngBlob);

                const mp4Bytes = new Uint8Array(16 * 1024);
                // ftyp box: size=20, 'ftyp', 'isom'
                mp4Bytes.set([0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d], 0);
                // mdat box: size=16364, 'mdat'
                const mdatLen = mp4Bytes.length - 20;
                mp4Bytes[20] = (mdatLen >>> 24) & 0xff;
                mp4Bytes[21] = (mdatLen >>> 16) & 0xff;
                mp4Bytes[22] = (mdatLen >>> 8) & 0xff;
                mp4Bytes[23] = mdatLen & 0xff;
                mp4Bytes.set([0x6d, 0x64, 0x61, 0x74], 24);
                for (let i = 28; i < mp4Bytes.length; i += 1) {
                    mp4Bytes[i] = (i * 17 + 5) & 0xff;
                }
                const sliceBytes = mp4Bytes.slice(16, 80);
                const videoSlice16to79Base64 = btoa(String.fromCharCode(...sliceBytes));
                const uploadedVid = await uploadMediaFile(new Blob([mp4Bytes], { type: "video/mp4" }), "video");

                const projectId = useCanvasStore.getState().createProject("跨缓存恢复验证画布");
                const imgNode = createCanvasNode("image", { x: 100, y: 100 }, imageMetadata(uploadedImg), { title: "测试图片" });
                const vidNode = createCanvasNode("video", { x: 500, y: 100 }, videoMetadata(uploadedVid), { title: "测试视频" });
                useCanvasStore.getState().updateProject(projectId, { nodes: [imgNode, vidNode], connections: [] });

                await recordSuccessfulOutput({
                    id: "smoke-hist-1",
                    status: "success",
                    kind: "image",
                    origin: "ai",
                    source: "canvas",
                    title: "测试生图记录",
                    prompt: "测试提示词",
                    model: "demo-model",
                    storageKey: uploadedImg.storageKey,
                    width: uploadedImg.width,
                    height: uploadedImg.height,
                    bytes: uploadedImg.bytes,
                    mimeType: uploadedImg.mimeType,
                    canvasNodeId: imgNode.id,
                });

                const assetConf = useAssetStore.getState().addAssetPersisted(
                    {
                        kind: "image",
                        title: "测试收藏素材",
                        coverUrl: "",
                        tags: ["smoke"],
                        data: {
                            storageKey: uploadedImg.storageKey,
                            width: uploadedImg.width,
                            height: uploadedImg.height,
                            bytes: uploadedImg.bytes,
                            mimeType: uploadedImg.mimeType,
                        },
                    },
                    "smoke-asset-1",
                );
                await assetConf.persisted;

                await savePromptLibraryItem(
                    {
                        id: "smoke-prompt-1",
                        title: "我的自定义提示词",
                        content: "测试提示词内容",
                        sortOrder: 10,
                        revision: "0",
                    },
                    null,
                    "local",
                );

                useThemeStore.getState().setTheme("warm-paper");
                await new Promise((r) => setTimeout(r, 250));
                await flushBeforeDesktopClose();

                return {
                    ok: true,
                    projectId,
                    imageKey: uploadedImg.storageKey,
                    imageBytes: uploadedImg.bytes,
                    videoKey: uploadedVid.storageKey,
                    videoBytes: uploadedVid.bytes,
                    videoSlice16to79Base64,
                };
            },
            async runVerifyPhase(expected: {
                projectId: string;
                imageKey: string;
                imageBytes: number;
                videoKey: string;
                videoBytes: number;
                videoSlice16to79Base64: string;
            }) {
                const project = useCanvasStore.getState().projects.find((p) => p.id === expected.projectId);
                const projectOk = Boolean(project && project.title === "跨缓存恢复验证画布" && project.nodes.length === 2);

                const imageUrl = await resolveImageUrl(expected.imageKey);
                const imageUrlOk = imageUrl.startsWith("qiguang://media/");
                const imgRes = await fetch(imageUrl);
                const imgBuf = new Uint8Array(await imgRes.arrayBuffer());
                const imgDecoded = await new Promise<{ w: number; h: number }>((resolve) => {
                    const el = new Image();
                    el.onload = () => resolve({ w: el.naturalWidth, h: el.naturalHeight });
                    el.onerror = () => resolve({ w: 0, h: 0 });
                    el.src = imageUrl;
                });
                const imageOk = imageUrlOk && imgRes.status === 200 && imgBuf.byteLength === expected.imageBytes && imgDecoded.w === 2 && imgDecoded.h === 2;

                const videoUrl = await resolveMediaUrl(expected.videoKey);
                const videoUrlOk = videoUrl.startsWith("qiguang://media/");
                const rangeRes = await fetch(videoUrl, { headers: { Range: "bytes=16-79" } });
                const rangeBuf = new Uint8Array(await rangeRes.arrayBuffer());
                const rangeBase64 = btoa(String.fromCharCode(...rangeBuf));
                const contentRange = rangeRes.headers.get("content-range") || "";
                const videoOk = videoUrlOk && rangeRes.status === 206 && contentRange.startsWith("bytes 16-79/") && rangeBase64 === expected.videoSlice16to79Base64;

                const historyRecords = await listGenerationRecords();
                const historyOk = historyRecords.some((r) => r.id === "smoke-hist-1" && r.storageKey === expected.imageKey);

                const assetsOk = useAssetStore.getState().assets.some((a) => a.id === "smoke-asset-1");

                const prompts = await listPromptLibrary();
                const promptsOk = prompts.some((p) => p.id === "smoke-prompt-1" && p.title === "我的自定义提示词");

                const themeOk = useThemeStore.getState().theme === "warm-paper";

                return {
                    ok: projectOk && imageOk && videoOk && historyOk && assetsOk && promptsOk && themeOk,
                    checks: { projectOk, imageOk, videoOk, historyOk, assetsOk, promptsOk, themeOk },
                    details: { imageUrl, videoUrl, rangeStatus: rangeRes.status, contentRange, imgDecoded },
                };
            },
        };
    }, []);

    useEffect(() => {
        const runtime = window.desktopApi?.getRuntimeInfo?.();
        if (runtime?.isAutomationRun || !window.desktopApi?.isDesktop) return;
        if (!autoCheckOnStartup || startupCheckTriggered) return;
        const timer = window.setTimeout(() => {
            useVersionStore.getState().markStartupCheckTriggered();
            void useVersionStore.getState().checkLatestRelease();
        }, 3000);
        return () => window.clearTimeout(timer);
    }, [autoCheckOnStartup, startupCheckTriggered]);

    useEffect(() => {
        if (!updateResult?.hasUpdate || !updateResult.latestVersion) return;
        const version = updateResult.latestVersion.trim();
        if (!version || version === dismissedVersion || startupNoticeShownForVersion === version) return;
        useVersionStore.getState().markStartupNoticeShown(version);
        const noticeKey = `qiguang-update-${version}`;
        notification.info({
            key: noticeKey,
            placement: "topRight",
            duration: 12,
            message: `发现新版本 ${version}`,
            description: "可前往「设置 → 检查更新」查看新功能并下载；暂不更新也可以继续正常使用当前版本。",
            actions: (
                <Space>
                    <Button
                        size="small"
                        type="primary"
                        onClick={() => {
                            notification.destroy(noticeKey);
                            useSettingsDialogStore.getState().open({ category: "update" });
                        }}
                    >
                        去查看更新
                    </Button>
                    <Button
                        size="small"
                        onClick={() => {
                            useVersionStore.getState().dismissVersion(version);
                            notification.destroy(noticeKey);
                        }}
                    >
                        暂不提醒此版本
                    </Button>
                </Space>
            ),
        });
    }, [dismissedVersion, notification, startupNoticeShownForVersion, updateResult]);

    useEffect(() => {
        window.addEventListener("focus", scheduleGenerationRetention);
        return () => window.removeEventListener("focus", scheduleGenerationRetention);
    }, []);

    useEffect(() => {
        void initializeGenerationHistory(canvasHydrated, assetsHydrated).catch((error) =>
            console.error("Generation history initialization failed", error),
        );
    }, [assetsHydrated, canvasHydrated]);

    return <>{children}</>;
}
