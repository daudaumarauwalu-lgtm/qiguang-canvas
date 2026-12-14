import { collectSourceRequests } from "./canvas-cloud-media-resolver";
import { isCanvasCloudMediaContentPath, parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import type { CanvasCloudMediaUploadPlan } from "./canvas-cloud-media-plan";
import type { CanvasBindingEvidence } from "@/types/canvas-change-records";
import type { CanvasCloudCompatibilityDiagnostic, CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";

/** Called on failed document projection only. No bytes, URLs or full snapshot
 * cross the diagnostic boundary; equality facts explain lost aliases. */
export function canvasMediaBindingEvidence(snapshot: CanvasCloudLocalSnapshot,
    diagnostic: CanvasCloudCompatibilityDiagnostic | undefined,
    plans: CanvasCloudMediaUploadPlan[], bindings: Record<string, string>): CanvasBindingEvidence | undefined {
    if (diagnostic?.code !== "MEDIA_BINDING_REQUIRED") return;
    const requests = collectSourceRequests(snapshot).filter(request => request.nodeId === diagnostic.nodeId);
    const source = requests.find(request => request.storageKey === diagnostic.localKey);
    if (!source) return;
    const matches = plans.filter(plan => plan.nodeId === source.nodeId && plan.mediaKind === source.mediaKind
        && (plan.localKey === source.storageKey || (source.content && plan.content === source.content && plan.contentType === source.contentType)));
    const plan = matches.length === 1 ? matches[0] : undefined;
    return {
        role: source.role, sourceIndex: source.sourceIndex,
        keyKind: keyKind(source.storageKey), contentKind: contentKind(source.content),
        sameKeyLocations: requests.filter(item => item.storageKey === source.storageKey).length,
        sameContentLocations: source.content ? requests.filter(item => item.content === source.content).length : 0,
        matchingPlans: matches.length,
        keyBound: Boolean(source.storageKey && bindings[source.storageKey]),
        ...(plan ? { planKeyMatches: plan.localKey === source.storageKey, planSourceKeyKind: keyKind(plan.storageKey),
            descriptorConflict: Boolean(parseCanvasCloudMediaStorageKey(plan.storageKey) && plan.content
                && !isCanvasCloudMediaContentPath(plan.storageKey!, plan.content)) } : {}),
    };
}

function keyKind(key?: string): CanvasBindingEvidence["keyKind"] {
    if (!key) return "none";
    if (/^(image|video|audio):upload:/u.test(key)) return "pending";
    if (parseCanvasCloudMediaStorageKey(key)) return "cloud";
    return /^(image|video|audio):cloud:[a-f0-9]{64}$/u.test(key) ? "content_addressed" : "local";
}
function contentKind(content?: string): CanvasBindingEvidence["contentKind"] {
    if (!content) return "none";
    if (content.startsWith("blob:")) return "blob";
    if (content.startsWith("data:")) return "data";
    if (/^\/api\/v1\/(images|videos)\/[^/]+\/content(?:[?#]|$)/u.test(content)) return "task_url";
    if (/^\/api\/v1\/canvas-projects\/[^/]+\/media\//u.test(content)) return "cloud_url";
    return "other";
}
