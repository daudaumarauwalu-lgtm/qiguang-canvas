import type { CSSProperties } from "react";
import { Alert, Button, Modal, Tag, Timeline } from "antd";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useVersionCheck } from "@/hooks/use-version-check";
import { APP_VERSION } from "@/constant/env";

function getTagColor(type: string) {
    if (type === "新增" || type === "Added") return "green";
    if (type === "修复" || type === "Fixed") return "red";
    if (type === "调整" || type === "Changed") return "blue";
    if (type === "文档" || type === "Docs") return "purple";
    return "default";
}

function releaseTypeLabel(type: string, t: TFunction) {
    const key = ({ 新增: "added", 修复: "fixed", 调整: "changed", 优化: "optimized", 文档: "docs" } as Record<string, string>)[type];
    return key ? t(`version.types.${key}`) : type;
}

type VersionReleaseModalProps = {
    className?: string;
    style?: CSSProperties;
};

export function VersionReleaseModal({ className, style }: VersionReleaseModalProps) {
    const { t } = useTranslation();
    const { open, setOpen, openReleaseModal, latestVersion, releases, checking, hasNewVersion, updateResult, checkLatestRelease } = useVersionCheck();

    const openUrl = (url?: string) => {
        if (!url) return;
        if (window.desktopApi?.isDesktop) {
            void window.desktopApi.openExternalUrl(url);
        } else {
            window.open(url, "_blank", "noopener,noreferrer");
        }
    };

    return (
        <>
            <button
                type="button"
                className={className || "shrink-0 cursor-pointer text-xs font-medium text-stone-500 transition hover:text-stone-950 dark:text-stone-400 dark:hover:text-white"}
                style={style}
                onClick={openReleaseModal}
                title={hasNewVersion ? `发现新版本 ${latestVersion}` : "查看版本与检查更新"}
            >
                <span className="relative inline-flex items-center px-1">
                    {APP_VERSION}
                    {hasNewVersion ? <span className="absolute -right-1 -top-0.5 size-2 rounded-full bg-green-500" /> : null}
                </span>
            </button>
            <Modal title="软件版本与检查更新" open={open} width={680} centered footer={null} onCancel={() => setOpen(false)}>
                <div className="mb-4 grid grid-cols-2 gap-3">
                    <div className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                        <div className="text-xs text-stone-500 dark:text-stone-400">当前版本</div>
                        <div className="mt-1 text-base font-semibold text-stone-950 dark:text-stone-100">{APP_VERSION}</div>
                    </div>
                    <div className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                        <div className="flex items-center justify-between gap-3">
                            <div className="text-xs text-stone-500 dark:text-stone-400">最新版本</div>
                            <button
                                type="button"
                                className="cursor-pointer bg-transparent p-0 text-xs font-medium text-blue-500 underline-offset-2 hover:underline"
                                onClick={() => void checkLatestRelease(true)}
                            >
                                {checking ? "正在检查…" : "立即检查更新"}
                            </button>
                        </div>
                        <div className="mt-1 text-base font-semibold text-stone-950 dark:text-stone-100">{latestVersion}</div>
                    </div>
                </div>

                {updateResult && updateResult.status === "has-update" && (
                    <Alert
                        type="success"
                        showIcon
                        className="mb-4"
                        message={`发现新版本 ${updateResult.latestVersion}`}
                        description={
                            <div className="space-y-2">
                                <p>如直接从 GitHub 下载较慢，可前往群文件或备用网盘下载。</p>
                                {updateResult.releaseNotes && <p className="whitespace-pre-wrap text-xs opacity-80">{updateResult.releaseNotes}</p>}
                                <div className="flex flex-wrap gap-2 pt-1">
                                    {updateResult.fallbackDownloadUrl && (
                                        <Button type="primary" size="small" onClick={() => openUrl(updateResult.fallbackDownloadUrl)}>
                                            打开备用网盘 / 群文件下载
                                        </Button>
                                    )}
                                    {updateResult.htmlUrl && (
                                        <Button size="small" onClick={() => openUrl(updateResult.htmlUrl)}>
                                            前往 GitHub 下载页面
                                        </Button>
                                    )}
                                </div>
                            </div>
                        }
                    />
                )}

                {updateResult && (updateResult.status === "unreachable" || updateResult.status === "unconfigured") && (
                    <Alert
                        type="info"
                        showIcon
                        className="mb-4"
                        message={updateResult.status === "unreachable" ? "当前网络直连 GitHub 较慢或超时" : "版本更新提示"}
                        description={
                            <div className="space-y-2">
                                <p>{updateResult.message}</p>
                                {updateResult.fallbackNotice && <p className="text-xs opacity-75">{updateResult.fallbackNotice}</p>}
                                <div className="flex flex-wrap gap-2 pt-1">
                                    {updateResult.fallbackDownloadUrl && (
                                        <Button type="primary" size="small" onClick={() => openUrl(updateResult.fallbackDownloadUrl)}>
                                            前往备用网盘下载
                                        </Button>
                                    )}
                                    {updateResult.htmlUrl && (
                                        <Button size="small" onClick={() => openUrl(updateResult.htmlUrl)}>
                                            打开 GitHub Releases
                                        </Button>
                                    )}
                                </div>
                            </div>
                        }
                    />
                )}

                <div className="max-h-[50vh] overflow-y-auto pr-2">
                    <Timeline
                        items={releases.map((release) => ({
                            content: (
                                <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-semibold text-stone-950 dark:text-stone-100">
                                            {release.version === "Unreleased" ? t("version.unreleased") : release.version}
                                        </span>
                                        <span className="text-xs text-stone-500 dark:text-stone-400">{release.date}</span>
                                        <div className="flex min-w-0 items-center gap-1.5">
                                            {release.version === latestVersion ? <Tag color="green">最新</Tag> : null}
                                            {release.version === APP_VERSION ? <Tag>当前</Tag> : null}
                                        </div>
                                    </div>
                                    <div className="mt-2 space-y-1.5">
                                        {release.items.map((item, index) => (
                                            <div key={`${release.version}-${index}`} className="flex items-start gap-2 text-sm leading-6 text-stone-700 dark:text-stone-300">
                                                <Tag color={getTagColor(item.type)} className="m-0 mt-0.5 shrink-0 whitespace-nowrap">
                                                    {releaseTypeLabel(item.type, t)}
                                                </Tag>
                                                <span className="min-w-0 flex-1">{item.content}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ),
                        }))}
                    />
                </div>
            </Modal>
        </>
    );
}
