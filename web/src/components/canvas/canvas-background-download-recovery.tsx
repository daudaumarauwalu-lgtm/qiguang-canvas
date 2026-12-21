import { AlertCircle, ExternalLink, RefreshCw } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    isRemoteHttpMediaUrl,
    retryBackgroundMediaDownload,
    useBackgroundMediaDownloadState,
    type BackgroundMediaKind,
} from "@/services/background-media-download";
import { useThemeStore } from "@/stores/use-theme-store";

type Props = {
    src?: string;
    kind: BackgroundMediaKind;
    hasStorageKey: boolean;
    variant?: "overlay" | "card";
    onRetryExtra?: () => void;
};

export function openOriginalMediaUrl(url?: string): boolean {
    const clean = String(url || "").trim();
    if (!isRemoteHttpMediaUrl(clean)) return false;
    if (typeof window !== "undefined" && window.desktopApi?.isDesktop) {
        void window.desktopApi.openExternalUrl(clean);
        return true;
    }
    if (typeof window !== "undefined") {
        window.open(clean, "_blank", "noopener,noreferrer");
        return true;
    }
    return false;
}

const LABELS: Record<BackgroundMediaKind, { subject: string; openLabel: string; retryCardLabel: string }> = {
    image: { subject: "原图", openLabel: "打开原图", retryCardLabel: "只重试下载（不生图）" },
    video: { subject: "视频", openLabel: "打开原链接", retryCardLabel: "只重试下载（不重新生成）" },
    audio: { subject: "音频", openLabel: "打开原链接", retryCardLabel: "只重试下载（不重新生成）" },
};

export function CanvasBackgroundDownloadRecovery({
    src,
    kind,
    hasStorageKey,
    variant = "overlay",
    onRetryExtra,
}: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const bgDownload = useBackgroundMediaDownloadState(src, kind, hasStorageKey);

    if (hasStorageKey || !isRemoteHttpMediaUrl(src) || bgDownload?.status !== "error") {
        return null;
    }

    const cleanUrl = src.trim();
    const { subject, openLabel, retryCardLabel } = LABELS[kind];
    const reason = bgDownload.error || `${subject}下载失败：网络或跨域限制`;
    const stopPropagation = (event: React.SyntheticEvent) => event.stopPropagation();

    const handleRetry = (event: React.MouseEvent) => {
        event.stopPropagation();
        retryBackgroundMediaDownload(cleanUrl, kind);
        onRetryExtra?.();
    };

    const handleOpen = (event: React.MouseEvent) => {
        event.stopPropagation();
        openOriginalMediaUrl(cleanUrl);
    };

    if (variant === "card") {
        return (
            <div
                data-canvas-media-control
                data-background-download-recovery={kind}
                data-recovery-variant="card"
                role="alert"
                className="flex size-full flex-col items-center justify-center gap-2.5 px-5 py-4 text-center"
                style={{ background: theme.node.fill, color: theme.node.text }}
                onPointerDown={stopPropagation}
                onMouseDown={stopPropagation}
                onClick={stopPropagation}
            >
                <div className="flex items-center gap-1.5 text-sm font-medium">
                    <AlertCircle className="size-4 shrink-0 text-red-400" />
                    <span>{subject}下载失败</span>
                </div>
                <div className="max-w-full break-words text-xs leading-5 opacity-75">{reason}</div>
                <div className="max-w-full text-[11px] leading-4 opacity-55">
                    结果已生成，临时链接可能失效；请只重试下载或先打开原链接另存为
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                    <button
                        type="button"
                        data-recovery-action="retry-download"
                        className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={handleRetry}
                    >
                        <RefreshCw className="size-3.5" />
                        <span>{retryCardLabel}</span>
                    </button>
                    <button
                        type="button"
                        data-recovery-action="open-original"
                        title="在浏览器打开原链接，可右键另存为"
                        className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={handleOpen}
                    >
                        <ExternalLink className="size-3.5" />
                        <span>{openLabel}</span>
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div
            data-canvas-media-control
            data-background-download-recovery={kind}
            data-recovery-variant="overlay"
            role="status"
            className="absolute right-2.5 top-2.5 z-20 flex max-w-[calc(100%-20px)] flex-wrap items-center gap-1 rounded-full bg-red-950/85 px-2 py-1 text-[11px] font-medium text-red-100 shadow-sm backdrop-blur-sm"
            title={`${reason} · 临时链接可能过期，可只重试下载（不重新生成）或打开原链接另存为`}
            onPointerDown={stopPropagation}
            onMouseDown={stopPropagation}
            onClick={stopPropagation}
        >
            <button
                type="button"
                data-recovery-action="retry-download"
                className="flex cursor-pointer items-center gap-1 rounded-full px-1.5 py-0.5 transition hover:bg-white/15"
                title={`${reason} · 只重试下载保存到本地，不会重新生成`}
                onClick={handleRetry}
            >
                <RefreshCw className="size-3 shrink-0" />
                <span>只重试下载</span>
            </button>
            <span className="h-3 w-px bg-red-200/30" aria-hidden="true" />
            <button
                type="button"
                data-recovery-action="open-original"
                className="flex cursor-pointer items-center gap-1 rounded-full px-1.5 py-0.5 transition hover:bg-white/15"
                title="在浏览器打开原链接，可右键另存为"
                onClick={handleOpen}
            >
                <ExternalLink className="size-3 shrink-0" />
                <span>{openLabel}</span>
            </button>
        </div>
    );
}
