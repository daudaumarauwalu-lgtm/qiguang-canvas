import type { CSSProperties } from "react";
import { Tooltip } from "antd";

import { APP_VERSION } from "@/constant/env";
import { useVersionCheck } from "@/hooks/use-version-check";

type VersionReleaseModalProps = {
    className?: string;
    style?: CSSProperties;
};

export function VersionReleaseModal({ className, style }: VersionReleaseModalProps) {
    const { openReleaseModal, latestVersion, hasNewVersion } = useVersionCheck();
    const tooltip = hasNewVersion
        ? `发现新版本 ${latestVersion}，点击前往「检查更新」（不更新也可正常使用）`
        : `当前版本 ${APP_VERSION}，点击检查更新`;

    return (
        <Tooltip title={tooltip} mouseEnterDelay={0.2}>
            <button
                type="button"
                className={className || "shrink-0 cursor-pointer text-xs font-medium text-stone-500 transition hover:text-stone-950 dark:text-stone-400 dark:hover:text-white"}
                style={style}
                onClick={openReleaseModal}
                aria-label={tooltip}
            >
                <span className="relative inline-flex items-center gap-1 px-1">
                    <span>{APP_VERSION}</span>
                    {hasNewVersion && (
                        <>
                            <span className="size-2 rounded-full bg-green-500" />
                            <span className="rounded bg-green-500/15 px-1 py-0 text-[10px] font-medium leading-4 text-green-600 dark:text-green-400">
                                有新版
                            </span>
                        </>
                    )}
                </span>
            </button>
        </Tooltip>
    );
}
