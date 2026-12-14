import type { CanvasPromptDocument, CanvasPromptPart } from "@/types/canvas-prompt";
import type { CanvasResourceKind, CanvasResourceReference } from "./canvas-resource-references";

export type CanvasPromptReferenceMatch = {
    start: number;
    end: number;
    nodeId: string;
    label: string;
};

export type CanvasPromptRecognitionOptions = {
    smartAliases?: boolean;
    deferTrailingSmartReference?: boolean;
};

const CHINESE_DIGIT = "零〇一二两三四五六七八九";
const CHINESE_NUMERAL = `${CHINESE_DIGIT}十百千万`;
const NUMERAL_CONTINUATION = new RegExp(`^[0-9${CHINESE_NUMERAL}]`);
const NUMERAL_SUFFIX = new RegExp(`[0-9${CHINESE_NUMERAL}]$`);
const SMART_REFERENCE = new RegExp(`^(参考视频|参考音频|参考文本|图片|视频|音频|文本|文字|图)\\s*([0-9]+|[${CHINESE_NUMERAL}]+)`);

export function createCanvasPromptDocument(value = ""): CanvasPromptDocument {
    return { version: 1, parts: value ? [{ type: "text", text: value }] : [] };
}

export function projectCanvasPromptDocument(document: CanvasPromptDocument): string {
    return document.parts.map((part) => part.type === "reference" ? part.label : part.text).join("");
}

export function normalizeCanvasPromptDocument(document: CanvasPromptDocument): CanvasPromptDocument {
    const parts: CanvasPromptPart[] = [];
    for (const part of document.parts) {
        if (part.type === "snippet") {
            parts.push({ ...part });
            continue;
        }
        if (part.type === "reference") {
            if (part.nodeId && part.label) parts.push({ type: "reference", nodeId: part.nodeId, label: part.label });
            continue;
        }
        if (!part.text) continue;
        const literal = part.literal === true;
        const previous = parts.at(-1);
        if (previous?.type === "text" && Boolean(previous.literal) === literal) previous.text += part.text;
        else parts.push(literal ? { type: "text", text: part.text, literal: true } : { type: "text", text: part.text });
    }
    return { version: 1, parts };
}

export function removeCanvasPromptReferences(document: CanvasPromptDocument, nodeIds: ReadonlySet<string>): CanvasPromptDocument {
    if (!document.parts.some((part) => part.type === "reference" && nodeIds.has(part.nodeId))) return document;
    return normalizeCanvasPromptDocument({
        version: 1,
        parts: document.parts.filter((part) => part.type !== "reference" || !nodeIds.has(part.nodeId)),
    });
}

export function replaceCanvasPromptReference(
    document: CanvasPromptDocument,
    partIndex: number,
    replacement: Pick<CanvasResourceReference, "nodeId" | "label">,
): CanvasPromptDocument {
    const source = document.parts[partIndex];
    if (source?.type !== "reference" || source.nodeId === replacement.nodeId) return document;
    return normalizeCanvasPromptDocument({
        version: 1,
        parts: document.parts.map((part, index) => index === partIndex
            ? { type: "reference", nodeId: replacement.nodeId, label: replacement.label }
            : part),
    });
}

export function recognizeCanvasPromptReferences(
    document: CanvasPromptDocument,
    references: CanvasResourceReference[],
    options: CanvasPromptRecognitionOptions = {},
): CanvasPromptDocument {
    const activeReferences = references.filter((reference) => reference.active);
    const parts = document.parts.flatMap((part): CanvasPromptPart[] => {
        if (part.type !== "text" || part.literal || !part.text) return [part];
        const matches = findCanvasPromptReferenceMatches(part.text, activeReferences, options);
        if (!matches.length) return [part];
        const recognized: CanvasPromptPart[] = [];
        let cursor = 0;
        for (const match of matches) {
            if (match.start > cursor) recognized.push({ type: "text", text: part.text.slice(cursor, match.start) });
            recognized.push({ type: "reference", nodeId: match.nodeId, label: match.label });
            cursor = match.end;
        }
        if (cursor < part.text.length) recognized.push({ type: "text", text: part.text.slice(cursor) });
        return recognized;
    });
    return normalizeCanvasPromptDocument({ version: 1, parts });
}

export function findCanvasPromptReferenceMatches(
    text: string,
    references: CanvasResourceReference[],
    options: CanvasPromptRecognitionOptions = {},
): CanvasPromptReferenceMatch[] {
    const activeReferences = references.filter((reference) => reference.active);
    if (!text || !activeReferences.length) return [];
    const referencesByKind = groupReferencesByKind(activeReferences);
    if (options.smartAliases === false) return [];
    const exactLabels = activeReferences
        .filter((reference) => reference.label)
        .sort((left, right) => right.label.length - left.label.length);
    const matches: CanvasPromptReferenceMatch[] = [];
    let cursor = 0;
    while (cursor < text.length) {
        const remaining = text.slice(cursor);
        const smart = matchSmartReference(remaining, referencesByKind);
        const exact = matchExactReference(remaining, exactLabels);
        const match = chooseLongerMatch(smart, exact);
        if (!match) {
            cursor += 1;
            continue;
        }
        const end = cursor + match.length;
        if (options.deferTrailingSmartReference && end === text.length && NUMERAL_SUFFIX.test(remaining.slice(0, match.length))) break;
        matches.push({ start: cursor, end, nodeId: match.reference.nodeId, label: remaining.slice(0, match.length) });
        cursor += match.length;
    }
    return matches;
}

