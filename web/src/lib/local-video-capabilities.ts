import { computeVideoSize, inferVideoRatio, parseVideoResolution, videoRatioOptions } from "@/lib/media-size";
import type { ChannelVideoMode } from "@/lib/channel-config-manifest";
import { findChannelModel, modelOptionName, type AiConfig } from "@/stores/use-config-store";

export type LocalVideoCapabilities = {
    modes: ChannelVideoMode[];
    supportsVideoEdit: boolean;
    resolutions: string[];
    videoEditResolutions: string[];
    aspectRatios?: string[];
    minSeconds?: number;
    maxSeconds?: number;
    supportsVideoReferences?: boolean;
    supportsAdaptiveRatio: boolean;
    videoEditLocksAdaptiveRatio: boolean;
    videoEditLocksAdaptiveResolution: boolean;
    supportsAudio: boolean;
    maxImages?: number;
};

const RESOLUTION_ORDER = ["480", "720", "1080", "4k"] as const;
const RESOLUTION_RANK = new Map<string, number>(RESOLUTION_ORDER.map((r, i) => [r, i]));

export function normalizeResolutionToken(raw: string | undefined): string {
    const lower = String(raw || "").trim().toLowerCase();
    if (!lower) return "";
    if (lower === "adaptive" || lower === "自适应") return "adaptive";
    if (lower === "auto") return "auto";
    if (lower === "low") return "480";
    if (lower === "medium" || lower === "high") return "720";
    if (lower === "4k" || lower === "2160" || lower === "2160p") return "4k";
    const stripped = lower.replace(/p$/i, "");
    return /^\d+$/.test(stripped) && Number(stripped) > 0 ? stripped : "";
}

function sortResolutions(values: Iterable<string>): string[] {
    const unique = [...new Set([...values].map((v) => normalizeResolutionToken(v)).filter((v) => v && v !== "auto"))];
    return unique.sort((a, b) => (RESOLUTION_RANK.get(a) ?? 99) - (RESOLUTION_RANK.get(b) ?? 99));
}

const STANDARD_RATIO_OPTIONS = videoRatioOptions
    .filter((item) => item.value !== "auto")
    .map((item) => ({ value: item.value, label: item.value }));

const DEDICATED_VIDEO_EDIT_RE = /(?:video[-_]?edit|\bvace\b|\baleph\b|kling[-_]?o1)/i;

