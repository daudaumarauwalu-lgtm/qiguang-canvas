import { create } from "zustand";

import type { PlatformSession, PlatformSessionStatus, PlatformSessionUser } from "@/services/api/platform-session";

export type LocalUser = PlatformSessionUser;

type UserStore = {
    user: LocalUser | null;
    sessionStatus: PlatformSessionStatus;
    sessionFailure: PlatformSession["failure"] | null;
    hydrateSession: (options?: { fresh?: boolean }) => Promise<PlatformSessionStatus>;
    applyAccountProfile: (profile: Pick<LocalUser, "id" | "name" | "image">) => void;
    logoutDestination: "home" | "login" | null;
    clearLogoutDestination: () => void;
    logout: (destination?: "home" | "login") => Promise<boolean>;
};

export const useUserStore = create<UserStore>()(() => ({
    user: null,
    sessionStatus: "anonymous",
    sessionFailure: null,
    logoutDestination: null,
    clearLogoutDestination: () => undefined,
    hydrateSession: async () => "anonymous",
    applyAccountProfile: () => undefined,
    logout: async () => true,
}));
