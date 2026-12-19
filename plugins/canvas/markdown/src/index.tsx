// Markdown 节点:编辑与渲染 Markdown。marked 从 CDN 按需加载,不打进插件体积。
// 移动/交互:走宿主统一的「交互 ⇄ 移动」开关(interactionToggle)——默认「移动」态整块可拖,
//   切「交互」态可滚动/选择;编辑态强制可交互。
// 防闪烁:解析结果按源码模块级缓存,且只在 HTML 真正变化时写入 DOM——
//   画布任何重渲染都不会重新解析或重载 Markdown 里的图片。
// styles.css 由 esbuild 以 text 方式打进 bundle,通过 plugin.css 自动注入。
import { definePlugin, useEffect, useRef, useState } from "@infinite-canvas/plugin-sdk";
import type { CanvasNodeContentProps } from "@infinite-canvas/plugin-sdk";

import css from "./styles.css";

type Marked = { parse: (src: string) => string };

let marked: Marked | undefined; // 加载完成后的 marked 实例,模块级缓存,后续同步渲染
let markedPromise: Promise<Marked | undefined> | undefined;
function loadMarked(): Promise<Marked | undefined> {
    if (marked) return Promise.resolve(marked);
    if (!markedPromise) {
        markedPromise = import("https://esm.sh/marked@14")
            .then((mod: { marked: Marked }) => (marked = mod.marked))
            .catch(() => {
                markedPromise = undefined;
                return undefined;
            });
    }
    return markedPromise;
}

const PLACEHOLDER = "*选中节点,点上方工具条的 ✎ 编辑 Markdown*";
const MAX_HTML_CACHE = 200;

const ALLOWED_TAGS = new Set([
    "a", "b", "blockquote", "br", "code", "del", "div", "em",
    "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "input",
    "li", "ol", "p", "pre", "s", "span", "strong", "sub", "sup",
    "table", "tbody", "td", "th", "thead", "tr", "u", "ul",
]);
const DROP_WITH_CONTENT_TAGS = new Set(["script", "style", "iframe", "object", "embed", "svg", "math", "template", "noscript", "form"]);

function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function isSafeUrl(raw: string, allowDataImage: boolean): boolean {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("#") || trimmed.startsWith("/")) return true;
    if (allowDataImage && /^data:image\/(png|jpe?g|webp|gif|bmp|avif);base64,/i.test(trimmed)) return true;
    try {
        const parsed = new URL(trimmed, "https://local.invalid");
        return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:" || parsed.protocol === "qiguang:" || parsed.protocol === "blob:";
    } catch {
        return false;
    }
}

function sanitizeHtml(rawHtml: string): string {
    if (typeof DOMParser === "undefined") return escapeHtml(rawHtml);
    const doc = new DOMParser().parseFromString(rawHtml, "text/html");
    const walk = (node: Node) => {
        for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === Node.COMMENT_NODE) {
                child.parentNode?.removeChild(child);
                continue;
            }
            if (child.nodeType !== Node.ELEMENT_NODE) continue;
            const el = child as Element;
            const tag = el.tagName.toLowerCase();
            if (DROP_WITH_CONTENT_TAGS.has(tag)) {
                el.remove();
                continue;
            }
            if (!ALLOWED_TAGS.has(tag)) {
                walk(el);
                while (el.firstChild) el.parentNode?.insertBefore(el.firstChild, el);
                el.remove();
                continue;
            }
            for (const attr of Array.from(el.attributes)) {
                const name = attr.name.toLowerCase();
                if (name.startsWith("on") || name === "style" || name === "srcdoc" || name === "formaction") {
                    el.removeAttribute(attr.name);
                    continue;
                }
                if (tag === "a" && (name === "href" || name === "title")) {
                    if (name === "href" && !isSafeUrl(attr.value, false)) el.removeAttribute(attr.name);
                    continue;
                }
                if (tag === "img" && (name === "src" || name === "alt" || name === "title" || name === "width" || name === "height")) {
                    if (name === "src" && !isSafeUrl(attr.value, true)) el.removeAttribute(attr.name);
                    continue;
                }
                if (tag === "input") {
                    if (name === "type" && attr.value.toLowerCase() === "checkbox") continue;
                    if (name === "checked" || name === "disabled") continue;
                    el.removeAttribute(attr.name);
                    continue;
                }
                if ((tag === "th" || tag === "td") && (name === "align" || name === "colspan" || name === "rowspan")) continue;
                if (name === "class" && tag === "code") continue;
                el.removeAttribute(attr.name);
            }
            if (tag === "a") {
                el.setAttribute("target", "_blank");
                el.setAttribute("rel", "noopener noreferrer");
            }
            if (tag === "input") {
                el.setAttribute("disabled", "");
            }
            walk(el);
        }
    };
    walk(doc.body);
    return doc.body.innerHTML;
}

