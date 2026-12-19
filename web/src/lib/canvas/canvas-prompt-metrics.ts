export type CanvasPromptTextPolicy = {
    compiler: "duoyuan-midjourney-imagine-v1";
    warningBytes: number;
    maxBytes: number;
    version?: string;
};

export type CanvasPromptMetricTone = "neutral" | "warning" | "error";

type PromptMetricInput = {
    prompt: string;
    policy?: CanvasPromptTextPolicy;
    ratio?: string;
    parameters?: Record<string, unknown>;
    referenceImageCount?: number;
    resolutionLabel?: string;
};

const MIDJOURNEY_CONTROLS = {
    midjourneyStylize: { min: 0, max: 1000, step: 1, defaultValue: 100 },
    midjourneyWeird: { min: 0, max: 3000, step: 1, defaultValue: 0 },
    midjourneyChaos: { min: 0, max: 100, step: 1, defaultValue: 0 },
    midjourneyImageWeight: { min: 0, max: 3, step: 0.1, defaultValue: 1 },
} as const;

export function getCanvasPromptMetrics(input: PromptMetricInput) {
    const sourcePrompt = input.prompt.trim();
    const policy = isConfiguredPolicy(input.policy) ? input.policy : undefined;
    const finalPrompt = policy
        ? buildMidjourneyImaginePrompt(sourcePrompt, input)
        : sourcePrompt;
    const byteCount = new TextEncoder().encode(finalPrompt).byteLength;
    const tone: CanvasPromptMetricTone = !policy
        ? "neutral"
        : normalizeMidjourneyPersonalization(input.parameters?.midjourneyPersonalization) === null || byteCount > policy.maxBytes
            ? "error"
            : byteCount >= policy.warningBytes
                ? "warning"
                : "neutral";
    return {
        characterCount: Array.from(finalPrompt).length,
        byteCount,
        tone,
        finalPrompt,
    };
}

export function buildCanvasNodeOutboundPrompt(input: {
    prompt: string;
    promptPrefix?: string;
    sourceText?: string;
    formatTextEdit?: (sourceText: string, prompt: string) => string;
}) {
    const sourceText = input.sourceText?.trim() || "";
    const prompt = input.prompt;
    if (sourceText && input.formatTextEdit) return input.formatTextEdit(sourceText, prompt).trim();
    return `${input.promptPrefix || ""}${prompt}`.trim();
}

function isConfiguredPolicy(policy: CanvasPromptTextPolicy | undefined): policy is CanvasPromptTextPolicy {
    return policy?.compiler === "duoyuan-midjourney-imagine-v1"
        && Number.isInteger(policy.warningBytes)
        && Number.isInteger(policy.maxBytes)
        && policy.warningBytes > 0
        && policy.maxBytes >= policy.warningBytes;
}

function buildMidjourneyImaginePrompt(sourcePrompt: string, input: PromptMetricInput) {
    const policy = input.policy as CanvasPromptTextPolicy;
    const version = normalizeVersion(policy.version);
    const parameters = input.parameters || {};
    const personalization = normalizeMidjourneyPersonalization(parameters.midjourneyPersonalization) || "";
    const personalizedPrompt = personalization
        ? sourcePrompt.replace(/(?:^|\s)--(?:p|personalize)(?=\s|$)(?:\s+(?!--)\S+)*/gi, " ") : sourcePrompt;
    const cleanPrompt = stripManagedMidjourneyParameters(personalizedPrompt, Boolean(version));
    const suffixes = [
        personalization ? `--p ${personalization}` : "",
        input.ratio ? `--ar ${input.ratio}` : "",
        `--s ${normalizeControlValue(parameters.midjourneyStylize, MIDJOURNEY_CONTROLS.midjourneyStylize)}`,
        `--w ${normalizeControlValue(parameters.midjourneyWeird, MIDJOURNEY_CONTROLS.midjourneyWeird)}`,
        `--c ${normalizeControlValue(parameters.midjourneyChaos, MIDJOURNEY_CONTROLS.midjourneyChaos)}`,
        Number(input.referenceImageCount) > 0
            ? `--iw ${normalizeControlValue(parameters.midjourneyImageWeight, MIDJOURNEY_CONTROLS.midjourneyImageWeight)}`
            : "",
        version
            ? version.startsWith("niji-")
                ? `--niji ${version.slice(5)}`
                : `--v ${version}`
            : "",
        String(input.resolutionLabel || "").trim().toUpperCase() === "2K" && supportsMidjourneyHd(version) ? "--hd" : "",
    ].filter(Boolean);
    return [cleanPrompt, ...suffixes].filter(Boolean).join(" ");
}

function stripManagedMidjourneyParameters(prompt: string, replaceVersion: boolean) {
    const withoutCommonParameters = prompt
        .replace(/(?:^|\s)--(?:ar|aspect|s|stylize|w|weird|c|chaos|iw)\s+(?:"[^"]*"|'[^']*'|\S+)/gi, " ")
        .replace(/(?:^|\s)--(?:fast|relax|turbo|hd|sd)(?=\s|$)/gi, " ");
    return (replaceVersion
        ? withoutCommonParameters.replace(/(?:^|\s)--(?:v|version|niji)\s+(?:"[^"]*"|'[^']*'|\S+)/gi, " ")
        : withoutCommonParameters)
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeControlValue(
    value: unknown,
    control: { min: number; max: number; step: number; defaultValue: number },
) {
    const numeric = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
    if (!Number.isFinite(numeric)) return control.defaultValue;
    const decimals = String(control.step).split(".")[1]?.length || 0;
    const stepped = Math.round(numeric / control.step) * control.step;
    const clamped = Math.min(control.max, Math.max(control.min, stepped));
    return Number(clamped.toFixed(decimals));
}

function supportsMidjourneyHd(version: string): boolean {
    if (!version) return false;
    if (version.startsWith("niji-")) {
        const major = Number.parseFloat(version.slice(5));
        return Number.isFinite(major) && major >= 8;
    }
    const major = Number.parseFloat(version);
    return Number.isFinite(major) && major >= 8;
}

function normalizeVersion(value: unknown) {
    const version = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
    if (/^\d+(?:\.\d+)?$/.test(version)) return version;
    const nijiMatch = /^niji[-_\s]*(\d+(?:\.\d+)?)$/i.exec(version);
    if (nijiMatch) return `niji-${nijiMatch[1]}`;
    return "";
}

export function normalizeMidjourneyPersonalization(value: unknown): string | null {
    if (value === undefined || value === null || value === "") return "";
    if (typeof value !== "string") return null;
    const code = value.trim().replace(/^--(?:p|personalize)\s+/i, "").trim().replace(/\s+/g, " ");
    return !code || /^[a-z0-9][a-z0-9_-]*(?: [a-z0-9][a-z0-9_-]*)*$/i.test(code) ? code : null;
}
