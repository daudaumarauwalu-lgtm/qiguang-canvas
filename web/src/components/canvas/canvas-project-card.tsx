import { Check, Download, Pencil, Trash2, X } from "lucide-react";
import { App, Button, Checkbox, Input, theme } from "antd";
import { useEffect, useState } from "react";

import type { CanvasLibraryProject } from "@/pages/canvas/hooks/use-canvas-project-library";

export function CanvasProjectCard({
    entry,
    onOpen,
    onDownload,
    onRename,
    onDelete,
    onFocus,
    onPreview,
    downloading,
    disabled,
    selecting = false,
    selected = false,
    onSelect,
}: {
    entry: CanvasLibraryProject;
    onOpen: () => void;
    onDownload: () => void;
    onRename: (name: string) => Promise<void>;
    onDelete: () => void;
    onFocus?: () => void;
    onPreview?: () => void;
    downloading?: boolean;
    disabled?: boolean;
    selecting?: boolean;
    selected?: boolean;
    onSelect?: () => void;
}) {
    const { token } = theme.useToken();
    const [editing, setEditing] = useState(false);
    const [title, setTitle] = useState(entry.title);
    const [saving, setSaving] = useState(false);
    const { message } = App.useApp();
    useEffect(() => {
        if (!editing) setTitle(entry.title);
    }, [editing, entry.title]);
    const activate = () => {
        if (editing) return;
        if (selecting) { if (!disabled) onSelect?.(); }
        else if (onPreview) onPreview();
        else if (!disabled) onOpen();
    };
    const save = async () => {
        const next = title.trim();
        if (!next || next === entry.title) {
            setEditing(false);
            setTitle(entry.title);
            return;
        }
        setSaving(true);
        try {
            await onRename(next);
            setEditing(false);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "项目名称保存失败，请稍后重试");
        } finally {
            setSaving(false);
        }
    };
    return (
        <article className="group relative flex min-h-44 min-w-0 cursor-pointer flex-col justify-between rounded-2xl p-4 transition-colors sm:p-5"
            style={{ background: selected ? token.controlItemBgActive : token.colorFillQuaternary, boxShadow: selected ? `inset 0 0 0 2px ${token.colorPrimary}` : undefined }}
            role={selecting ? "checkbox" : undefined} aria-checked={selecting ? selected : undefined} aria-label={selecting ? entry.title : undefined}
            tabIndex={selecting ? 0 : undefined} onFocusCapture={onFocus}
            onKeyDown={event => { if (selecting && event.target === event.currentTarget && (event.key === " " || event.key === "Enter")) { event.preventDefault(); if (!disabled) onSelect?.(); } }}
            onClick={activate}>
            {selecting && <span className="absolute right-2 top-2 flex size-11 items-center justify-center" onClick={event => event.stopPropagation()}>
                <Checkbox checked={selected} disabled={disabled} tabIndex={-1} aria-label={`勾选 ${entry.title}`} onChange={onSelect} />
            </span>}
            <div className={`flex items-start gap-3 ${selecting ? "pr-10" : ""}`}>
                {editing ? (
                    <Input
                        value={title}
                        autoFocus
                        disabled={saving}
                        className="min-w-0 flex-1"
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => setTitle(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") void save();
                            if (event.key === "Escape") {
                                setEditing(false);
                                setTitle(entry.title);
                            }
                        }}
                    />
                ) : (
                    <button
                        type="button"
                        disabled={disabled && (!onPreview || selecting)}
                        tabIndex={selecting ? -1 : undefined}
                        className="block w-full min-w-0 cursor-pointer text-left"
                        onClick={(event) => {
                            event.stopPropagation();
                            activate();
                        }}
                    >
                        <h2 className="truncate text-lg font-semibold sm:text-xl">{entry.title}</h2>
                        {entry.localTitle && <p className="mt-1 truncate text-xs" style={{ color: token.colorTextSecondary }}>本机名称：{entry.localTitle}</p>}
                        <p className="mt-2 text-xs leading-5 text-stone-600 sm:mt-3 sm:text-sm sm:leading-6 dark:text-stone-400">
                            {entry.nodeCount} 个节点 · {entry.edgeCount} 条连线
                        </p>
                    </button>
                )}
            </div>
            <div className="mt-5 flex items-end justify-between gap-2 sm:mt-8 sm:gap-3">
                <div className="min-w-0 space-y-1 text-xs text-stone-500">
                    <p className="truncate">{entry.cloud ? entry.local && (entry.local.cloud?.state !== "synced" || entry.localTitle) ? "云端项目 · 本机内容待核对" : "云端项目" : entry.local?.cloud?.cloudProjectId ? "云端状态待确认" : "等待同步"}</p>
                    <p className="truncate">{entry.lastOpenedAt ? "最近打开 " : "更新于 "}{new Date(entry.lastOpenedAt || entry.updatedAt).toLocaleString(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</p>
                </div>
                {onPreview && <Button size="small" onClick={event => { event.stopPropagation(); onPreview(); }}>查看云端版本</Button>}
                {!selecting && <div className="flex shrink-0 items-center gap-0.5 sm:gap-1" onClick={(event) => event.stopPropagation()}>
                    {editing ? (
                        <>
                            <Button type="text" size="small" shape="circle" loading={saving} icon={<Check className="size-4" />} onClick={() => void save()} aria-label="保存名称" />
                            <Button
                                type="text"
                                size="small"
                                shape="circle"
                                disabled={saving}
                                icon={<X className="size-4" />}
                                onClick={() => {
                                    setEditing(false);
                                    setTitle(entry.title);
                                }}
                                aria-label="取消编辑名称"
                            />
                        </>
                    ) : (
                        <>
                            <Button type="text" size="small" shape="circle" loading={downloading} disabled={disabled} icon={<Download className="size-4" />} onClick={onDownload} aria-label="下载整个画布" />
                            <Button
                                type="text"
                                size="small"
                                shape="circle"
                                disabled={disabled}
                                icon={<Pencil className="size-4" />}
                                onClick={() => {
                                    setTitle(entry.title);
                                    setEditing(true);
                                }}
                                aria-label="编辑名称"
                            />
                            <Button type="text" danger size="small" shape="circle" disabled={disabled} icon={<Trash2 className="size-4" />} onClick={onDelete} aria-label="删除项目" />
                        </>
                    )}
                </div>}
            </div>
        </article>
    );
}