function renderInlineOffline(raw: string): string {
    let out = escapeHtml(raw);
    out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
    out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, url: string) =>
        isSafeUrl(url, true) ? `<img src="${escapeHtml(url)}" alt="${alt}" />` : alt,
    );
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) =>
        isSafeUrl(url, false) ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label,
    );
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return out;
}

// 离线兜底 Markdown 渲染器:断网或 CDN 不可达时仍可正常展示结构化 Markdown,且默认全转义防 XSS。
function renderOfflineMarkdown(source: string): string {
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    const blocks: string[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i += 1;
            continue;
        }
        const fence = /^```(\S*)/.exec(line.trim());
        if (fence) {
            const codeLines: string[] = [];
            i += 1;
            while (i < lines.length && !lines[i].trim().startsWith("```")) {
                codeLines.push(lines[i]);
                i += 1;
            }
            if (i < lines.length) i += 1;
            blocks.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
            continue;
        }
        const heading = /^(#{1,6})\s+(.+)$/.exec(line);
        if (heading) {
            const level = heading[1].length;
            blocks.push(`<h${level}>${renderInlineOffline(heading[2].trim())}</h${level}>`);
            i += 1;
            continue;
        }
        if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
            blocks.push("<hr />");
            i += 1;
            continue;
        }
        if (/^\s*>\s?/.test(line)) {
            const quoteLines: string[] = [];
            while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
                i += 1;
            }
            blocks.push(`<blockquote><p>${quoteLines.map(renderInlineOffline).join("<br />")}</p></blockquote>`);
            continue;
        }
        if (/^\s*[-*+]\s+/.test(line)) {
            const items: string[] = [];
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
                const body = lines[i].replace(/^\s*[-*+]\s+/, "");
                const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
                if (task) {
                    const checked = task[1].toLowerCase() === "x" ? " checked" : "";
                    items.push(`<li><input type="checkbox" disabled${checked} /> ${renderInlineOffline(task[2])}</li>`);
                } else {
                    items.push(`<li>${renderInlineOffline(body)}</li>`);
                }
                i += 1;
            }
            blocks.push(`<ul>${items.join("")}</ul>`);
            continue;
        }
        if (/^\s*\d+\.\s+/.test(line)) {
            const items: string[] = [];
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                items.push(`<li>${renderInlineOffline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
                i += 1;
            }
            blocks.push(`<ol>${items.join("")}</ol>`);
            continue;
        }
        const paraLines: string[] = [];
        while (
            i < lines.length
            && lines[i].trim()
            && !/^(#{1,6}\s+|```|\s*>\s?|\s*[-*+]\s+|\s*\d+\.\s+|\s*([-*_])\1{2,}\s*$)/.test(lines[i])
        ) {
            paraLines.push(lines[i]);
            i += 1;
        }
        blocks.push(`<p>${paraLines.map(renderInlineOffline).join("<br />")}</p>`);
    }
    return blocks.join("");
}

