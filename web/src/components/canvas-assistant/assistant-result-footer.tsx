import type { AssistantMessage } from './assistant-messages';
import styles from './assistant.module.css';

export function AssistantResultFooter({ item, projectId, onFocus }: { item: AssistantMessage; projectId?: string; onFocus: (id: string) => void }) {
    const locations = item.locations?.filter(location => location.projectId === projectId) || [];
    if (!locations.length && !item.credits) return null;
    return <div className={styles.resultFooter} data-assistant-result-footer>
        {!!locations.length && <div className={styles.resultLocations}>{locations.map(location =>
            <button key={location.nodeId} type="button" className={styles.resultLink} title={`定位：${location.label}`} onClick={() => onFocus(location.nodeId)}>{location.label}</button>
        )}</div>}
        {item.credits && <div className={styles.taskCredits} data-task-credits title={`对话 ${item.credits.dialogue} + 模型 ${item.credits.models}`}>
            本次消耗 {item.credits.dialogue + item.credits.models} 积分
        </div>}
    </div>;
}
