import { useState } from "react";
import { Alert, Button, Collapse, Input, Space, Switch, Tag, Timeline } from "antd";
import { Download, ExternalLink, FolderArchive, RefreshCw, Sparkles } from "lucide-react";

import { APP_VERSION } from "@/constant/env";
import { useVersionCheck } from "@/hooks/use-version-check";
import { useConfigStore } from "@/stores/use-config-store";
import { getEffectiveGithubRepo } from "@/stores/use-version-store";

function getTagColor(type: string) {
    if (type === "新增" || type === "Added") return "green";
    if (type === "修复" || type === "Fixed") return "red";
    if (type === "调整" || type === "Changed") return "blue";
    if (type === "优化" || type === "Optimized") return "cyan";
    if (type === "文档" || type === "Docs") return "purple";
    return "default";
}

function formatDateTime(timestamp: number | null) {
    if (!timestamp) return "";
    const d = new Date(timestamp);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatFileSize(bytes?: number) {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
    const mb = bytes / (1024 * 1024);
    return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function openExternal(url?: string) {
    if (!url) return;
    if (typeof window !== "undefined" && window.desktopApi?.isDesktop) {
        void window.desktopApi.openExternalUrl(url);
        return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
}

export function AppUpdateSettingsPanel() {
    const updateSettings = useConfigStore((state) => state.updateSettings);
    const updateUpdateSettings = useConfigStore((state) => state.updateUpdateSettings);
    const {
        checking,
        latestVersion,
        hasNewVersion,
        releases,
        updateResult,
        lastCheckedAt,
        autoCheckOnStartup,
        dismissedVersion,
        checkLatestRelease,
        setAutoCheckOnStartup,
        dismissVersion,
        clearDismissedVersion,
    } = useVersionCheck();
    const [advancedOpen, setAdvancedOpen] = useState(false);

    const repo = getEffectiveGithubRepo(updateSettings, updateResult);
    const repoUrl = repo ? `https://github.com/${repo}` : "";
    const releasesPageUrl = updateResult?.htmlUrl || (repo ? `https://github.com/${repo}/releases` : "");
    const fallbackUrl = String(updateResult?.fallbackDownloadUrl || updateSettings.fallbackDownloadUrl || "").trim();
    const fallbackNotice = String(updateResult?.fallbackNotice || updateSettings.fallbackNotice || "").trim();
    const runtimePlatform = typeof window !== "undefined" ? window.desktopApi?.getRuntimeInfo?.()?.platform : undefined;
    const isMacRuntime = runtimePlatform === "darwin" || /\.dmg$/i.test(updateResult?.installerName || "");
    const macArchSuffix = /arm64/i.test(updateResult?.installerName || "")
        ? " · Apple 芯片"
        : /x64|x86_64|intel/i.test(updateResult?.installerName || "")
          ? " · Intel 芯片"
          : "";
    const installerButtonLabel = isMacRuntime
        ? `下载新版 Mac 安装包 (.dmg)${macArchSuffix}${updateResult?.installerSize ? ` · ${formatFileSize(updateResult.installerSize)}` : ""}`
        : `下载新版安装包 (.exe)${updateResult?.installerSize ? ` · ${formatFileSize(updateResult.installerSize)}` : ""}`;
    const portableButtonLabel = isMacRuntime ? "下载新版 Mac 压缩包 (.zip)" : "下载免安装绿色版 (.zip)";

    const statusTag = checking ? (
        <Tag color="processing" className="!m-0">正在检查…</Tag>
    ) : hasNewVersion ? (
        <Tag color="success" className="!m-0">发现新版本 {latestVersion}</Tag>
    ) : updateResult?.status === "unreachable" ? (
        <Tag color="warning" className="!m-0">
            {updateResult.reason === "rate-limited"
                ? "当前节点查询受限"
                : updateResult.reason === "http-error"
                  ? "GitHub 暂时异常"
                  : "暂时连不上 GitHub"}
        </Tag>
    ) : updateResult?.status === "up-to-date" ? (
        <Tag color="green" className="!m-0">已是最新版</Tag>
    ) : (
        <Tag className="!m-0">未检查</Tag>
    );

    return (
        <div className="space-y-4">
            {/* 当前版本与检查按钮 */}
            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-semibold">栖光画境 {APP_VERSION}</span>
                            {statusTag}
                        </div>
                        <div className="text-xs opacity-70">
                            {lastCheckedAt ? `上次检查：${formatDateTime(lastCheckedAt)} · ` : ""}
                            不更新也可以继续正常使用当前版本；新版可按需随时下载覆盖安装，不会丢失本地画布与密钥。
                        </div>
                    </div>
                    <Space wrap>
                        <Button type="primary" icon={<RefreshCw className={`size-4 ${checking ? "animate-spin" : ""}`} />} loading={checking} onClick={() => void checkLatestRelease(true)}>
                            立即检查更新
                        </Button>
                        {repoUrl && (
                            <Button icon={<ExternalLink className="size-4" />} onClick={() => openExternal(repoUrl)}>
                                访问 GitHub 仓库
                            </Button>
                        )}
                    </Space>
                </div>

                {/* 发现新版本 */}
                {updateResult?.status === "has-update" && (
                    <Alert
                        type="success"
                        showIcon
                        icon={<Sparkles className="size-4" />}
                        message={`发现新版本 ${updateResult.latestVersion}${updateResult.publishedAt ? `（${updateResult.publishedAt.slice(0, 10)} 发布）` : ""}`}
                        description={
                            <div className="mt-1 space-y-3">
                                {updateResult.releaseNotes && (
                                    <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg bg-black/5 p-2.5 text-xs leading-5 dark:bg-white/5">
                                        {updateResult.releaseNotes}
                                    </div>
                                )}
                                <Space wrap>
                                    {updateResult.installerUrl && (
                                        <Button type="primary" icon={<Download className="size-4" />} onClick={() => openExternal(updateResult.installerUrl)}>
                                            {installerButtonLabel}
                                        </Button>
                                    )}
                                    {updateResult.portableUrl && (
                                        <Button icon={<FolderArchive className="size-4" />} onClick={() => openExternal(updateResult.portableUrl)}>
                                            {portableButtonLabel}
                                        </Button>
                                    )}
                                    {releasesPageUrl && (
                                        <Button icon={<ExternalLink className="size-4" />} onClick={() => openExternal(releasesPageUrl)}>
                                            前往 GitHub 发布页
                                        </Button>
                                    )}
                                    {fallbackUrl && (
                                        <Button onClick={() => openExternal(fallbackUrl)}>打开国内备用网盘</Button>
                                    )}
                                    {dismissedVersion !== updateResult.latestVersion && (
                                        <Button type="text" onClick={() => dismissVersion(updateResult.latestVersion)}>
                                            暂不提醒此版本
                                        </Button>
                                    )}
                                </Space>
                                <div className="text-xs opacity-75">
                                    {isMacRuntime
                                        ? "下载 .dmg 后拖入「应用程序」覆盖即可，所有画布、素材与密钥完整保留；首次打开如提示“无法验证开发者”，请右键图标点「打开」。"
                                        : "不更新也能正常使用；下载新版本后直接覆盖安装或解压替换即可，所有画布、素材与模型密钥都会完整保留。"}
                                </div>
                            </div>
                        }
                    />
                )}

                {/* 国内直连 GitHub 超时、限流或不可达 */}
                {updateResult?.status === "unreachable" && (
                    <Alert
                        type="info"
                        showIcon
                        message={
                            updateResult.reason === "rate-limited"
                                ? "当前网络节点查询 GitHub 过于频繁（临时限流），不影响正常使用"
                                : updateResult.reason === "http-error"
                                  ? "GitHub 更新服务暂时异常，不影响正常使用"
                                  : "暂时连不上 GitHub（国内网络常见情况），不影响正常使用"
                        }
                        description={
                            <div className="mt-1 space-y-2">
                                {updateResult.message && <div className="text-xs opacity-85">{updateResult.message}</div>}
                                {fallbackNotice && fallbackNotice !== updateResult.message && (
                                    <div className="text-xs opacity-75">{fallbackNotice}</div>
                                )}
                                <Space wrap>
                                    {fallbackUrl && (
                                        <Button type="primary" size="small" onClick={() => openExternal(fallbackUrl)}>
                                            打开国内备用网盘 / 群文件
                                        </Button>
                                    )}
                                    {releasesPageUrl && (
                                        <Button size="small" icon={<ExternalLink className="size-3.5" />} onClick={() => openExternal(releasesPageUrl)}>
                                            打开 GitHub 下载页
                                        </Button>
                                    )}
                                </Space>
                            </div>
                        }
                    />
                )}

                {/* 未配置仓库提示 */}
                {updateResult?.status === "unconfigured" && (
                    <Alert type="info" showIcon message="尚未绑定开源仓库地址" description={updateResult.message} />
                )}

                {/* 提醒偏好 */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-current/10 pt-3">
                    <div>
                        <div className="text-sm font-medium">启动软件时自动检查更新并提醒</div>
                        <div className="text-xs opacity-65">仅在后台静默检查，有新版时右上角温和提示一次，不会弹窗打断创作。</div>
                    </div>
                    <Switch checked={autoCheckOnStartup} onChange={setAutoCheckOnStartup} aria-label="启动软件时自动检查更新并提醒" />
                </div>

                {dismissedVersion && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-black/5 px-3 py-2 text-xs dark:bg-white/5">
                        <span className="opacity-80">已设为暂不提醒版本：{dismissedVersion}</span>
                        <Button size="small" type="link" className="!px-0" onClick={clearDismissedVersion}>
                            恢复提醒
                        </Button>
                    </div>
                )}
            </div>

            {/* 更新记录 */}
            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="text-sm font-semibold">版本更新记录</div>
                <div className="max-h-72 overflow-y-auto pr-2">
                    <Timeline
                        items={releases.map((release) => ({
                            content: (
                                <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-semibold">
                                            {release.version === "Unreleased" ? "待发布" : release.version}
                                        </span>
                                        <span className="text-xs opacity-60">{release.date}</span>
                                        {release.version === latestVersion ? <Tag color="green" className="!m-0">最新</Tag> : null}
                                        {release.version === APP_VERSION ? <Tag className="!m-0">当前</Tag> : null}
                                    </div>
                                    <div className="mt-2 space-y-1.5">
                                        {release.items.map((item, index) => (
                                            <div key={`${release.version}-${index}`} className="flex items-start gap-2 text-xs leading-5 opacity-90">
                                                <Tag color={getTagColor(item.type)} className="m-0 mt-0.5 shrink-0 whitespace-nowrap">
                                                    {item.type}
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
            </div>

            {/* 高级 / 备用下载设置（默认折叠） */}
            <Collapse
                ghost
                activeKey={advancedOpen ? ["advanced"] : []}
                onChange={(keys) => setAdvancedOpen(Array.isArray(keys) ? keys.includes("advanced") : Boolean(keys))}
                items={[
                    {
                        key: "advanced",
                        label: <span className="text-xs font-medium opacity-75">高级 / 备用下载设置（一般用户不用改，群主发版用）</span>,
                        children: (
                            <div className="grid grid-cols-1 gap-3 pt-1">
                                <div>
                                    <div className="mb-1 text-xs opacity-70">GitHub 开源仓库地址（留空时自动使用软件内置官方仓库）</div>
                                    <Input
                                        value={updateSettings.githubRepo || ""}
                                        onChange={(e) => updateUpdateSettings({ githubRepo: e.target.value })}
                                        placeholder={repo ? `默认：${repo}` : "例如：your-name/qiguang-canvas"}
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">国内备用网盘 / 群文件下载地址（直连 GitHub 较慢时提示给群友）</div>
                                    <Input
                                        value={updateSettings.fallbackDownloadUrl || ""}
                                        onChange={(e) => updateUpdateSettings({ fallbackDownloadUrl: e.target.value })}
                                        placeholder="例如：https://pan.quark.cn/s/..."
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">更新提示附言</div>
                                    <Input
                                        value={updateSettings.fallbackNotice || ""}
                                        onChange={(e) => updateUpdateSettings({ fallbackNotice: e.target.value })}
                                        placeholder="如直接下载较慢，可前往群文件或备用网盘下载。"
                                    />
                                </div>
                            </div>
                        ),
                    },
                ]}
            />
        </div>
    );
}
