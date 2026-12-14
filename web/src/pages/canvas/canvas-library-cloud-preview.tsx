import { useEffect, useState } from "react";
import { Modal } from "antd";
import { getCanvasProject } from "@/services/api/canvas-projects";
import type { CanvasCloudProject } from "@/types/canvas-cloud";

export function CanvasLibraryCloudPreview({ id, close }: { id: string; close: () => void }) {
    const [project, setProject] = useState<CanvasCloudProject>();
    const [error, setError] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        getCanvasProject(id, controller.signal, { includeMedia: true }).then(p => {
            if (!controller.signal.aborted) setProject(p);
        }).catch(() => { if (!controller.signal.aborted) setError(true); });
        return () => controller.abort();
    }, [id]);
    return <Modal open onCancel={close} footer={null} width={840} title={project ? project.name + " · 云端只读版本" : "云端只读版本"}>
        {error ? <p role="alert">云端版本读取失败，请关闭后重试。</p> : !project ? <p role="status">正在读取云端版本…</p> : <>
            <p>{project.document.nodes.length} 个节点 · {project.document.edges.length} 条连线 · {new Date(project.updatedAt).toLocaleString()}</p>
            <div className="max-h-[65vh] overflow-auto">{project.document.nodes.map(node => <section key={node.id} className="my-3 border-b pb-2">
                <h3>{node.title}</h3>{node.type === "text" && <p className="whitespace-pre-wrap">{node.data.texts?.map(text => text.content).join("\n") || node.data.content}</p>}
                {"prompt" in node.data && node.data.prompt && <p>{node.data.prompt}</p>}
            </section>)}{project.media?.map(media => <div key={media.id}>
                {media.mediaKind === "image" ? <img loading="lazy" alt="云端图片" className="max-h-64" src={media.contentPath} />
                    : media.mediaKind === "video" ? <video controls preload="none" className="max-h-64" src={media.contentPath} /> : <audio controls preload="none" src={media.contentPath} />}
            </div>)}</div>
        </>}
    </Modal>;
}
