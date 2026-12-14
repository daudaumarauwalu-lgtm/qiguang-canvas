import { SettingsHelp } from "@/components/settings-help";
import { useEffect, useState } from "react";
import { Button, Checkbox, InputNumber, Switch } from "antd";
import { useUserStore } from "@/stores/use-user-store";
import { readAgentSettings, saveAgentSettings, type AgentSettingsResponse } from "@/services/api/platform-assistant-agent";
import styles from "./agent-settings.module.css";

export function AgentSettings({ projectId, onContinue, onCancel }: { projectId?: string; onContinue?: () => void; onCancel?: () => void }) {
    const accountId = useUserStore((state) => state.user?.id);
    const [data, setData] = useState<AgentSettingsResponse>();
    // Missing capability data (including an older server) keeps video disabled.
    const videoInspectionAvailable = data?.inspectionCapabilities?.video === true;
    const [error, setError] = useState(""),
        [saving, setSaving] = useState(false),
        [retry, setRetry] = useState(0),
        [saved, setSaved] = useState(false);
    useEffect(() => {
        let current = true;
        setData(undefined);
        setError("");
        if (accountId)
            void readAgentSettings(accountId, projectId).then(
                (value) => {
                    if (current) setData(value);
                },
                (e) => {
                    if (current) setError(e.message);
                },
            );
        return () => {
            current = false;
        };
    }, [accountId, projectId, retry]);
    async function save() {
        if (!data || !accountId || saving) return;
        setSaving(true);
        setError("");
        try {
            setData(await saveAgentSettings(accountId, data.settings, data.revision, onContinue ? projectId : undefined));
            setSaved(true);
            onContinue?.();
        } catch (e) {
            setError(e instanceof Error ? e.message : "设置保存失败");
        } finally {
            setSaving(false);
        }
    }
    if (!accountId) return <p>请登录后设置 Agent。</p>;
    return (
        <div className={styles.settings} data-canvas-shortcuts-ignore>
            {!data && !error && (
                <div className={styles.skeleton} aria-label="正在读取 Agent 设置">
                    <i />
                    <i />
                    <i />
                </div>
            )}
            {data && data.accountId === accountId && (
                <>
                    <label className={styles.row}>
                        <span>
                            长任务积分上限<SettingsHelp text="每次新任务使用此上限，包含对话、检查、搜索和生成。你在本次对话中明确指定的积分上限和改进次数优先，只影响本次任务。" />
                        </span>
                        <InputNumber
                            aria-label="长任务积分上限"
                            min={1}
                            max={2147483647}
                            precision={0}
                            value={data.settings.budget}
                            onChange={(value) => {
                                if (value !== null) {
                                    setSaved(false);
                                    setData({ ...data, settings: { ...data.settings, budget: value } });
                                }
                            }}
                            addonAfter="积分"
                        />
                    </label>
                    <label className={styles.row}>
                        <span>
                            图片自动检查与改进<SettingsHelp text="检查实际生成图片；需要改进时在原节点继续生成，保留历史结果。" />
                        </span>
                        <Switch
                            aria-label="图片自动检查与改进"
                            checked={data.settings.improve}
                            onChange={(improve) => {
                                setSaved(false);
                                setData({ ...data, settings: { ...data.settings, improve } });
                            }}
                        />
                    </label>
                    <label className={styles.row}>
                        <span>视频自动检查与改进<SettingsHelp text="暂未开放，视频与音频读取能力完善后再启用。正常视频生成不受影响。" /></span>
                        <Switch aria-label="视频自动检查与改进" disabled={!videoInspectionAvailable}
                            checked={videoInspectionAvailable && data.settings.improve}
                            onChange={(improve) => { setSaved(false); setData({ ...data, settings: { ...data.settings, improve } }); }} />
                    </label>
                    {!videoInspectionAvailable && <p className={styles.hint}>视频检查暂未开放，正常视频生成不受影响。</p>}
                    {([['imageImprovements', '图片每个节点最多改进', data.settings.imageImprovements ?? data.settings.improvements], ['videoImprovements', '视频每个节点最多改进', data.settings.videoImprovements ?? 0]] as const).map(([field, label, limit]) => (
                        <label className={styles.row} key={field}>
                            <span>{label}<SettingsHelp text={field === 'videoImprovements' && !videoInspectionAvailable ? "视频自动检查与改进暂未开放，历史次数设置保留但不生效。" : "不包含首次生成。0 次表示只检查并说明问题，不自动再次付费生成。失败或结果未确认时不重复提交；本次对话明确指定的次数优先。"} /></span>
                            <InputNumber aria-label={label} min={0} max={2147483647} precision={0} disabled={!data.settings.improve || (field === 'videoImprovements' && !videoInspectionAvailable)} value={field === 'videoImprovements' && !videoInspectionAvailable ? 0 : limit}
                                onChange={value => { if (value !== null) { setSaved(false); setData({ ...data, settings: { ...data.settings, [field]: value } }); } }} addonAfter="次" />
                        </label>
                    ))}
                    <Checkbox
                        checked={data.settings.dismissIntro}
                        onChange={(event) => {
                            setSaved(false);
                            setData({ ...data, settings: { ...data.settings, dismissIntro: event.target.checked } });
                        }}
                    >
                        后续不再弹出<SettingsHelp text="未勾选时，每个项目首次切换到自动生成都会打开此页。随时可以从设置进入。" />
                    </Checkbox>
                    <div className={styles.actions}>
                        {onCancel && (
                            <Button onClick={onCancel} disabled={saving}>
                                取消
                            </Button>
                        )}
                        <Button type="primary" loading={saving} onClick={() => void save()}>
                            {onContinue ? "保存并进入自动生成" : saved ? "已保存" : "保存设置"}
                        </Button>
                    </div>
                </>
            )}
            {error && (
                <p role="alert">
                    {error} <button onClick={() => setRetry((value) => value + 1)}>重新读取</button>
                </p>
            )}
        </div>
    );
}
