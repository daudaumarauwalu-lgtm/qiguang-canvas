import { Tooltip } from "antd";
import { CircleHelp } from "lucide-react";

export function HelpTooltip({ title, label }: { title?: string; label: string }) {
    if (!title) return null;
    return (
        <Tooltip title={<span style={{ whiteSpace: "pre-wrap" }}>{title}</span>} trigger={["hover", "focus", "click"]}>
            <span
                role="img"
                tabIndex={0}
                aria-label={label}
                className="inline-flex"
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                    if (event.key === " " || event.key === "Enter") {
                        event.preventDefault();
                        event.stopPropagation();
                        event.currentTarget.click();
                    }
                }}
            >
                <CircleHelp className="size-3.5" />
            </span>
        </Tooltip>
    );
}

export function SettingsHelp({ text }: { text: string }) {
    return (
        <Tooltip title={text} trigger={["hover", "focus", "click"]}>
            <span
                role="button"
                tabIndex={0}
                aria-label={text}
                className="ml-2 inline-flex cursor-help align-middle opacity-60 hover:opacity-100"
                onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                }}
                onKeyDown={(event) => {
                    if (event.key === " " || event.key === "Enter") {
                        event.preventDefault();
                        event.currentTarget.click();
                    }
                }}
            >
                <CircleHelp size={15} aria-hidden />
            </span>
        </Tooltip>
    );
}
