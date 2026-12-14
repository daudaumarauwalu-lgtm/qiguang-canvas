import { useState } from "react";
import { Alert, App, Button, Input, Space } from "antd";
import { FolderCog, FolderOpen, RefreshCw } from "lucide-react";

import { APP_VERSION } from "@/constant/env";
import { useVersionCheck } from "@/hooks/use-version-check";
import { useConfigStore } from "@/stores/use-config-store";

export function LocalStorageAboutPanel() {
    const { message } = App.useApp();
    const updateSettings = useConfigStore((state) => state.updateSettings);
    const updateUpdateSettings = useConfigStore((state) => state.updateUpdateSettings);
    const { checking, updateResult, checkLatestRelease, openReleaseModal } = useVersionCheck();
    const [pendingDir, setPendingDir] = useState<string | null>(null);

    const runtime = typeof window !== "undefined" && window.desktopApi?.isDesktop ? window.desktopApi.getRuntimeInfo() : null;

    const handleChooseDataDir = async () => {
        if (!window.desktopApi?.isDesktop) return;
        const result = await window.desktopApi.chooseDataDir();
        if (result.canceled) return;
        setPendingDir(result.dataDir);
        message.success("已设置新的本地保存位置，重启软件后生效。");
    };

    return (
        <div className="space-y-4">
            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="text-sm font-semibold">本地数据保存位置</div>
                <p className="text-xs opacity-75">
                    你的所有画布工程、生成的图片和视频原件、本地模型配置单，都保存在你自己的电脑文件夹里，不会上传到任何第三方服务器。
                </p>

                {runtime ? (
                    <>
                        <div className="rounded-lg bg-black/5 px-3 py-2 text-xs break-all dark:bg-white/5">
                            <div>
                                <span className="opacity-60">数据总目录：</span>
                                <span className="font-medium">{runtime.dataDir}</span>
                            </div>
                            <div className="mt-1">
                                <span className="opacity-60">渠道配置单：</span>
                                <span className="font-medium">{runtime.configFilePath}</span>
                            </div>
                        </div>
                        <Space wrap>
                            <Button icon={<FolderOpen className="size-4" />} onClick={() => void window.desktopApi?.openDataDir()}>
                                打开数据文件夹
                            </Button>
                            <Button icon={<FolderCog className="size-4" />} onClick={() => void handleChooseDataDir()}>
                                更改保存目录
                            </Button>
                        </Space>
                        {pendingDir && (
                            <Alert
                                type="info"
                                showIcon
                                message={`新数据目录已设为：${pendingDir}`}
                                description="完全关闭并重新打开「栖光画境」后即会使用新目录。"
                            />
                        )}
                    </>
                ) : (
                    <Alert
                        type="info"
                        showIcon
                        message="当前正在浏览器预览模式下运行"
                        description="打包成桌面版打开后，这里会显示你电脑上的真实本地数据文件夹路径，并支持一键打开和更换存储盘符。"
                    />
                )}
            </div>

            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <div className="text-sm font-semibold">软件版本与检查更新</div>
                        <div className="text-xs opacity-70">当前版本：{APP_VERSION}</div>
                    </div>
                    <Space>
                        <Button icon={<RefreshCw className="size-4" />} loading={checking} onClick={() => void checkLatestRelease(true)}>
                            立即检查更新
                        </Button>
                        <Button onClick={openReleaseModal}>查看更新记录</Button>
                    </Space>
                </div>

                {updateResult && (
                    <Alert
                        type={updateResult.status === "has-update" ? "success" : "info"}
                        showIcon
                        message={updateResult.message}
                        description={updateResult.fallbackNotice}
                    />
                )}

                <div className="grid grid-cols-1 gap-3 pt-1">
                    <div>
                        <div className="mb-1 text-xs opacity-70">GitHub 仓库地址（作者发布用，如 username/qiguang-canvas）</div>
                        <Input
                            value={updateSettings.githubRepo || ""}
                            onChange={(e) => updateUpdateSettings({ githubRepo: e.target.value })}
                            placeholder="例如：your-name/qiguang-huajing-desktop"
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
            </div>
        </div>
    );
}
