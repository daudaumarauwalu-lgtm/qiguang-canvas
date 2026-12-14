import { Children, type ReactNode } from "react";
import { Globe2 } from "lucide-react";
import { GithubOutlined } from "@ant-design/icons";
import { Streamdown } from "streamdown";
import { assistantWebUrl, type AssistantMessage } from "./assistant-messages";
import styles from "./assistant.module.css";

const markdownOptions = {
    className: "llm-chat-markdown",
    controls: { code: { copy: true, download: false }, table: { copy: true, download: false, fullscreen: false } },
    lineNumbers: false,
    linkSafety: { enabled: false },
} as const;

/** The same web anchor serves inline citations and the optional source disclosure. */
function AssistantLink({ href, children }: { href?: string; children?: ReactNode }) {
    const url = href ? assistantWebUrl(href) : undefined;
    if (!url) return <span>{children}</span>;
    const github = url.hostname === "github.com" || url.hostname.endsWith(".github.com");
    return <a className={styles.citationLink} href={url.href} title={url.href} target="_blank" rel="noopener noreferrer">
        {github ? <GithubOutlined aria-hidden="true" /> : <Globe2 size={14} aria-hidden="true" />}{children}
    </a>;
}

/** Owns presentation only; metadata and persistence remain with the message/controller. */
export function AssistantReply({ item,streaming=false }: { item: AssistantMessage;streaming?:boolean }) {
    const sources = item.sources || [];
    return <>
        <Streamdown {...markdownOptions} mode={streaming?'streaming':'static'} isAnimating={streaming} components={{ a: ({ href, children }) => {
            const text = Children.toArray(children).filter(child => typeof child === "string").join("").trim();
            const url = href ? assistantWebUrl(href) : undefined;
            // Historical bare URLs get a readable label without rewriting saved reply text.
            const label = url && assistantWebUrl(text)?.href === url.href
                ? sources.find(source => source.url === url.href)?.title || url.hostname
                : children;
            return <AssistantLink href={href}>{label}</AssistantLink>;
        }, img: ({src}) => <span title="这只是模型回复中的图片网址，不代表平台已使用选定生图模型完成生成。">
            <AssistantLink href={typeof src === 'string' ? src : undefined}>外部图片链接</AssistantLink>
            <span className={styles.sourceDomain}>（非平台生成回执）</span>
        </span> }}>{item.text}</Streamdown>
        {sources.length > 0 && <details className={styles.sources}>
            <summary>来源 <span>· {sources.length}</span></summary>
            <ul>{sources.map(source => <li key={source.url}>
                <AssistantLink href={source.url}>{source.title}</AssistantLink>
                <span className={styles.sourceDomain}>{assistantWebUrl(source.url)?.hostname}</span>
            </li>)}</ul>
        </details>}
    </>;
}
