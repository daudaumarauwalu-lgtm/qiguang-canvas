import type { AccountProfile } from "@/services/api/platform-account";
import type { PlatformSessionUser } from "@/services/api/platform-session";

export function mergeSavedProfile(current: AccountProfile, saved: AccountProfile): AccountProfile {
    return { ...saved, hasPassword: saved.hasPassword ?? current.hasPassword };
}

export function mergeLateLoadedProfile(current: AccountProfile, loaded: AccountProfile): AccountProfile {
    return {
        ...loaded,
        name: current.name,
        profile: current.profile,
        image: current.image,
        hasPassword: loaded.hasPassword ?? current.hasPassword,
    };
}

export function mergeSessionProfile(current: AccountProfile, user: PlatformSessionUser): AccountProfile {
    if (current.id !== user.id) return current;
    return {
        ...current,
        name: user.name,
        image: user.image ?? null,
        email: user.email,
        role: user.role,
        credits: user.credits,
    };
}