// 解析结果按源码缓存(有上限防内存泄漏):同一段 Markdown 只解析一次,重复渲染/重挂载都命中缓存。
const htmlCache = new Map<string, string>();
function renderMarkdown(source: string): string {
    const key = source || PLACEHOLDER;
    const cacheKey = `${marked ? "m:" : "o:"}${key}`;
    let out = htmlCache.get(cacheKey);
    if (out === undefined) {
        out = marked ? sanitizeHtml(marked.parse(key)) : renderOfflineMarkdown(key);
        if (htmlCache.size >= MAX_HTML_CACHE) {
            const oldestKey = htmlCache.keys().next().value;
            if (oldestKey !== undefined) htmlCache.delete(oldestKey);
        }
        htmlCache.set(cacheKey, out);
    }
    return out;
}

// 预览态:用 ref 手动写消毒后的 innerHTML,且仅在 html 真正变化时写入。
function MarkdownPreview({ ctx }: CanvasNodeContentProps) {
    const [, force] = useState(0);
    const ref = useRef<HTMLDivElement>(null);
    const lastHtml = useRef<string | null>(null);

    // marked 未就绪时按需加载;离线或 CDN 不可达时自动使用内置离线解析器,绝不空白卡死
    useEffect(() => {
        if (marked) return;
        let alive = true;
        void loadMarked().then((loaded) => {
            if (alive && loaded) force((n) => n + 1);
        });
        return () => {
            alive = false;
        };
    }, []);

    const source = (ctx.node.metadata?.content as string | undefined) || "";
    const html = renderMarkdown(source);

    useEffect(() => {
        const el = ref.current;
        if (!el || lastHtml.current === html) return; // 内容没变:不动 DOM,已加载的图片保持原样
        el.innerHTML = html;
        lastHtml.current = html;
    }, [html]);

    return <div ref={ref} className="cnv-md" data-canvas-no-zoom onWheel={(e) => e.stopPropagation()} style={{ height: "100%", width: "100%", color: ctx.theme.node.text }} />;
}

function MarkdownEditor({ ctx }: CanvasNodeContentProps) {
    const value = (ctx.node.metadata?.content as string | undefined) || "";
    return (
        <textarea
            autoFocus
            value={value}
            placeholder="# 输入 Markdown"
            onChange={(e) => ctx.updateMetadata({ content: e.target.value })}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            style={{ height: "100%", width: "100%", resize: "none", background: ctx.theme.node.fill, borderRadius: 16, boxSizing: "border-box", padding: 16, fontFamily: "monospace", fontSize: 14, outline: "none", border: "none", color: ctx.theme.node.text }}
        />
    );
}

function MarkdownContent({ ctx }: CanvasNodeContentProps) {
    return ctx.node.metadata?.editing ? <MarkdownEditor ctx={ctx} /> : <MarkdownPreview ctx={ctx} />;
}

export default definePlugin({
    id: "markdown",
    name: "Markdown 节点",
    version: "1.1.0",
    description: "在画布中编辑与渲染 Markdown",
    css,
    nodes: [
        {
            type: "markdown:doc",
            title: "Markdown",
            icon: "📝",
            description: "编辑与渲染 Markdown",
            defaultSize: { width: 360, height: 300 },
            defaultMetadata: { content: "" },
            minimapColor: "#6366f1",
            hidePanel: true, // 纯展示/编辑节点:不弹出下方生图面板
            // 宿主统一提供「交互 ⇄ 移动」开关;编辑态强制可交互并隐藏该开关
            interactionToggle: true,
            forceInteractive: (node) => Boolean(node.metadata?.editing),
            resource: (node) => ({ kind: "text", text: node.metadata?.content }),
            Content: MarkdownContent,
            // 仅保留「编辑/预览」开关(状态存 metadata.editing);交互/移动 由宿主自动注入
            toolbar: (ctx) => {
                const editing = Boolean(ctx.node.metadata?.editing);
                return [
                    {
                        id: "md-toggle-edit",
                        title: editing ? "预览渲染结果" : "编辑 Markdown 源码",
                        label: editing ? "预览" : "编辑",
                        icon: editing ? "👁" : "✎",
                        active: editing,
                        onClick: () => ctx.updateMetadata({ editing: !editing }),
                    },
                ];
            },
        },
    ],
});
