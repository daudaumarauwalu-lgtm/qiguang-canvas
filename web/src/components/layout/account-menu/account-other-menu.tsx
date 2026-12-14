import { useEffect, useState } from "react";
import { Button, Grid, Popover, theme } from "antd";
import { BriefcaseBusiness, ChevronRight, CircleEllipsis } from "lucide-react";
import { readQualifications, type Qualifications } from "@/services/api/platform-qualifications";

function QualificationPanel() {
    const { token } = theme.useToken();
    const [settings, setSettings] = useState<Qualifications | null>(null);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        readQualifications(controller.signal)
            .then(setSettings)
            .catch((cause) => {
                if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "资质信息读取失败");
            });
        return () => controller.abort();
    }, [retry]);
    return (
        <div data-qualification-panel className="w-[260px] max-w-full text-xs leading-6" style={{ color: token.colorTextSecondary }}>
            {error ? (
                <div role="alert">
                    {error}
                    <Button
                        size="small"
                        type="link"
                        onClick={() => {
                            setError("");
                            setSettings(null);
                            setRetry((value) => value + 1);
                        }}
                    >
                        重试
                    </Button>
                </div>
            ) : !settings ? (
                <div role="status">正在读取资质信息…</div>
            ) : <>
                <div className="flex flex-wrap items-center gap-x-1" data-qualification-primary>
                    {settings.businessLicense.imageUrl && <a className="hover:underline" style={{ color: "inherit" }} href={settings.businessLicense.imageUrl} target="_blank" rel="noopener noreferrer">营业执照</a>}
                    {settings.businessLicense.imageUrl && settings.icp.url && <span aria-hidden="true">|</span>}
                    {settings.icp.url && <a className="hover:underline" style={{ color: "inherit", overflowWrap: "anywhere" }} href={settings.icp.url} target="_blank" rel="noopener noreferrer">ICP备案：{settings.icp.text}</a>}
                </div>
                {settings.publicSecurity.url && <a className="flex items-center gap-1 hover:underline" style={{ color: "inherit", overflowWrap: "anywhere" }} href={settings.publicSecurity.url} target="_blank" rel="noopener noreferrer">
                    <img src="/public-security-badge.png" alt="公安备案" width={16} height={16} className="shrink-0" />
                    {settings.publicSecurity.text}
                </a>}
                {!settings.businessLicense.imageUrl && !settings.icp.url && !settings.publicSecurity.url && <span>资质信息暂未配置</span>}
            </>}
        </div>
    );
}

// Popups stay below the account popup in the DOM so its outside-click boundary includes all levels.
export function AccountOtherMenu({ active }: { active: boolean }) {
    const [open, setOpen] = useState(false);
    const [qualificationOpen, setQualificationOpen] = useState(false);
    const screens = Grid.useBreakpoint();
    useEffect(() => {
        if (!active) {
            setOpen(false);
            setQualificationOpen(false);
        }
    }, [active]);
    const parent = (trigger: HTMLElement) => trigger.closest<HTMLElement>("[data-account-menu-popup]")!;
    const qualificationButton = (
        <button type="button" className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-black/5 dark:hover:bg-white/10" aria-expanded={qualificationOpen} onClick={() => setQualificationOpen(!qualificationOpen)}>
            <BriefcaseBusiness size={16} />
            资质认证
            <ChevronRight size={14} className="ml-auto" />
        </button>
    );
    if (!screens.lg)
        return (
            <div onClick={(event) => event.stopPropagation()}>
                <button
                    type="button"
                    className="flex w-full items-center gap-2 text-left"
                    aria-expanded={open}
                    onClick={() => {
                        setOpen(!open);
                        setQualificationOpen(false);
                    }}
                >
                    <CircleEllipsis size={16} />
                    其他
                    <ChevronRight size={14} className="ml-auto" />
                </button>
                {open && (
                    <div data-account-other-panel className="mt-2 whitespace-normal">
                        {qualificationButton}
                        {qualificationOpen && <QualificationPanel />}
                    </div>
                )}
            </div>
        );
    return (
        <span
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.stopPropagation();
                    if (qualificationOpen) setQualificationOpen(false);
                    else setOpen(false);
                }
            }}
        >
            <Popover
                trigger="click"
                placement="leftBottom"
                align={{ offset: [-24, 0] }}
                arrow={false}
                open={active && open}
                destroyOnHidden
                getPopupContainer={parent}
                onOpenChange={(value) => {
                    setOpen(value);
                    if (!value) setQualificationOpen(false);
                }}
                content={
                    <div data-account-other-panel className="w-[220px]">
                        <Popover trigger="click" placement="leftBottom" align={{ offset: [-20, 0] }} arrow={false} open={qualificationOpen} onOpenChange={setQualificationOpen} destroyOnHidden getPopupContainer={parent} content={qualificationOpen ? <QualificationPanel /> : null}>
                            {qualificationButton}
                        </Popover>
                    </div>
                }
            >
                <button type="button" className="flex w-full items-center gap-2 text-left" aria-expanded={open}>
                    <CircleEllipsis size={16} />
                    其他
                    <ChevronRight size={14} className="ml-auto" />
                </button>
            </Popover>
        </span>
    );
}
