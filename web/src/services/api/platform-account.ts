import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

export type AccountProfile = {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    image: string | null;
    profile: string | null;
    role: string;
    credits: number;
    hasPassword?: boolean;
};
export type AccountProfilePatch = Partial<Pick<AccountProfile, "image">> & { name?: string; profile?: string };
export type CreditLedgerRecord = {
    id: string;
    amount: number;
    type: string;
    source: string;
    modelUsed: string | null;
    taskType: string | null;
    tokensUsed: number | null;
    createdAt: string;
};
export type CreditLedger = { currentCredits: number; records: CreditLedgerRecord[] };

async function accountRequest<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(path, {
        credentials: "include",
        ...(body === undefined
            ? {}
            : {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(body),
              }),
    });
    return readPlatformJson<T>(response);
}

function profileFromResponse(payload: { user: AccountProfile }) {
    if (!payload.user || typeof payload.user.id !== "string") throw platformResponseInvalid(200);
    return payload.user;
}

export async function readAccountProfile(): Promise<AccountProfile> {
    return profileFromResponse(await accountRequest<{ user: AccountProfile }>("/api/auth/me?profile=1"));
}

export async function saveAccountProfile(patch: AccountProfilePatch): Promise<AccountProfile> {
    // Only editable profile fields cross this boundary. Identity belongs to the server session.
    const body: AccountProfilePatch = {};
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.profile !== undefined) body.profile = patch.profile;
    if (patch.image !== undefined) body.image = patch.image;
    return profileFromResponse(await accountRequest<{ user: AccountProfile }>("/api/auth/profile", body));
}

export async function readCreditLedger(): Promise<CreditLedger> {
    const ledger = await accountRequest<CreditLedger>("/api/credits/ledger");
    if (!Number.isFinite(ledger.currentCredits) || !Array.isArray(ledger.records)) throw platformResponseInvalid(200);
    return ledger;
}

export async function changeAccountPassword(input: { password: string; currentPassword?: string }): Promise<void> {
    const result = await accountRequest<{ success: boolean }>("/api/auth/password", input);
    if (result.success !== true) throw platformResponseInvalid(200);
}
