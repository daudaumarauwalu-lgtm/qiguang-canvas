import { create } from "zustand";

export type LocalSessionStatus = "anonymous" | "authenticated" | "stale" | "blocked" | "unavailable";

export type LocalUser = {
    id: string;
    name?: string | null;
    email?: string | null;
    image?: string | null;
};

type UserStore = {
    user: LocalUser | null;
    sessionStatus: LocalSessionStatus;
    sessionFailure: { code?: string; message?: string } | null;
    hydrateSession: (options?: { fresh?: boolean }) => Promise<LocalSessionStatus>;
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
