import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { DropdownMenu, Slider } from 'radix-ui';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import { appPopupLayer } from '@/lib/app-layers';
import { reasoningLabels, resolveReasoningEffort, type ReasoningEffort } from '@/lib/reasoning-effort';
import styles from './assistant.module.css';

export type CanvasAssistantModel = { id: string; name: string; disabled?: boolean; reasoningEfforts?: ReasoningEffort[]; assistantToolCalling?: 'native' | 'structured' | 'unsupported' };
const modelLabel = (model: CanvasAssistantModel) => model.name + (model.assistantToolCalling === 'unsupported' ? '（不支持工具）' : '');
const stop = (event: SyntheticEvent) => event.stopPropagation();
const isolated = { onPointerDown: stop, onMouseDown: stop, onDoubleClick: stop, onWheel: stop, onTouchStart: stop, onTouchMove: stop, onKeyDown: stop, onKeyUp: stop, onContextMenu: stop };
const menuClass = 'rounded-xl border border-border/70 bg-popover p-1 text-popover-foreground shadow-xl outline-none';
const itemClass = 'relative flex cursor-default items-center gap-2 rounded-lg py-2 pr-3 pl-3 text-sm outline-none select-none focus:bg-accent data-[state=open]:bg-accent data-[disabled]:opacity-45';

export function AssistantModelPicker({ models, model, effort, rememberedEfforts, disabled, scope, onChange, onOpen }: {
    models: CanvasAssistantModel[]; model: string; effort?: ReasoningEffort; disabled: boolean; scope: string;
    rememberedEfforts?: Record<string, ReasoningEffort | null>;
    onChange: (model: string, effort?: ReasoningEffort | null) => void; onOpen?: () => void | Promise<unknown>;
}) {
    const [open, setOpen] = useState(false);
    // One owner keeps sibling submenus exclusive, including after a slider remount moves focus.
    const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
    const [submenuOffset, setSubmenuOffset] = useState(4);
    const updateSubmenuOffset = () => setSubmenuOffset(window.innerWidth < 600 ? -Math.min(288, window.innerWidth - 24) : 4);
    useEffect(() => {
        if (!open) return;
        window.addEventListener('resize', updateSubmenuOffset);
        return () => window.removeEventListener('resize', updateSubmenuOffset);
    }, [open]);
    const trigger = useRef<HTMLButtonElement>(null);
    const current = models.find(item => item.id === model);
    const selectedEffort = resolveReasoningEffort(effort, current?.reasoningEfforts);
    useEffect(() => { setOpen(false); setActiveSubmenu(null); }, [scope, disabled]);
    return <DropdownMenu.Root modal={false} open={open} onOpenChange={next => { if (next) { updateSubmenuOffset(); void onOpen?.(); } else setActiveSubmenu(null); setOpen(next); }}>
        <DropdownMenu.Trigger asChild><button ref={trigger} type="button" className={styles.modelPicker} aria-label="选择模型" disabled={disabled}>
            <span>{current ? `${modelLabel(current)} · ${selectedEffort ? reasoningLabels[selectedEffort] : '默认'}` : '暂无可用模型'}</span><ChevronDown size={14}/>
        </button></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content data-assistant-model-menu data-canvas-shortcuts-ignore data-canvas-no-zoom {...isolated}
            className={`${menuClass} max-h-[min(var(--radix-dropdown-menu-content-available-height),18rem)] w-72 max-w-[calc(100vw-24px)] overflow-y-auto`}
            style={{ zIndex: appPopupLayer(trigger.current) }} side="top" align="end" sideOffset={8} collisionPadding={12}>
            {models.map(item => item.reasoningEfforts?.length ? <DropdownMenu.Sub key={item.id} open={activeSubmenu === item.id}
                onOpenChange={next => setActiveSubmenu(previous => next ? item.id : previous === item.id ? null : previous)}>
                <DropdownMenu.SubTrigger disabled={item.disabled} title={item.disabled ? "即将上架" : undefined} className={itemClass} textValue={item.name} onPointerEnter={() => { if (item.disabled) setActiveSubmenu(null); }} onClick={() => { if (!item.disabled) onChange(item.id); }}>
                    <span className="flex-1">{modelLabel(item)}</span>{item.id === model && <Check size={16}/>}<ChevronRight size={14}/>
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal><DropdownMenu.SubContent onFocusOutside={event => { if ((event.target as HTMLElement)?.matches("[data-assistant-model-menu]")) event.preventDefault(); }} data-assistant-effort-menu data-canvas-shortcuts-ignore data-canvas-no-zoom {...isolated}
                    className={`${menuClass} w-64 max-w-[calc(100vw-24px)] p-4`} style={{ zIndex: appPopupLayer(trigger.current) }} sideOffset={submenuOffset} collisionPadding={12}>
                    <EffortSlider key={`${item.id}:${model}:${effort || 'default'}`} values={item.reasoningEfforts} value={item.id === model ? effort : rememberedEfforts?.[item.id] ?? undefined} onCommit={value => onChange(item.id, value ?? null)}/>
                </DropdownMenu.SubContent></DropdownMenu.Portal>
            </DropdownMenu.Sub> : <DropdownMenu.Item key={item.id} disabled={item.disabled} title={item.disabled ? "即将上架" : undefined} className={itemClass} onPointerEnter={() => setActiveSubmenu(null)} onFocus={() => setActiveSubmenu(null)} onSelect={() => { if (!item.disabled) onChange(item.id, null); }}>
                <span className="flex-1">{modelLabel(item)}</span>{item.id === model && <Check size={16}/>}
            </DropdownMenu.Item>)}
        </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>;
}

function EffortSlider({ values, value, onCommit }: { values: ReasoningEffort[]; value?: ReasoningEffort; onCommit: (value?: ReasoningEffort) => void }) {
    // Hover and slider motion remain local; save once when the gesture commits.
    const [index, setIndex] = useState(value ? values.indexOf(value) + 1 : 0);
    const label = index ? reasoningLabels[values[index - 1]] : '默认';
    return <div><div className="mb-4 flex justify-between text-sm"><strong>思考强度</strong><span>{label}</span></div>
        <Slider.Root onKeyDown={stop} aria-label="思考强度" value={[index]} min={0} max={values.length} step={1} onValueChange={([next]) => setIndex(next)} onValueCommit={([next]) => onCommit(next ? values[next - 1] : undefined)} className="relative flex h-8 w-full touch-none items-center">
            <Slider.Track className="relative h-2 grow rounded-full bg-accent"><Slider.Range className="absolute h-full rounded-full bg-foreground/30"/></Slider.Track>
            <Slider.Thumb aria-label="思考强度" aria-valuetext={label} className="block size-4 rounded-full border border-border bg-foreground shadow outline-none focus-visible:ring-2 focus-visible:ring-ring"/>
        </Slider.Root>
        <div className="flex justify-between gap-1 text-xs">{[undefined, ...values].map((level, i) => <DropdownMenu.Item key={level || 'default'} asChild onSelect={event => event.preventDefault()}><button type="button" aria-label={`思考强度：${level ? reasoningLabels[level] : '默认'}`} aria-pressed={index === i} onClick={() => { setIndex(i); onCommit(level); }} className="min-h-7 rounded px-1 focus-visible:ring-2">{level ? reasoningLabels[level] : '默认'}</button></DropdownMenu.Item>)}</div>
    </div>;
}
