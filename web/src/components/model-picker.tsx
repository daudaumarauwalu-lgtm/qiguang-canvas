import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DropdownMenu } from "radix-ui";
import { Tooltip } from "antd";

import i18n from "@/i18n";
import { appPopupLayer } from "@/lib/app-layers";
import { cn } from "@/lib/utils";
import { findChannelModel, modelOptionLabel, modelOptionName, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import { ModelBrandIcon } from "@/components/model-brand-icon";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { remoteModelPickerState } from "@/services/platform-model-directory";
import type { PlatformModel } from "@/services/api/platform";

const EMPTY_LOCAL_MODEL_TEXT = "请在画面右上角配置模型中添加模型";

type ModelPickerProps = {
    preserveValue?: boolean;
    showIcon?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    config: AiConfig;
    value?: string;
    /** Includes directory-driven resolution; callers that persist user intent should use onUserChange. */
    onChange: (model: string) => void;
    onUserChange?: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    disabled?: boolean;
    compact?: boolean;
    optionDisabledReason?: (model: PlatformModel) => string | undefined;
};

export function ModelPicker({ config, value, onChange, onUserChange, capability, className, fullWidth = false, placeholder, disabled = false, compact = false, optionDisabledReason, preserveValue = false, showIcon = true, open: controlledOpen, onOpenChange }: ModelPickerProps) {
    const { t } = useTranslation();
    const pickerId = useId();
    const [internalOpen, setInternalOpen] = useState(false);
    const open = controlledOpen ?? internalOpen;
    const setOpen = (value: boolean) => { setInternalOpen(value); onOpenChange?.(value); };
    const triggerRef = useRef<HTMLButtonElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    useEffect(() => { if (open && config.channelMode === "remote") void directory.refreshIfStale(); }, [open, config.channelMode, directory.refreshIfStale]);
    const platformModels = directory.models;
    const remoteState = useMemo(() => remoteModelPickerState(directory, value, capability), [capability, directory, value]);
    const options = useMemo(
        () => Array.from(new Set([...(config.channelMode === "remote" ? remoteState.options : [...(capability ? [] : [value]), ...selectableModelsByCapability(config, capability)])].filter((model): model is string => Boolean(model)))),
        [capability, config, remoteState.options, value],
    );
    const current =
        config.channelMode === "remote"
            ? preserveValue && value
                ? value
                : remoteState.selectedModel
            : options.length === 0
              ? ""
              : options.includes(value || "")
                ? value!
                : options[0] || "";
    const pickerPlaceholder = config.channelMode === "remote" ? placeholder || t("settingsPanels.model.select") : EMPTY_LOCAL_MODEL_TEXT;
    const selectFromUser = (model: string) => {
        const platformModel = platformModels.find((item) => item.id === model);
        if (platformModel && (platformModel.locked || optionDisabledReason?.(platformModel))) return;
        if (onUserChange) onUserChange(model);
        else onChange(model);
    };

    useEffect(() => {
        if (preserveValue || disabled || (config.channelMode === "remote" && directory.status !== "ready")) return;
        if (!current) {
            if (config.channelMode !== "remote" && value) onChange("");
            return;
        }
        if (value !== current) onChange(current);
    }, [config.channelMode, current, directory.status, disabled, onChange, value, preserveValue]);

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    useEffect(() => {
        if (disabled) setOpen(false);
    }, [disabled]);

    useEffect(() => {
        if (!open) return;
        const raf = requestAnimationFrame(() => {
            const el = contentRef.current;
            if (!el) return;
            if (el.getAttribute("data-side") === "top") {
                el.scrollTop = el.scrollHeight;
            }
        });
        return () => cancelAnimationFrame(raf);
    }, [open, options.length]);

    return (
        <DropdownMenu.Root
            modal={false}
            open={open}
            onOpenChange={(nextOpen) => {
                if (disabled) {
                    setOpen(false);
                    return;
                }
                if (nextOpen) window.dispatchEvent(new CustomEvent("model-picker-open", { detail: pickerId }));
                setOpen(nextOpen);
            }}
        >
            <DropdownMenu.Trigger asChild>
                <button
                    ref={triggerRef}
                    type="button"
                    className={cn(
                        "canvas-composer-model-picker flex h-8 w-fit max-w-full items-center gap-2 rounded-full border border-input bg-transparent px-3 text-sm font-normal shadow-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50",
                        compact && "h-11 text-base",
                        fullWidth ? "w-full min-w-0 justify-start" : "min-w-[9rem] justify-start",
                        "data-[state=open]:border-ring data-[state=open]:ring-2 data-[state=open]:ring-ring/20",
                        className,
                    )}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={current ? remoteLabel(platformModels, config, current) : config.channelMode === "remote" ? remoteState.label : pickerPlaceholder}
                    disabled={disabled}
                >
                    {showIcon && <ModelIcon config={config} model={current} />}
                    <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left" style={{ fontSize: "14px" }}>{current ? remoteLabel(platformModels, config, current) : config.channelMode === "remote" ? remoteState.label : pickerPlaceholder}</span>
                    <ChevronDown className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
                </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    ref={contentRef}
                    data-canvas-model-picker-menu
                    data-canvas-no-zoom
                    className="max-h-[min(var(--radix-dropdown-menu-content-available-height),18rem)] w-80 max-w-[calc(100vw-24px)] overflow-x-hidden overflow-y-auto rounded-xl border border-border/70 bg-popover p-1 text-popover-foreground shadow-xl outline-none"
                    style={{ zIndex: appPopupLayer(triggerRef.current) }}
                    align="start"
                    side="bottom"
                    sideOffset={6}
                    collisionPadding={12}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                >
                    {config.channelMode === "remote" && directory.status === "error" ? (
                        <>
                            <DropdownMenu.Label className="px-2 py-2 text-sm text-muted-foreground">
                                {directory.error}
                            </DropdownMenu.Label>
                            <DropdownMenu.Item
                                className="cursor-default rounded-md px-2 py-1 text-sm outline-none focus:bg-accent"
                                onSelect={(event) => {
                                    event.preventDefault();
                                    void directory.retry();
                                }}
                            >
                                重试
                            </DropdownMenu.Item>
                        </>
                    ) : null}
                    {options.length ? (
                        <DropdownMenu.RadioGroup
                            value={current}
                            onValueChange={selectFromUser}
                            className="flex flex-col [[data-side=top]_&]:flex-col-reverse"
                        >
                            {options.map((model) => {
                                const platformModel = platformModels.find((item) => item.id === model);
                                const disabledReason = platformModel?.locked ? "即将上架" : platformModel ? optionDisabledReason?.(platformModel) : undefined;
                                const item = (
                                    <DropdownMenu.RadioItem
                                        value={model}
                                        textValue={remoteLabel(platformModels, config, model)}
                                        disabled={Boolean(disabledReason)}
                                        aria-label={disabledReason ? `${remoteLabel(platformModels, config, model)}：${disabledReason}` : undefined}
                                        className="relative flex w-full cursor-default items-center gap-2 rounded-md py-1 pr-8 pl-2 text-sm outline-none select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:text-muted-foreground data-[disabled]:opacity-45"
                                    >
                                        <ModelLabel config={config} model={model} platformModels={platformModels} />
                                        <DropdownMenu.ItemIndicator className="absolute right-2 flex size-4 items-center justify-center">
                                            <Check className="size-4" />
                                        </DropdownMenu.ItemIndicator>
                                    </DropdownMenu.RadioItem>
                                );
                                return disabledReason ? (
                                    <Tooltip key={model} title={disabledReason} placement="right">
                                        <div>{item}</div>
                                    </Tooltip>
                                ) : <div key={model}>{item}</div>;
                            })}
                        </DropdownMenu.RadioGroup>
                    ) : (
                        <DropdownMenu.Item
                            className={cn(
                                "rounded-md px-2 py-1.5 text-sm text-muted-foreground outline-none",
                                config.channelMode !== "remote" ? "cursor-pointer hover:bg-accent hover:text-accent-foreground" : "cursor-default data-[disabled]:opacity-60",
                            )}
                            disabled={config.channelMode === "remote"}
                            onSelect={() => {
                                if (config.channelMode !== "remote") {
                                    setOpen(false);
                                    useSettingsDialogStore.getState().open({ category: "models" });
                                }
                            }}
                        >
                            {config.channelMode === "remote" ? (directory.status === "loading" ? "模型列表加载中" : "暂无可用远程模型") : EMPTY_LOCAL_MODEL_TEXT}
                        </DropdownMenu.Item>
                    )}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}

function ModelLabel({ config, model, platformModels }: { config: AiConfig; model: string; platformModels: PlatformModel[] }) {
    if (config.channelMode === "remote") {
        return (
            <span className="flex min-w-0 items-center gap-2">
                <ModelIcon config={config} model={model} />
                <span className="truncate">{remoteLabel(platformModels, config, model)}</span>
            </span>
        );
    }
    const entry = findChannelModel(config, model);
    const display = entry?.model.displayName || entry?.model.name || modelOptionLabel(config, model);
    const groupText = entry?.model.group;
    return (
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
                <ModelIcon config={config} model={model} />
                <span className="truncate">{display}</span>
            </span>
            {groupText ? (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {groupText}
                </span>
            ) : entry?.channel && !entry.channel.builtIn ? (
                <span className="shrink-0 truncate max-w-[96px] text-[11px] text-muted-foreground">
                    {entry.channel.name}
                </span>
            ) : null}
        </span>
    );
}

function remoteLabel(platformModels: PlatformModel[], config: AiConfig, model: string) {
    if (config.channelMode !== "remote") return modelOptionLabel(config, model);
    const match = platformModels.find((item) => item.id === model);
    return match?.displayName || match?.model || model;
}

function ModelIcon({ config, model }: { config: AiConfig; model: string }) {
    const entry = config.channelMode !== "remote" && model ? findChannelModel(config, model) : null;
    const modelName = entry?.model.name || modelOptionName(model);
    return (
        <ModelBrandIcon
            modelName={modelName}
            ownerBy={entry?.model.ownerBy}
            vendorIcon={entry?.model.vendorIcon}
        />
    );
}
