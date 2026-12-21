import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { DropdownMenu } from "radix-ui";

import { appPopupLayer } from "@/lib/app-layers";
import { cn } from "@/lib/utils";
import { findChannelModel, modelOptionLabel, modelOptionName, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import { ModelBrandIcon } from "@/components/model-brand-icon";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";

const EMPTY_LOCAL_MODEL_TEXT = "请在画面右上角配置模型中添加模型";

type ModelPickerProps = {
    preserveValue?: boolean;
    showIcon?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    config: AiConfig;
    value?: string;
    onChange: (model: string) => void;
    onUserChange?: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    disabled?: boolean;
    compact?: boolean;
};

export function ModelPicker({ config, value, onChange, onUserChange, capability, className, fullWidth = false, disabled = false, compact = false, preserveValue = false, showIcon = true, open: controlledOpen, onOpenChange }: ModelPickerProps) {
    const pickerId = useId();
    const [internalOpen, setInternalOpen] = useState(false);
    const open = controlledOpen ?? internalOpen;
    const setOpen = (next: boolean) => { setInternalOpen(next); onOpenChange?.(next); };
    const triggerRef = useRef<HTMLButtonElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const options = useMemo(
        () => Array.from(new Set([...(capability ? [] : [value]), ...selectableModelsByCapability(config, capability)].filter((model): model is string => Boolean(model)))),
        [capability, config, value],
    );
    const current = options.length === 0 ? "" : options.includes(value || "") ? value! : options[0] || "";
    const selectFromUser = (model: string) => {
        if (onUserChange) onUserChange(model);
        else onChange(model);
    };

    useEffect(() => {
        if (preserveValue || disabled) return;
        if (!current) {
            if (value) onChange("");
            return;
        }
        if (value !== current) onChange(current);
    }, [current, disabled, onChange, value, preserveValue]);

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

    const currentLabel = current ? modelOptionLabel(config, current) : EMPTY_LOCAL_MODEL_TEXT;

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
                    title={currentLabel}
                    disabled={disabled}
                >
                    {showIcon && <ModelIcon config={config} model={current} />}
                    <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left" style={{ fontSize: "14px" }}>{currentLabel}</span>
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
                    {options.length ? (
                        <DropdownMenu.RadioGroup
                            value={current}
                            onValueChange={selectFromUser}
                            className="flex flex-col [[data-side=top]_&]:flex-col-reverse"
                        >
                            {options.map((model) => (
                                <div key={model}>
                                    <DropdownMenu.RadioItem
                                        value={model}
                                        textValue={modelOptionLabel(config, model)}
                                        className="relative flex w-full cursor-default items-center gap-2 rounded-md py-1 pr-8 pl-2 text-sm outline-none select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:text-muted-foreground data-[disabled]:opacity-45"
                                    >
                                        <ModelLabel config={config} model={model} />
                                        <DropdownMenu.ItemIndicator className="absolute right-2 flex size-4 items-center justify-center">
                                            <Check className="size-4" />
                                        </DropdownMenu.ItemIndicator>
                                    </DropdownMenu.RadioItem>
                                </div>
                            ))}
                        </DropdownMenu.RadioGroup>
                    ) : (
                        <DropdownMenu.Item
                            className="cursor-pointer rounded-md px-2 py-1.5 text-sm text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground"
                            onSelect={() => {
                                setOpen(false);
                                useSettingsDialogStore.getState().open({ category: "models" });
                            }}
                        >
                            {EMPTY_LOCAL_MODEL_TEXT}
                        </DropdownMenu.Item>
                    )}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}

function ModelLabel({ config, model }: { config: AiConfig; model: string }) {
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

function ModelIcon({ config, model }: { config: AiConfig; model: string }) {
    const entry = model ? findChannelModel(config, model) : null;
    const modelName = entry?.model.name || modelOptionName(model);
    return (
        <ModelBrandIcon
            modelName={modelName}
            ownerBy={entry?.model.ownerBy}
            vendorIcon={entry?.model.vendorIcon}
        />
    );
}
