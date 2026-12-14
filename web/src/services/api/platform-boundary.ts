import i18n from "@/i18n";
import type { AiConfig, ModelCapability } from "@/stores/use-config-store";

type ChannelMode = Pick<AiConfig, "channelMode">;

export function platformRemoteCapabilityError(config: ChannelMode, capability: ModelCapability) {
    if (config.channelMode !== "remote" || capability === "image" || capability === "video" || capability === "text" || capability === "audio") return "";
    return i18n.t("platformMessages.remoteTextUnsupported");
}

export function assertPlatformRemoteCapability(config: ChannelMode, capability: ModelCapability) {
    const error = platformRemoteCapabilityError(config, capability);
    if (error) throw new Error(error);
}