export function resolveLocalVideoCapabilities(
    config: Pick<AiConfig, "channels" | "model" | "videoModel"> | undefined,
    modelValue?: string,
): LocalVideoCapabilities {
    const target = (modelValue || config?.model || config?.videoModel || "").trim();
    const entry = config && target ? findChannelModel(config as AiConfig, target) : null;
    const rawName = (entry?.model.name || modelOptionName(target)).trim().toLowerCase();
    const explicit = entry?.model.videoCapabilities;
    const description = String(entry?.model.description || "");
    const priceKeys = entry?.model.pricing?.resolutionPrices
        ? sortResolutions(Object.keys(entry.model.pricing.resolutionPrices))
        : [];

    let resolutions: string[] = ["480", "720", "1080", "4k"];
    let supportsAdaptiveRatio = true;
    let supportsVideoEdit = false;
    let videoEditResolutions: string[] = [];
    let videoEditLocksAdaptiveRatio = false;
    let videoEditLocksAdaptiveResolution = false;
    let supportsAudio = true;
    let maxImages: number | undefined;
    let aspectRatios: string[] | undefined;
    let minSeconds: number | undefined;
    let maxSeconds: number | undefined;
    let supportsVideoReferences: boolean | undefined;
    let defaultModes: ChannelVideoMode[] | null = null;

    if (
        rawName === "seedance2.5-a" ||
        rawName === "seedance2.0-a" ||
        rawName === "seedance-2.5" ||
        rawName === "seedance-2.5-pack" ||
        rawName === "seedance-2.0" ||
        rawName === "seedance-2.0-pack"
    ) {
        resolutions = ["480", "720", "1080", "4k"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = true;
        videoEditResolutions = ["480", "720"];
        videoEditLocksAdaptiveRatio = true;
        defaultModes = ["frames", "reference", "video_edit"];
    } else if (rawName === "seedance2.6" || rawName === "seedance2.6-a" || rawName === "seedance-2.6") {
        resolutions = ["720", "1080", "4k"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = true;
        videoEditResolutions = ["720"];
        videoEditLocksAdaptiveRatio = true;
        defaultModes = ["frames", "reference", "video_edit"];
    } else if (rawName === "seedance2.6-flash" || rawName === "seedance2.6-flash-a" || rawName === "seedance-2.6-flash") {
        resolutions = ["720", "1080"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = true;
        videoEditResolutions = ["720"];
        videoEditLocksAdaptiveRatio = false;
        defaultModes = ["reference", "video_edit"];
    } else if (
        rawName === "seedance-2.6-pack" ||
        rawName === "seedance-2.6-plus-pack" ||
        rawName === "seedance-2.6-flash-pack" ||
        rawName === "seedance-2.5-plus-pack"
    ) {
        resolutions = ["720"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = true;
        videoEditResolutions = ["720"];
        videoEditLocksAdaptiveRatio = true;
        defaultModes = ["frames", "reference", "video_edit"];
    } else if (
        rawName === "seedance2.5-flash-a" ||
        rawName === "seedance2.0-fast-a" ||
        rawName === "seedance2.0-mini-a" ||
        rawName === "seedance-2.5-flash" ||
        rawName === "seedance-2.5-flash-pack" ||
        rawName === "seedance-2.0-fast" ||
        rawName === "seedance-2.0-fast-pack" ||
        rawName === "seedance-2.0-mini"
    ) {
        resolutions = ["480", "720"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = true;
        videoEditResolutions = ["480", "720"];
        videoEditLocksAdaptiveRatio = false;
        defaultModes = ["reference", "video_edit"];
    } else if (rawName.startsWith("happywan")) {
        resolutions = ["480", "720", "1080"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = false;
        defaultModes = ["reference"];
    } else if (rawName === "muse-video-2.0" || rawName === "muse-video-2.0-edit" || rawName === "muse-video-2.0-extend" || rawName === "muse") {
        resolutions = ["720"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = true;
        videoEditResolutions = ["720"];
        videoEditLocksAdaptiveRatio = false;
        supportsAudio = false;
        defaultModes = ["frames", "reference", "video_edit"];
    } else if (rawName === "kling-4.5-1080") {
        resolutions = ["1080"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = false;
        supportsAudio = false;
        maxImages = 2;
        defaultModes = ["frames"];
    } else if (rawName === "kling-4.5-480" || rawName === "kling-4.5-preview") {
        resolutions = ["480"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = false;
        supportsAudio = false;
        maxImages = 2;
        defaultModes = ["frames"];
    } else if (rawName === "kling-4.5-pack") {
        resolutions = priceKeys.length ? priceKeys : ["480", "1080"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = false;
        supportsAudio = false;
        maxImages = 2;
        defaultModes = ["frames"];
    } else if (rawName.startsWith("kling-4.5")) {
        resolutions = priceKeys.length ? priceKeys : ["480", "1080"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = false;
        supportsAudio = false;
        defaultModes = rawName.includes("preview") ? ["frames"] : ["frames", "reference"];
        if (rawName.includes("preview")) maxImages = 2;
    } else if (DEDICATED_VIDEO_EDIT_RE.test(rawName)) {
        resolutions = priceKeys.length ? priceKeys : ["480", "720", "1080"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = true;
        videoEditResolutions = [...resolutions];
        videoEditLocksAdaptiveRatio = true;
    } else if (priceKeys.length) {
        resolutions = priceKeys;
    }

    if (priceKeys.length && !explicit?.resolutions && !rawName.startsWith("seedance") && !rawName.startsWith("happywan")) {
        resolutions = priceKeys;
    }

    if (explicit?.supportsVideoEdit === undefined && !supportsVideoEdit && description) {
        const mentionsEdit = /(?:视频编辑|video\s*edit)/i.test(description);
        const explicitlyUnsupported = /(?:不支持视频编辑|不含视频编辑)/i.test(description);
        if (mentionsEdit && !explicitlyUnsupported) {
            supportsVideoEdit = true;
            videoEditLocksAdaptiveRatio = supportsAdaptiveRatio;
        }
    }

    if (description && /(?:1080p\s*\/\s*4k|1080p|4k).*不支持.*(?:编辑|延长)/i.test(description) && !explicit?.videoEditResolutions) {
        const filtered = resolutions.filter((r) => r === "480" || r === "720");
        if (filtered.length) videoEditResolutions = filtered;
    }

    if (explicit) {
        if (explicit.resolutions?.length) {
            const sorted = sortResolutions(explicit.resolutions);
            if (sorted.length) resolutions = sorted;
        }
        if (explicit.supportsAdaptiveRatio !== undefined) supportsAdaptiveRatio = explicit.supportsAdaptiveRatio;
        if (explicit.supportsVideoEdit !== undefined) supportsVideoEdit = explicit.supportsVideoEdit;
        if (explicit.videoEditResolutions?.length) {
            const sorted = sortResolutions(explicit.videoEditResolutions);
            if (sorted.length) videoEditResolutions = sorted;
        }
        if (explicit.videoEditLocksAdaptiveRatio !== undefined) videoEditLocksAdaptiveRatio = explicit.videoEditLocksAdaptiveRatio;
        if (explicit.videoEditLocksAdaptiveResolution !== undefined) videoEditLocksAdaptiveResolution = explicit.videoEditLocksAdaptiveResolution;
        if (explicit.supportsAudio !== undefined) supportsAudio = explicit.supportsAudio;
        if (explicit.maxImages !== undefined && explicit.maxImages > 0) maxImages = Math.floor(explicit.maxImages);
        if (explicit.aspectRatios?.length) aspectRatios = [...new Set(explicit.aspectRatios.map((a) => String(a || "").trim().toLowerCase()).filter(Boolean))];
        if (explicit.minSeconds !== undefined && explicit.minSeconds > 0) minSeconds = Math.floor(explicit.minSeconds);
        if (explicit.maxSeconds !== undefined && explicit.maxSeconds > 0) maxSeconds = Math.floor(explicit.maxSeconds);
        if (explicit.supportsVideoReferences !== undefined) supportsVideoReferences = explicit.supportsVideoReferences;
        if (explicit.modes?.includes("video_edit")) supportsVideoEdit = true;
    }

    if (supportsVideoEdit && !videoEditResolutions.length) {
        videoEditResolutions = videoEditLocksAdaptiveResolution ? ["adaptive"] : [...resolutions];
    }
    if (explicit?.videoEditLocksAdaptiveRatio === undefined && !supportsAdaptiveRatio) {
        videoEditLocksAdaptiveRatio = false;
    }

    const baseModes: ChannelVideoMode[] = explicit?.modes?.length
        ? [...explicit.modes]
        : defaultModes
          ? [...defaultModes]
          : supportsVideoEdit
            ? ["frames", "reference", "video_edit"]
            : ["frames", "reference"];

    if (supportsVideoEdit && !baseModes.includes("video_edit") && !explicit?.modes?.length) {
        baseModes.push("video_edit");
    }
    if (!supportsVideoEdit) {
        const filtered = baseModes.filter((m) => m !== "video_edit");
        if (filtered.length) {
            baseModes.length = 0;
            baseModes.push(...filtered);
        }
    }

    return {
        modes: baseModes,
        supportsVideoEdit,
        resolutions,
        videoEditResolutions,
        ...(aspectRatios?.length ? { aspectRatios } : {}),
        ...(minSeconds !== undefined ? { minSeconds } : {}),
        ...(maxSeconds !== undefined ? { maxSeconds } : {}),
        ...(supportsVideoReferences !== undefined ? { supportsVideoReferences } : {}),
        supportsAdaptiveRatio,
        videoEditLocksAdaptiveRatio,
        videoEditLocksAdaptiveResolution,
        supportsAudio,
        ...(maxImages !== undefined ? { maxImages } : {}),
    };
}

export function clampResolutionToAllowed(rawResolution: string | undefined, allowed: readonly string[]): string {
    if (!allowed.length) return "720";
    if (allowed.length === 1) return allowed[0];
    const token = normalizeResolutionToken(rawResolution);
    if (token && token !== "auto" && token !== "adaptive" && allowed.includes(token)) {
        return token;
    }
    if (token === "adaptive" && allowed.includes("adaptive")) return "adaptive";
    const parsedNum = Number(parseVideoResolution(rawResolution));
    const currentRank = RESOLUTION_RANK.get(token) ?? (parsedNum >= 2160 ? 3 : parsedNum >= 1080 ? 2 : parsedNum <= 480 ? 0 : 1);
    let best = allowed[0];
    let bestDist = Infinity;
    for (const candidate of allowed) {
        const rank = RESOLUTION_RANK.get(candidate) ?? 1;
        // Prefer clamping down (e.g. 4k/1080 -> 720) when target is higher than max allowed
        const dist = rank <= currentRank ? currentRank - rank : (rank - currentRank) + 10;
        if (dist < bestDist) {
            bestDist = dist;
            best = candidate;
        }
    }
    return best;
}

export type EffectiveLocalVideoParams = {
    caps: LocalVideoCapabilities;
    videoMode: ChannelVideoMode;
    allowedResolutions: string[];
    resolutionLockedAdaptive: boolean;
    resolution: string;
    ratioLockedAdaptive: boolean;
    ratioOptions: Array<{ value: string; label: string }>;
    selectedRatio: string;
    needsRepairPatch: Partial<Pick<AiConfig, "videoMode" | "vquality" | "videoAspectRatio" | "size">>;
};

export function resolveEffectiveLocalVideoParams(
    config: Pick<AiConfig, "channels" | "model" | "videoModel" | "videoMode" | "vquality" | "videoAspectRatio" | "size">,
    modelValue?: string,
    context: { hasVideoInput?: boolean } = {},
): EffectiveLocalVideoParams {
    const caps = resolveLocalVideoCapabilities(config, modelValue);
    const rawMode = config.videoMode === "reference" ? "reference" : config.videoMode === "video_edit" ? "video_edit" : "frames";
    const modeAllowed = caps.modes.includes(rawMode) && (rawMode !== "video_edit" || caps.supportsVideoEdit);
    const fallbackMode: ChannelVideoMode = context.hasVideoInput && caps.modes.includes("reference")
        ? "reference"
        : caps.modes[0] || "frames";
    const videoMode: ChannelVideoMode = modeAllowed ? rawMode : fallbackMode;

    const needsRepairPatch: EffectiveLocalVideoParams["needsRepairPatch"] = {};
    if (videoMode !== rawMode) {
        needsRepairPatch.videoMode = videoMode;
    }

    const isEditMode = videoMode === "video_edit";
    const resolutionLockedAdaptive = isEditMode && caps.videoEditLocksAdaptiveResolution;
    const allowedResolutions = resolutionLockedAdaptive
        ? ["adaptive"]
        : isEditMode && caps.videoEditResolutions.length
          ? caps.videoEditResolutions
          : caps.resolutions;

    const rawResToken = normalizeResolutionToken(config.vquality);
    let resolution: string;
    if (resolutionLockedAdaptive) {
        resolution = "adaptive";
        if (rawResToken !== "adaptive") {
            needsRepairPatch.vquality = "adaptive";
        }
    } else {
        const resValid = Boolean(rawResToken && rawResToken !== "auto" && rawResToken !== "adaptive" && allowedResolutions.includes(rawResToken));
        resolution = resValid ? rawResToken : clampResolutionToAllowed(config.vquality || "720", allowedResolutions);
        if (!resValid && (rawResToken !== "" || !allowedResolutions.includes("720"))) {
            needsRepairPatch.vquality = resolution;
        }
    }

    const ratioLockedAdaptive = isEditMode && caps.videoEditLocksAdaptiveRatio;
    const explicitFixedRatios = caps.aspectRatios?.filter((a) => a !== "adaptive" && a !== "auto");
    const filteredStandardRatios = explicitFixedRatios?.length
        ? STANDARD_RATIO_OPTIONS.filter((opt) => explicitFixedRatios.includes(opt.value.toLowerCase()))
        : STANDARD_RATIO_OPTIONS;
    const safeFixedRatios = filteredStandardRatios.length ? filteredStandardRatios : STANDARD_RATIO_OPTIONS;
    const allowedFixedValues = safeFixedRatios.map((opt) => opt.value);
    const defaultFixedRatio = allowedFixedValues.includes("16:9") ? "16:9" : (allowedFixedValues[0] || "16:9");
    const allowAdaptiveRatioOption = caps.supportsAdaptiveRatio || ratioLockedAdaptive;
    const ratioOptions = ratioLockedAdaptive
        ? [{ value: "adaptive", label: "自适应" }]
        : allowAdaptiveRatioOption
          ? [{ value: "adaptive", label: "自适应" }, ...safeFixedRatios]
          : [...safeFixedRatios];

    const rawRatioAttr = String(config.videoAspectRatio || "").trim();
    const rawSizeAttr = String(config.size || "").trim();
    let selectedRatio: string;

    if (ratioLockedAdaptive) {
        selectedRatio = "adaptive";
        if (rawRatioAttr !== "adaptive") needsRepairPatch.videoAspectRatio = "adaptive";
        if (rawSizeAttr !== "auto") needsRepairPatch.size = "auto";
    } else if (rawRatioAttr === "adaptive" || (!rawRatioAttr && rawSizeAttr === "auto")) {
        if (allowAdaptiveRatioOption) {
            selectedRatio = "adaptive";
        } else {
            selectedRatio = defaultFixedRatio;
            if (rawRatioAttr === "adaptive") needsRepairPatch.videoAspectRatio = selectedRatio;
            needsRepairPatch.size = resolution === "adaptive" ? "auto" : computeVideoSize(resolution, selectedRatio);
        }
    } else {
        const inferred = inferVideoRatio(rawRatioAttr && rawRatioAttr !== "auto" ? rawRatioAttr : rawSizeAttr || "16:9");
        if (inferred === "auto" || !allowedFixedValues.includes(inferred as (typeof allowedFixedValues)[number])) {
            selectedRatio = defaultFixedRatio;
            if (rawRatioAttr !== selectedRatio) needsRepairPatch.videoAspectRatio = selectedRatio;
            needsRepairPatch.size = resolution === "adaptive" ? "auto" : computeVideoSize(resolution, selectedRatio);
        } else {
            selectedRatio = inferred;
        }
    }

    if (needsRepairPatch.vquality && !needsRepairPatch.size && selectedRatio !== "adaptive") {
        needsRepairPatch.size = resolution === "adaptive" ? "auto" : computeVideoSize(resolution, selectedRatio);
    }

    return {
        caps,
        videoMode,
        allowedResolutions,
        resolutionLockedAdaptive,
        resolution,
        ratioLockedAdaptive,
        ratioOptions,
        selectedRatio,
        needsRepairPatch,
    };
}
