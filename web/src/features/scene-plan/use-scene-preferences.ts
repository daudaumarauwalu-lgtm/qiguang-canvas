import { useEffect, useRef, useState } from "react";
import { browserPreferenceStorage as storage } from "@/lib/browser-preference-storage";
import { useUserStore } from "@/stores/use-user-store";
import { requestScenePlanOpacity } from "@/services/api/scene-plan-preferences";

type Preference = { value: number; dirty: boolean };
const key = (owner: string) => `scene-plan:opacity:${owner}`;
const writes = new Map<string, Promise<void>>();
function read(owner: string): Preference {
    try {
        const v = JSON.parse(storage.getItem(key(owner)) || "null");
        if (v && typeof v.value === "number" && v.value >= 0 && v.value <= 1) return { value: v.value, dirty: v.dirty === true };
    } catch {
        /* Optional preference. */
    }
    return { value: 0.1, dirty: false };
}
function persist(owner: string, value: number) {
    storage.setItem(key(owner), JSON.stringify({ value, dirty: true }));
    if (owner === "local") return Promise.resolve();
    const next = (writes.get(owner) || Promise.resolve())
        .catch(() => {})
        .then(async () => {
            await requestScenePlanOpacity(owner, value);
            if (read(owner).value === value) storage.setItem(key(owner), JSON.stringify({ value, dirty: false }));
        });
    writes.set(owner, next);
    void next
        .finally(() => {
            if (writes.get(owner) === next) writes.delete(owner);
        })
        .catch(() => {});
    return next;
}
export function useScenePreferences() {
    const owner = useUserStore((s) => s.user?.id || "local");
    const [value, setValue] = useState(() => read(owner).value);
    const [error, setError] = useState("");
    const generation = useRef(0);
    useEffect(() => {
        const token = ++generation.current;
        const cached = read(owner);
        setValue(cached.value);
        setError("");
        if (owner === "local") return;
        void (async () => {
            try {
                if (cached.dirty) await persist(owner, cached.value);
                await writes.get(owner);
                const fresh = await requestScenePlanOpacity(owner);
                if (generation.current !== token) return;
                storage.setItem(key(owner), JSON.stringify({ value: fresh, dirty: false }));
                setValue(fresh);
            } catch {
                if (generation.current === token) setError("默认不透明度尚未同步，已保留本机设置；重新打开会重试。");
            }
        })();
        return () => {
            generation.current++;
        };
    }, [owner]);
    return {
        coneOpacity: value,
        preferenceError: error,
        rememberConeOpacity: (next: number) => {
            generation.current++;
            setValue(next);
            setError("");
            const token = generation.current;
            void persist(owner, next).catch(() => {
                if (generation.current === token) setError("默认不透明度尚未同步，已保留本机设置；重新打开会重试。");
            });
        },
    };
}
