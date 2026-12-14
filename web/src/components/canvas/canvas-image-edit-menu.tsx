import { DropdownMenu } from "radix-ui";
import { Brush, ChevronDown, Grid2X2, PenLine, Scissors } from "lucide-react";
import { useRef } from "react";
import { appPopupLayer } from "@/lib/app-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import styles from "./canvas-image-edit-menu.module.css";

export function CanvasImageEditMenu({ actions }: { actions: { id: string; onClick: () => void }[] }) {
    const trigger = useRef<HTMLButtonElement>(null);
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const entries = [["maskEdit", "局部编辑", Brush], ["annotate", "标注", PenLine], ["crop", "裁剪", Scissors], ["split", "切图", Grid2X2]] as const;
    return <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild><button ref={trigger} type="button" aria-label="图像编辑" className="flex h-11 shrink-0 items-center gap-2 rounded-lg px-3 hover:bg-black/5 dark:hover:bg-white/10"><PenLine size={16} />图像编辑<ChevronDown size={13} /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content className={styles.menu} side="top" align="center" sideOffset={8} collisionPadding={10} style={{ zIndex: appPopupLayer(trigger.current), background: theme.toolbar.panel, color: theme.node.text, borderColor: theme.toolbar.border }} aria-label="图像编辑功能" onPointerDown={event => event.stopPropagation()}>
            {entries.map(([id, label, Icon]) => <DropdownMenu.Item key={id} className={styles.item} onSelect={() => actions.find(action => action.id === id)?.onClick()}><Icon size={16} />{label}</DropdownMenu.Item>)}
        </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>;
}
