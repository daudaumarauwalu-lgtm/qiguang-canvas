import { useState } from "react";
import { Alert, App, Button, Space } from "antd";
import { FolderCog, FolderOpen } from "lucide-react";

export function LocalStorageAboutPanel() {
    const { message } = App.useApp();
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
                                description="完全关闭并重新打开「栖光画境」后即会使用新目录，并自动把现有的画布、素材与模型配置复制到新位置（原文件夹也会保留作备份）。"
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
        </div>
    );
}
