export const PLATFORM_BILLING_EVENT = "platform:generation-billing";
export type GenerationBilling = {
    status: "reserved" | "settled";
    reservedCredits: number;
    consumedCredits: number;
    refundedCredits: number;
};
export type GenerationBillingUpdate = { taskId: string; billing: GenerationBilling; clientContext?: { canvasId?: string; nodeId?: string } };
const published = new Map<string, GenerationBilling>();
export function clearGenerationBilling() { published.clear(); }

export function parseGenerationBilling(value: unknown): GenerationBilling | undefined {
    if (!value || typeof value !== "object") return undefined;
    const billing = value as Partial<GenerationBilling>;
    if (billing.status !== "reserved" && billing.status !== "settled") return undefined;
    if (![billing.reservedCredits, billing.consumedCredits, billing.refundedCredits].every((credit) => Number.isSafeInteger(credit) && (credit as number) >= 0)) return undefined;
    if (billing.consumedCredits! + billing.refundedCredits! !== billing.reservedCredits) return undefined;
    return { status: billing.status, reservedCredits: billing.reservedCredits!, consumedCredits: billing.consumedCredits!, refundedCredits: billing.refundedCredits! };
}

export function publishGenerationBilling(payload: { id?: string; billing?: GenerationBilling | null; clientContext?: GenerationBillingUpdate["clientContext"] }) {
    const billing = parseGenerationBilling(payload.billing);
    if (!payload.id || !billing) return;
    const previous = published.get(payload.id);
    if (previous?.status === "settled" && billing.status === "reserved") return;
    if (previous?.status === billing.status && previous.reservedCredits === billing.reservedCredits && previous.refundedCredits === billing.refundedCredits) return;
    published.set(payload.id, billing);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<GenerationBillingUpdate>(PLATFORM_BILLING_EVENT, { detail: { taskId: payload.id, billing, clientContext: payload.clientContext } }));
}
