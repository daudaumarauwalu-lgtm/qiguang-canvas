import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, App, Button, Input, Modal, theme } from "antd";
import { FileUp, ListChecks, Plus, Search, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CanvasDeleteProjectsDialog } from "@/components/canvas/canvas-delete-projects-dialog";
import { CanvasProjectCard } from "@/components/canvas/canvas-project-card";
import { flushCanvasLocalSave, observeCanvasStorage, useCanvasLocalReadStatus, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { importCanvasProjects } from "@/lib/canvas/canvas-export";
import { hasAgentUrlBootstrap } from "@/lib/agent/agent-url-bootstrap";
import { searchCanvasLibrary, useCanvasProjectLibrary, type CanvasLibraryProject } from "@/pages/canvas/hooks/use-canvas-project-library";
import { useCanvasProjectDownload } from "@/pages/canvas/hooks/use-canvas-project-download";
import { createCanvasOpenStorageTiming, type CanvasOpenStart } from "@/services/canvas-open-timing";

export default function CanvasPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const inputRef = useRef<HTMLInputElement>(null);
    const autoOpenRef = useRef(false);
    const importingRef = useRef(false);
    const [importing, setImporting] = useState(false);
    const [lastImportError, setLastImportError] = useState("");
    const [deletion, setDeletion] = useState<{ entries: CanvasLibraryProject[] }>();
    const { token } = theme.useToken();
    const [searchText, setSearchText] = useState("");
    const deferredSearch = useDeferredValue(searchText);
    const [selection, setSelection] = useState<{ keys: Set<string>; order: string[] }>();
    const selecting = Boolean(selection);
    const [interactionOrder, setInteractionOrder] = useState<{ keys: string[]; focusedKey: string }>();
    const cardIdentity = useRef<{ keys: Map<string, string> }>({ keys: new Map() });
    const hydrated = useCanvasStore((state) => state.hydrated);
    const protectedCount = useCanvasLocalReadStatus((state) => state.protectedCount);
    const localRead = useCanvasLocalReadStatus((state) => state.status);
    const projects = useCanvasStore((state) => state.projects);
    const createProject = useCanvasStore((state) => state.createProject);
    const importProject = useCanvasStore((state) => state.importProject);
    const library = useCanvasProjectLibrary(hydrated ? projects : [], importProject);

    const previousKeys = cardIdentity.current.keys;
    const nextKeys = new Map<string, string>();
    const focusedKey = interactionOrder?.focusedKey;
    const cards = library.projects.map((entry) => {
        const aliases = [entry.local && `local:${entry.local.id}`].filter((key): key is string => Boolean(key));
        const candidates = aliases.map((alias) => previousKeys.get(alias));
        const key = (focusedKey && candidates.includes(focusedKey) ? focusedKey : candidates.find(Boolean)) || entry.key;
        aliases.forEach((alias) => nextKeys.set(alias, key));
        return { entry, key };
    });
    cardIdentity.current = { keys: nextKeys };

    const activeOrder = selecting
        ? selection!.order
        : interactionOrder && cards.some((card) => card.key === interactionOrder.focusedKey)
          ? interactionOrder.keys
          : [];
    const order = new Map(activeOrder.map((key, index) => [key, index]));
    const orderedCards = order.size ? [...cards].sort((a, b) => (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity)) : cards;
    const matching = new Set(searchCanvasLibrary(library.projects, selecting ? "" : deferredSearch).map((entry) => entry.key));
    const displayedProjects = orderedCards.filter((card) => matching.has(card.entry.key));
    const selectedCards = selecting ? cards.filter((card) => selection!.keys.has(card.key)) : [];
    const allSelected = cards.length > 0 && selectedCards.length === cards.length;

    const toggleSelection = (key: string) =>
        setSelection((current) => {
            if (!current) return current;
            const keys = new Set(current.keys);
            if (keys.has(key)) keys.delete(key);
            else keys.add(key);
            return { ...current, keys };
        });

    const projectDownload = useCanvasProjectDownload();

    const mode = searchParams.get("mode");
    const agentMode = mode === "new" || mode === "recent" || mode === "choose";
    const agentQuery = agentMode ? `?${searchParams.toString()}` : "";
    const enterProject = (id: string, canvasOpenStart?: CanvasOpenStart) => {
        const agentHash = hasAgentUrlBootstrap(window.location.hash) ? window.location.hash : "";
        navigate(`/canvas/${id}${agentQuery}${agentHash}`, { replace: Boolean(agentHash), state: { canvasOpenStart } });
    };
    const createAndEnter = () => enterProject(createProject(t("canvas.defaultTitle", { count: library.projects.length + 1 })));

    const openEntry = async (entry: CanvasLibraryProject) => {
        if (!hydrated) return;
        const start: CanvasOpenStart = { at: performance.now(), timeOrigin: performance.timeOrigin, source: "list" };
        const storage = createCanvasOpenStorageTiming();
        const stop = observeCanvasStorage(storage.observe);
        try {
            const id = entry.local?.id;
            if (id) enterProject(id, { ...start, storage: storage.snapshot() });
        } finally {
            stop();
        }
    };

    const importCanvas = async (fileInput?: File | File[] | FileList | null) => {
        const files = !fileInput
            ? []
            : fileInput instanceof File
              ? [fileInput]
              : Array.from(fileInput);
        if (!files.length || importingRef.current) return;
        importingRef.current = true;
        setImporting(true);
        setLastImportError("");
        let totalCount = 0;
        const errors: string[] = [];
        try {
            for (const file of files) {
                try {
                    const count = await importCanvasProjects(file, {
                        importProject,
                        confirmProject: flushCanvasLocalSave,
                        readProjects: () => (useCanvasLocalReadStatus.getState().status === "ready" ? useCanvasStore.getState().projects : null),
                    });
                    totalCount += count;
                } catch (error) {
                    const detail = error instanceof Error ? error.message : t("canvas.importFailed");
                    errors.push(`${file.name || "backup.zip"}：${detail}`);
                }
            }
            if (totalCount > 0) {
                message.success(t("canvas.imported", { count: totalCount }));
            }
            if (errors.length) {
                const combined = errors.join("；");
                setLastImportError(combined);
                message.error(combined);
            }
        } finally {
            importingRef.current = false;
            setImporting(false);
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    const renameProject = async (entry: CanvasLibraryProject, name: string) => {
        await library.renameProject(entry, name);
        message.success("名称已保存");
    };

    const downloadProject = async (entry: CanvasLibraryProject) => {
        try {
            await projectDownload.download(entry);
            message.success("整个画布备份包已生成并开始下载");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "画布备份失败，请稍后重试");
        }
    };

    useEffect(() => {
        if (!hydrated || autoOpenRef.current || (mode !== "new" && mode !== "recent")) return;
        autoOpenRef.current = true;
        if (mode === "recent" && library.projects[0]) void openEntry(library.projects[0]);
        else createAndEnter();
    }, [createProject, hydrated, mode, library.projects, t]);

    if (hydrated && mode === "new") return <main className="flex h-full items-center justify-center bg-background text-sm text-stone-500">{t("canvas.opening")}</main>;

    return (
        <main
            className="h-full overflow-auto bg-background text-stone-950 dark:text-stone-100"
            data-canvas-import-busy={importing ? "1" : "0"}
            data-canvas-local-read={hydrated ? localRead : "loading"}
            data-canvas-project-count={library.projects.length}
            data-canvas-last-import-error={lastImportError}
        >
            <div className={`mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:gap-8 sm:px-6 sm:py-10 ${selecting ? "pb-36 sm:pb-10" : ""}`}>
                <header className="flex flex-wrap items-end justify-between gap-4 border-b border-stone-200 pb-6 dark:border-stone-800">
                    <div>
                        <p className="text-xs text-stone-500">本地画布空间</p>
                        <h1 className="mt-2 text-2xl font-semibold sm:mt-3 sm:text-3xl">{t("canvas.title")}</h1>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            disabled={!hydrated || importing}
                            loading={importing}
                            icon={<FileUp className="size-4" />}
                            onClick={() => inputRef.current?.click()}
                        >
                            {t("canvas.import")}
                        </Button>
                        <Button
                            disabled={!hydrated}
                            type="primary"
                            icon={<Plus className="size-4" />}
                            onClick={createAndEnter}
                        >
                            {t("canvas.create")}
                        </Button>
                    </div>
                </header>

                {!hydrated && (
                    <Alert
                        type={localRead === "error" ? "warning" : "info"}
                        showIcon
                        message={
                            localRead === "error"
                                ? "本地画布读取出现异常，请点击右侧重试。"
                                : "正在读取本地画布工程，读取完成后即可打开编辑。"
                        }
                        action={
                            localRead === "error" ? (
                                <Button
                                    size="small"
                                    onClick={() => {
                                        if (useCanvasLocalReadStatus.getState().status === "error") void useCanvasStore.persist.rehydrate();
                                    }}
                                >
                                    重新读取
                                </Button>
                            ) : null
                        }
                    />
                )}
                {hydrated && Boolean(protectedCount) && (
                    <Alert type="warning" showIcon message={`有 ${protectedCount} 条本地记录暂时无法读取，原稿已保留。其他画布可以继续使用。`} />
                )}

                <section aria-label="项目搜索与筛选" className="flex flex-col gap-3">
                    <div className="flex items-center gap-2 sm:gap-3">
                        <Input
                            size="large"
                            allowClear
                            prefix={<Search className="mr-1 size-4 opacity-50" />}
                            aria-label="搜索项目"
                            placeholder={selecting ? "筛选模式显示全部项目" : "搜索项目名称"}
                            value={selecting ? "" : searchText}
                            disabled={selecting}
                            onChange={(event) => setSearchText(event.target.value)}
                        />
                        <Button
                            size="large"
                            type={selecting ? "primary" : "default"}
                            icon={<ListChecks className="size-4" />}
                            disabled={!hydrated || !cards.length}
                            onClick={() => {
                                setInteractionOrder(undefined);
                                setSelection(selecting ? undefined : { keys: new Set(), order: cards.map((card) => card.key) });
                            }}
                        >
                            {selecting ? "完成" : "管理"}
                        </Button>
                    </div>
                    <p className="text-xs" style={{ color: token.colorTextSecondary }}>
                        {selecting
                            ? `共 ${cards.length} 个本地项目 · 点击卡片勾选需要删除的项目`
                            : `${searchText.trim() ? `找到 ${displayedProjects.length} 个 / ` : ""}共 ${cards.length} 个本地项目 · 按最近打开排序`}
                    </p>
                </section>

                {selecting && (
                    <section
                        aria-label="批量操作"
                        className="fixed inset-x-0 bottom-0 z-40 flex flex-wrap items-center justify-between gap-3 border-t px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:sticky sm:top-0 sm:inset-x-auto sm:z-10 sm:rounded-xl sm:border sm:px-4 sm:py-3"
                        style={{ background: token.colorBgElevated, borderColor: token.colorBorderSecondary }}
                    >
                        <span className="text-sm font-medium" aria-live="polite">
                            已选 {selectedCards.length} 个
                        </span>
                        <div className="flex items-center gap-2">
                            <Button
                                aria-label={allSelected ? "取消全选" : "全选"}
                                onClick={() =>
                                    setSelection((current) =>
                                        current && { ...current, keys: allSelected ? new Set() : new Set(cards.map((card) => card.key)) },
                                    )
                                }
                            >
                                {allSelected ? "取消全选" : "全选"}
                            </Button>
                            <Button
                                danger
                                type="primary"
                                disabled={!selectedCards.length}
                                icon={<Trash2 className="size-4" />}
                                onClick={() => setDeletion({ entries: selectedCards.map((card) => card.entry) })}
                            >
                                删除 ({selectedCards.length})
                            </Button>
                        </div>
                    </section>
                )}

                {library.projects.length ? (
                    <div
                        className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 xl:grid-cols-3"
                        onBlurCapture={(event) => {
                            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInteractionOrder(undefined);
                        }}
                    >
                        {displayedProjects.map(({ entry, key }) => (
                            <CanvasProjectCard
                                key={key}
                                entry={entry}
                                selecting={selecting}
                                selected={selecting && selection!.keys.has(key)}
                                onSelect={() => toggleSelection(key)}
                                onFocus={() =>
                                    setInteractionOrder((current) => ({
                                        keys: current && cards.some((card) => card.key === current.focusedKey) ? current.keys : cards.map((card) => card.key),
                                        focusedKey: key,
                                    }))
                                }
                                onOpen={() => void openEntry(entry)}
                                onDownload={() => void downloadProject(entry)}
                                downloading={projectDownload.state?.projectId === entry.key}
                                onRename={(name) => renameProject(entry, name)}
                                onDelete={() => setDeletion({ entries: [entry] })}
                                disabled={!hydrated || Boolean(projectDownload.state) || !entry.local}
                            />
                        ))}
                    </div>
                ) : hydrated ? (
                    <section className="flex min-h-[360px] flex-col items-center justify-center border-y border-stone-200 text-center dark:border-stone-800">
                        <h2 className="text-xl font-medium">{t("canvas.empty")}</h2>
                        <p className="mt-3 text-sm text-stone-500">{t("canvas.emptyDescription")}</p>
                        <Button type="primary" className="mt-6" icon={<Plus className="size-4" />} onClick={createAndEnter}>
                            {t("canvas.create")}
                        </Button>
                    </section>
                ) : null}

                {library.projects.length > 0 && !displayedProjects.length && (
                    <section className="py-16 text-center">
                        <p>没有找到匹配的项目</p>
                        <Button type="link" onClick={() => setSearchText("")}>
                            清空搜索
                        </Button>
                    </section>
                )}
            </div>

            <input ref={inputRef} type="file" multiple accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files)} />
            <Modal
                open={Boolean(projectDownload.state)}
                title={`导出画布备份包${projectDownload.state ? `：${projectDownload.state.title}` : ""}`}
                closable={false}
                maskClosable={false}
                centered
                footer={<Button onClick={projectDownload.cancel}>取消导出</Button>}
            >
                <p role="status" className="py-3 text-sm text-stone-600 dark:text-stone-300">
                    {projectDownload.state?.progress
                        ? projectDownload.state.progress.phase === "packing"
                            ? "素材已准备完成，正在打包压缩…"
                            : `正在读取素材 ${projectDownload.state.progress.completed}/${projectDownload.state.progress.total}，已读取 ${(projectDownload.state.progress.bytes / 1024 / 1024).toFixed(1)} MB`
                        : "正在读取画布内容…"}
                </p>
            </Modal>
            {deletion && (
                <CanvasDeleteProjectsDialog
                    entries={deletion.entries}
                    onCancel={() => setDeletion(undefined)}
                    onConfirm={library.deleteProjects}
                    onComplete={(results) => {
                        const removed = new Set(results.filter((item) => item.deleted).map((item) => item.key));
                        setSelection((current) =>
                            current && {
                                ...current,
                                keys: new Set([...current.keys].filter((key) => !cards.some((card) => card.key === key && removed.has(card.entry.key)))),
                            },
                        );
                    }}
                />
            )}
        </main>
    );
}
