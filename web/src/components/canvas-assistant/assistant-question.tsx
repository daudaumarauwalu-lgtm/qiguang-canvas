import { useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import styles from "./assistant-question.module.css";
import type { AssistantCloudRun } from "./assistant-cloud-session";

export function AssistantQuestion({ run, onAnswer, onSkip }: { run: AssistantCloudRun; onAnswer: (answer: string | string[]) => Promise<void>; onSkip: () => Promise<void> }) {
    const [selected, setSelected] = useState<string[]>([]);
    const [custom, setCustom] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const question = run.question;
    if (!question) return null;
    const multiple = question.selectionMode === "multi_select";
    return (
        <section className={styles.panel} aria-label="需要你补充" data-assistant-question>
            <header className={styles.header}><MessageCircleQuestion size={18} /><strong>需要你补充</strong><span>选择后继续</span></header>
            <fieldset className={styles.body} disabled={submitting}>
            <legend className={styles.srOnly}>回答智能体的问题</legend>
            <p className={styles.question}>{question.question}</p>
            {question.options?.map((option) => (
                <label key={option.label} className={styles.option}>
                    <input
                        type={multiple ? "checkbox" : "radio"}
                        name={run.id}
                        checked={selected.includes(option.label)}
                        onChange={() => setSelected(multiple ? (selected.includes(option.label) ? selected.filter((v) => v !== option.label) : [...selected, option.label]) : [option.label])}
                    />
                    <span>
                        {option.label}
                        {option.description && <small className={styles.description}>{option.description}</small>}
                    </span>
                </label>
            ))}
            <textarea className={styles.answer} aria-label="填写自己的答案" placeholder="也可以填写自己的答案或补充说明" value={custom} onChange={(event) => setCustom(event.target.value)} rows={2} />
            </fieldset>
            <footer className={styles.footer}><button className={styles.skip} disabled={submitting} title="结束这次提问，保留输入内容" onClick={async () => {
                setSubmitting(true);
                try { await onSkip(); } finally { setSubmitting(false); }
            }}>跳过</button><button
                className={styles.submit}
                disabled={submitting || (!custom.trim() && !selected.length)}
                onClick={async () => {
                    setSubmitting(true);
                    try {
                        await onAnswer(custom.trim() ? [...selected, custom.trim()].join("\n") : multiple ? selected : selected[0]);
                    } finally {
                        setSubmitting(false);
                    }
                }}
            >
                {submitting ? "正在提交…" : "提交并继续"}
            </button></footer>
        </section>
    );
}
