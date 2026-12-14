import { unzipSync, zipSync } from "fflate";
import type { ZipFile, ZipOperation } from "./zip";

export async function createZip(files: ZipFile[]) {
    const entries: Record<string, Uint8Array> = Object.create(null);
    for (const file of files) {
        if (Object.hasOwn(entries, file.name)) throw new Error("备份包含重复文件名，未生成压缩包");
        entries[file.name] = new Uint8Array(await new Blob([file.data]).arrayBuffer());
    }
    return new Blob([zipSync(entries, { level: 0 })], { type: "application/zip" });
}

export async function readZip(file: Blob) {
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
    return new Map(Object.entries(entries).map(([name, data]) => [name, new Blob([data])]));
}

if (typeof self !== "undefined") {
    self.onmessage = async (event: MessageEvent<ZipOperation>) => {
        try {
            const result = event.data.kind === "create" ? await createZip(event.data.files) : await readZip(event.data.file);
            self.postMessage({ ok: true, result });
        } catch {
            self.postMessage({ ok: false, error: "备份文件处理失败，请检查文件是否完整" });
        }
    };
}
