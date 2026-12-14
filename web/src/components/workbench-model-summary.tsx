import { useMemo } from "react";

import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { remoteModelPickerState } from "@/services/platform-model-directory";
import { modelOptionLabel, type AiConfig, type ModelCapability } from "@/stores/use-config-store";

export function WorkbenchModelSummary({ config, model, capability, details }: { config: AiConfig; model: string; capability: ModelCapability; details: string }) {
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const remoteState = useMemo(() => remoteModelPickerState(directory, model, capability), [capability, directory, model]);
    const label = config.channelMode === "remote" ? remoteState.label : modelOptionLabel(config, model);

    return <>{label} · {details}</>;
}
