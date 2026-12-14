import { FileText, X } from "lucide-react";
import type { AssistantDocument } from "./assistant-documents";
import styles from "./assistant.module.css";

export function AssistantDocumentCards({ documents, remove, retry }: { documents: AssistantDocument[]; remove?: (id: string) => void; retry?: (id: string) => void }) {
    return (
        <div className={styles.documentCards}>
            {documents.map((doc) => (
                <details key={doc.id} className={styles.documentCard}>
                    <summary>
                        <FileText size={14} />
                        <span>
                            {doc.name}
                            <small>{doc.status === "failed" ? "准备失败" : doc.pages?.length ? `已就绪 · 含 ${doc.pages.length} 页扫描图像，发送后由视觉模型读取` : "已就绪"}</small>
                        </span>
                        {remove && (
                            <button
                                type="button"
                                title="移除文档"
                                onClick={(event) => {
                                    event.preventDefault();
                                    remove(doc.id);
                                }}
                            >
                                <X size={13} />
                            </button>
                        )}
                    </summary>
                    {doc.error ? (
                        <p>
                            {doc.error} {retry && <button onClick={() => retry(doc.id)}>重试</button>}
                        </p>
                    ) : (
                        <>
                            <pre>{doc.text}</pre>
                            {doc.pages?.map((page) => (
                                <img key={page.id} src={page.url} alt={page.name} />
                            ))}
                        </>
                    )}
                </details>
            ))}
        </div>
    );
}
