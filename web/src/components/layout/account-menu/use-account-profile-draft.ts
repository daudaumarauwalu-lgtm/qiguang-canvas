import { useEffect, useRef, useSyncExternalStore } from "react";

import { saveAccountProfile, type AccountProfile } from "@/services/api/platform-account";

import { createProfileDraftController, type EditableAccountProfile } from "./profile-draft-controller";

type UseAccountProfileDraftOptions = {
    accountId: string;
    initial: EditableAccountProfile;
    serverProfile: AccountProfile | null;
    onSaved: (profile: AccountProfile) => void;
};

export function useAccountProfileDraft({ accountId, initial, serverProfile, onSaved }: UseAccountProfileDraftOptions) {
    const onSavedRef = useRef(onSaved);
    onSavedRef.current = onSaved;
    const controllerRef = useRef<ReturnType<typeof createProfileDraftController> | null>(null);
    if (!controllerRef.current) {
        controllerRef.current = createProfileDraftController({
            accountId,
            initial,
            save: saveAccountProfile,
            onSaved: (profile) => onSavedRef.current(profile),
        });
    }
    const controller = controllerRef.current;
    const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);

    useEffect(() => {
        if (serverProfile?.id === accountId) controller.acceptServerProfile(serverProfile);
    }, [accountId, controller, serverProfile]);

    useEffect(() => {
        controller.activate();
        return () => controller.deactivate();
    }, [controller]);

    return { ...snapshot, controller };
}
