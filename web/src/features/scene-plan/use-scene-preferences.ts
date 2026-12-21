import { useState } from "react";
import { browserPreferenceStorage as storage } from "@/lib/browser-preference-storage";

const PREFERENCE_KEY = "scene-plan:opacity:local";

function readOpacity(): number {
    try {
        const parsed = JSON.parse(storage.getItem(PREFERENCE_KEY) || "null");
        if (parsed && typeof parsed.value === "number" && parsed.value >= 0 && parsed.value <= 1) {
            return parsed.value;
        }
    } catch {
        /* Optional preference. */
    }
    return 0.1;
}

export function useScenePreferences() {
    const [value, setValue] = useState(readOpacity);
    return {
        coneOpacity: value,
        preferenceError: "",
        rememberConeOpacity: (next: number) => {
            setValue(next);
            try {
                storage.setItem(PREFERENCE_KEY, JSON.stringify({ value: next, dirty: false }));
            } catch {
                /* Ignore local preference quota errors */
            }
        },
    };
}