export function canvasPromptDocumentsEqual(left: CanvasPromptDocument, right: CanvasPromptDocument) {
    const a = normalizeCanvasPromptDocument(left).parts;
    const b = normalizeCanvasPromptDocument(right).parts;
    return a.length === b.length && a.every((part, index) => {
        const other = b[index];
        if (part.type !== other?.type) return false;
        if (part.type === "reference" && other.type === "reference") return part.nodeId === other.nodeId && part.label === other.label;
        if (part.type === "snippet" && other.type === "snippet") return part.id === other.id && part.title === other.title && part.text === other.text && part.originalText === other.originalText;
        return part.type === "text" && other.type === "text" && part.text === other.text && Boolean(part.literal) === Boolean(other.literal);
    });
}

export function invalidateStaleCanvasPromptDocuments<T extends Record<string, unknown>>(
    patch: T,
): T & { promptDocument?: CanvasPromptDocument; composerDocument?: CanvasPromptDocument } {
    const clearsPromptDocument = Object.hasOwn(patch, "prompt") && !Object.hasOwn(patch, "promptDocument");
    const clearsComposerDocument = Object.hasOwn(patch, "composerContent") && !Object.hasOwn(patch, "composerDocument");
    if (!clearsPromptDocument && !clearsComposerDocument) return patch;
    return {
        ...patch,
        ...(clearsPromptDocument ? { promptDocument: undefined } : {}),
        ...(clearsComposerDocument ? { composerDocument: undefined } : {}),
    };
}

function groupReferencesByKind(references: CanvasResourceReference[]) {
    const groups: Record<CanvasResourceKind, CanvasResourceReference[]> = { image: [], video: [], audio: [], text: [] };
    references.forEach((reference) => groups[reference.kind].push(reference));
    return groups;
}

function matchSmartReference(remaining: string, referencesByKind: Record<CanvasResourceKind, CanvasResourceReference[]>) {
    const match = SMART_REFERENCE.exec(remaining);
    if (!match) return null;
    const kind = smartPrefixKind(match[1]);
    const ordinal = parseReferenceOrdinal(match[2]);
    const reference = ordinal === null ? undefined : referencesByKind[kind][ordinal - 1];
    return reference ? { length: match[0].length, reference } : null;
}

function matchExactReference(remaining: string, references: CanvasResourceReference[]) {
    for (const reference of references) {
        if (!remaining.startsWith(reference.label)) continue;
        const nextCharacter = remaining[reference.label.length] || "";
        if (NUMERAL_SUFFIX.test(reference.label) && NUMERAL_CONTINUATION.test(nextCharacter)) continue;
        return { length: reference.label.length, reference };
    }
    return null;
}

function chooseLongerMatch<T extends { length: number }>(left: T | null, right: T | null): T | null {
    if (!left) return right;
    if (!right) return left;
    return left.length >= right.length ? left : right;
}

function smartPrefixKind(prefix: string): CanvasResourceKind {
    if (prefix.includes("视频")) return "video";
    if (prefix.includes("音频")) return "audio";
    if (prefix.includes("文本") || prefix === "文字") return "text";
    return "image";
}

function parseReferenceOrdinal(value: string): number | null {
    if (/^[0-9]+$/.test(value)) {
        const ordinal = Number(value);
        return Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : null;
    }
    if (!/[十百千万]/.test(value)) {
        const digits = Array.from(value, (character) => {
            if (character === "零" || character === "〇") return 0;
            if (character === "两") return 2;
            const index = "一二三四五六七八九".indexOf(character);
            return index < 0 ? null : index + 1;
        });
        if (digits.some((digit) => digit === null)) return null;
        const ordinal = Number(digits.join(""));
        return Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : null;
    }
    let section = 0;
    let number = 0;
    let total = 0;
    let sawValue = false;
    const digitValue = (character: string) => {
        const index = "一二三四五六七八九".indexOf(character);
        if (character === "零" || character === "〇") return 0;
        if (character === "两") return 2;
        return index < 0 ? null : index + 1;
    };
    for (const character of value) {
        const digit = digitValue(character);
        if (digit !== null) {
            number = digit;
            sawValue = true;
            continue;
        }
        const unit = character === "十" ? 10 : character === "百" ? 100 : character === "千" ? 1000 : character === "万" ? 10000 : 0;
        if (!unit) return null;
        sawValue = true;
        if (unit === 10000) {
            section = (section + number) * unit;
            total += section;
            section = 0;
        } else {
            section += (number || 1) * unit;
        }
        number = 0;
    }
    const ordinal = total + section + number;
    return sawValue && ordinal > 0 ? ordinal : null;
}
