import { fetchQiguangModelSquare, QIGUANG_CHANNEL_ID } from "@/lib/qiguang-relay-preset";
import { useConfigStore, withLocalProxy } from "@/stores/use-config-store";
import { useQiguangBalanceStore } from "@/stores/use-qiguang-balance-store";

let inFlightSync: Promise<boolean> | null = null;

/**
 * Pull live Qiguang model plaza pricing & capabilities into the local config store,
 * preserving user selections, ordering, and API keys.
 */
export async function refreshQiguangModelSquareIntoStore(options?: { force?: boolean }): Promise<boolean> {
    if (inFlightSync && !options?.force) {
        return inFlightSync;
    }
    const currentChannel = useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
    if (!currentChannel) return false;

    const task = fetchQiguangModelSquare(
        currentChannel.baseUrl,
        () => useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID)?.models || [],
        withLocalProxy,
        options,
    )
        .then((result) => {
            useQiguangBalanceStore.getState().setRechargeWechat(result.rechargeWechat);
            const latestChannels = useConfigStore.getState().config.channels;
            if (!latestChannels.some((ch) => ch.id === QIGUANG_CHANNEL_ID)) return false;
            useConfigStore.getState().updateConfig(
                "channels",
                latestChannels.map((ch) => (ch.id === QIGUANG_CHANNEL_ID ? { ...ch, models: result.models } : ch)),
            );
            return true;
        })
        .catch(() => false)
        .finally(() => {
            if (inFlightSync === task) {
                inFlightSync = null;
            }
        });

    inFlightSync = task;
    return task;
}
