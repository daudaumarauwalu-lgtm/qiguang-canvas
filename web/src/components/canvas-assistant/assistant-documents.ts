import type { AssistantImage } from "./assistant-messages";

export type AssistantDocument = { id: string; name: string; text: string; pages?: AssistantImage[]; original: Blob; status: "ready" | "failed"; error?: string };
export const assistantFileAccept = "image/png,image/jpeg,image/webp,image/gif,audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.txt,.md,.doc,.docx,.pdf,.rtf,.odt";
export const isDocumentFile = (file: File) => /\.(txt|md|docx?|pdf|rtf|odt)$/i.test(file.name);

function decodeText(bytes: Uint8Array): string {
    if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder("utf-16le").decode(bytes);
    if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder("utf-16be").decode(bytes);
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
    }
}

async function officeText(bytes: Uint8Array, odt: boolean): Promise<string> {
    const { unzip } = await import("fflate");
    const paths = odt ? ["content.xml"] : ["word/document.xml", "word/footnotes.xml", "word/endnotes.xml"];
    // Decompression guard, not a model upload quota. Never silently truncate content.
    let expanded = 0;
    const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) =>
        unzip(
            bytes,
            {
                filter: (entry) => {
                    if (!paths.includes(entry.name)) return false;
                    expanded += entry.originalSize;
                    return expanded <= 64 * 1024 * 1024;
                },
            },
            (error, result) => (error ? reject(error) : resolve(result)),
        ),
    );
    if (expanded > 64 * 1024 * 1024) throw new Error("文档展开后过大，请按集或场次拆分后上传");
    if (!files[paths[0]]) throw new Error("文档格式不完整或已加密，请另存为未加密文档");
    return paths
        .filter((path) => files[path])
        .map((path) => {
            const doc = new DOMParser().parseFromString(new TextDecoder().decode(files[path]), "application/xml");
            if (doc.querySelector("parsererror")) throw new Error("文档内容损坏，无法读取");
            const walk = (node: Node): string => {
                if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
                const name = (node as Element).localName;
                if (["del", "instrText"].includes(name)) return "";
                if (["tab"].includes(name)) return "\t";
                if (["br", "line-break"].includes(name)) return "\n";
                return Array.from(node.childNodes).map(walk).join("") + (["p", "h", "tr"].includes(name) ? "\n" : name === "tc" ? "\t" : "");
            };
            return walk(doc.documentElement);
        })
        .join("\n");
}

export async function prepareAssistantDocument(file: File, signal: AbortSignal): Promise<AssistantDocument> {
    const document: AssistantDocument = { id: crypto.randomUUID(), name: file.name, original: file, text: "", status: "ready" };
    try {
        signal.throwIfAborted();
        const buffer = await file.arrayBuffer(),
            bytes = new Uint8Array(buffer);
        signal.throwIfAborted();
        const extension = file.name.split(".").at(-1)?.toLowerCase();
        if (extension === "txt" || extension === "md") document.text = decodeText(bytes);
        else if (extension === "docx" || extension === "odt") document.text = await officeText(bytes, extension === "odt");
        else if (extension === "doc") {
            // Vite exposes UMD as a default export in production and as a global in development.
            const parser = await import("../../lib/documents/vendor/docToText.js");
            const docToText = parser.default || (globalThis as unknown as { docToText?: (bytes: Uint8Array) => string | null }).docToText;
            if (typeof docToText !== "function") throw new Error("DOC 解析器未能加载，请重试或另存为 DOCX");
            document.text = docToText(bytes) || "";
        } else if (extension === "rtf") {
            const { RTFJS } = await import("rtf.js");
            RTFJS.loggingEnabled(false);
            const rtf = new RTFJS.Document(buffer, { onImport: (_rel, callback) => callback({ error: new Error("不读取文档中的外部资源") }) });
            document.text = (await rtf.render()).map((element) => element.textContent || "").join("\n");
        } else if (extension === "pdf") {
            const pdfjs = await import("pdfjs-dist");
            pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?worker&url")).default;
            const loading = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
            const abort = () => {
                void loading.destroy();
            };
            signal.addEventListener("abort", abort, { once: true });
            try {
                const pdf = await loading.promise;
                const sections: string[] = [];
                document.pages = [];
                for (let number = 1; number <= pdf.numPages; number++) {
                    signal.throwIfAborted();
                    const page = await pdf.getPage(number);
                    const content = await page.getTextContent();
                    const text = content.items
                        .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
                        .join("")
                        .trim();
                    sections.push(`第 ${number} 页\n${text || "本页为扫描图像，请结合对应页面图片读取；看不清的文字不能猜测。"}`);
                    const operators = await page.getOperatorList();
                    const hasImage = operators.fnArray.some((op) => [pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject].includes(op));
                    if (!text || hasImage) {
                        const bounds = page.getViewport({ scale: 1 });
                        const viewport = page.getViewport({ scale: Math.min(2, 2600 / Math.max(bounds.width, bounds.height)) });
                        const canvas = window.document.createElement("canvas");
                        canvas.width = Math.ceil(viewport.width);
                        canvas.height = Math.ceil(viewport.height);
                        await page.render({ canvas, viewport }).promise;
                        document.pages.push({ id: crypto.randomUUID(), name: `${file.name} 第${number}页（剧本扫描页，非资产图）`, url: canvas.toDataURL("image/png") });
                        canvas.width = canvas.height = 0;
                        if (document.pages.reduce((total, p) => total + p.url.length, 0) > 48 * 1024 * 1024) throw new Error("扫描页较多，请按集或场次拆分后上传；本文件未提交");
                    }
                    page.cleanup();
                    await new Promise((resolve) => setTimeout(resolve, 0));
                }
                document.text = sections.join("\n\n");
            } finally {
                signal.removeEventListener("abort", abort);
                await loading.destroy();
            }
        } else throw new Error("暂不支持此格式，请另存为 TXT、DOCX 或 PDF");
        signal.throwIfAborted();
        if (!document.text.trim() && !document.pages?.length) throw new Error("未读取到正文，文件可能为空、加密或格式不支持，请另存为 DOCX 或 PDF");
        return document;
    } catch (error) {
        if (signal.aborted) throw error;
        return { ...document, status: "failed", error: error instanceof Error && /password|encrypted/i.test(error.message) ? "文件已加密，请解除密码后上传" : error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : "文档准备失败，请重试，或另存为 TXT、DOCX、PDF 后上传" };
    }
}
