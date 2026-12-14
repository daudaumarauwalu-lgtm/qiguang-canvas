import { Music2, Play, Video } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { canvasProjectMediaContentPath } from '@/services/api/canvas-project-media';
import { canvasCloudMediaStorageKey } from '@/services/canvas-cloud-media-identity';
import { useCanvasReferenceUrls } from '../canvas/use-canvas-reference-urls';
import type { AssistantMediaReference } from './assistant-messages';
import styles from './assistant.module.css';

/** Display-only leases. History keeps immutable file/node references, never posters or players. */
export const AssistantMessageMedia = memo(function AssistantMessageMedia({ media, projectId, scope, onFocus }: {
    media: AssistantMediaReference[]; projectId?: string; scope: string; onFocus: (nodeId: string) => void;
}) {
    const container = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '120px' });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const sources = visible && projectId ? media.filter(item => item.kind === 'video').map(item => ({
        id: `${item.nodeId}:${item.mediaRef}`, kind: item.kind,
        storageKey: canvasCloudMediaStorageKey(item.kind, projectId, item.mediaRef),
        previewUrl: canvasProjectMediaContentPath(projectId, item.mediaRef),
    })) : [];
    const posters = useCanvasReferenceUrls(sources, scope);
    return <div ref={container} className={styles.messageMedia} aria-label="音视频素材引用">
        {media.map(item => {
            const poster = posters.get(`${item.nodeId}:${item.mediaRef}`);
            return <button key={`${item.nodeId}:${item.mediaRef}`} type="button" className={styles.messageMediaCard}
                data-message-media-kind={item.kind} aria-label={`定位素材 ${item.name}`} title="点击定位到画布"
                onClick={() => onFocus(item.nodeId)}>
                <span className={styles.messageMediaPreview}>
                    {item.kind === 'audio' ? <Music2 size={24} /> : poster ? <img src={poster} alt={item.name} draggable={false} /> : <Video size={24} />}
                    {item.kind === 'video' && <Play size={15} className={styles.messageMediaBadge} aria-hidden />}
                </span>
                <span className={styles.messageMediaName}>{item.name}<small>{item.kind === 'video' ? '视频' : '音频'} · 点击定位</small></span>
            </button>;
        })}
    </div>;
});
