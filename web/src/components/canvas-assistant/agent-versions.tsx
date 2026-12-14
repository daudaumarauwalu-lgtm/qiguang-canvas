import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { VersionAdoption } from '@/lib/canvas/canvas-version-adoption';
import type { Step } from './use-agent-tasks';

/** Media mounts only after an explicit preview; polling never downloads originals. */
export function AgentVersions({ step, adoption, disabled, onAdopt }: { step: Step; adoption?: VersionAdoption; disabled: boolean; onAdopt: (taskId: string) => void }) {
    const [open, setOpen] = useState(false);
    const [previews, setPreviews] = useState<string[]>([]);
    const [failed, setFailed] = useState<string[]>([]);
    if (!step.versions?.length) return null;
    const adopted = step.versions.find(version => version.taskId === step.adoptedTaskId && version.available);
    // The next result is not recorded yet while it is running; the preceding
    // inspection remains the durable reason that initiated this improvement.
    const improvementReason = (attempt: number, reason?: string) => reason || (attempt > 0 ? step.versions?.find(version => version.attempt === attempt - 1 && version.needsImprovement)?.checkReason : undefined);
    const latestReason = improvementReason(step.attempt, step.versions.at(-1)?.reason);
    return <div className="space-y-2 text-xs" data-agent-versions>
        {adoption ? <p role="status">{adoption.status === 'saving' ? '正在保存采用状态…' : '采用状态未确认，请重试'}</p> : adopted && <p>当前采用：第 {adopted.attempt + 1} 版{step.usedBy?.length ? ` · 已用于${step.usedBy.join('、')}` : ''}</p>}
        <p>本步累计：{step.spent ?? 0} 积分{step.settling ? ' · 部分费用结算中' : ''}</p>
        {latestReason && <p>最近改进原因：{latestReason}</p>}
        <details onToggle={event => setOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer">查看版本与对比 · 改进记录 {step.attempt} 次</summary>
            {open && <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
                {step.versions.map(version => <div key={version.taskId} data-agent-version={version.taskId} aria-busy={adoption?.taskId === version.taskId && adoption.status === 'saving'} className="relative overflow-hidden border border-current/15 rounded-lg p-3">
                    <div className="canvas-history-media-layer space-y-2" inert={adoption?.status === 'saving'} style={{ filter: adoption?.taskId === version.taskId && adoption.status === 'saving' ? 'blur(4px)' : undefined }}>
                    <strong>{version.attempt ? `改进 ${version.attempt}` : '初版'} · 第 {version.attempt + 1} 版{version.adopted && version.available ? ' · 当前采用' : ''}</strong>
                    <p>{version.spent} 积分{version.settling ? ' · 结算中' : ''}</p>
                    {version.removed && <p className="opacity-65">已从画布移除</p>}
                    {improvementReason(version.attempt, version.reason) && <p>原因：{improvementReason(version.attempt, version.reason)}</p>}
                    {version.adjustment && <p>调整：{version.adjustment}</p>}
                    {version.checkReason && <p>检查：{version.checkReason}{version.inspected === false ? '（无法确认，未继续自动改进）' : version.needsImprovement ? '（仍有待改善之处）' : ''}</p>}
                    {!version.checkReason && version.available && <p className="opacity-65">{step.status === 'checking' && version.attempt === step.attempt ? '正在检查此版' : '没有保存的检查结论'}</p>}
                    {version.available && <div className="flex flex-wrap gap-3">
                        <button type="button" className="underline" onClick={() => setPreviews(values => values.includes(version.taskId) ? values.filter(id => id !== version.taskId) : [...values, version.taskId])}>{previews.includes(version.taskId) ? '收起预览' : '查看这一版'}</button>
                        {(!version.adopted || adoption?.status === 'failed' && adoption.taskId === version.taskId) && <button type="button" className="underline disabled:opacity-40" disabled={disabled || adoption?.status === 'saving' || !!adoption && adoption.taskId !== version.taskId || !['completed', 'paused'].includes(step.status)} onClick={() => onAdopt(version.taskId)}>{adoption?.status === 'failed' && adoption.taskId === version.taskId ? '重试采用' : '采用这一版'}</button>}
                    </div>}
                    {version.available && previews.includes(version.taskId) && (failed.includes(version.taskId) ? <p role="status">此版暂时无法预览，请到画布生成历史中查看。</p> : step.kind === 'image'
                        ? <img className="w-full max-h-64 object-contain" alt={`第 ${version.attempt + 1} 版`} src={`/api/v1/images/${encodeURIComponent(version.taskId)}/content/preview?index=0&variant=image-thumbnail`} loading="lazy" onError={() => setFailed(values => [...values, version.taskId])} />
                        : <video className="w-full max-h-64" controls preload="none" src={`/api/v1/videos/${encodeURIComponent(version.taskId)}/content`} onError={() => setFailed(values => [...values, version.taskId])} />)}
                    </div>
                    {adoption?.taskId === version.taskId && adoption.status === 'saving' && <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2" style={{ background: 'color-mix(in srgb, var(--agent-solid) 28%, transparent)' }}>
                        <Loader2 size={22} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        <span>正在采用这一版…</span>
                    </div>}
                    {adoption?.taskId === version.taskId && adoption.status === 'failed' && <p role="alert" className="mt-2">{adoption.error}</p>}
                </div>)}
            </div>}
        </details>
        {open && <p className="opacity-65">采用版本会更新画布主结果，供尚未提交的后续步骤使用；已提交的图片或视频保持原引用，不会自动重新生成。</p>}
    </div>;
}
