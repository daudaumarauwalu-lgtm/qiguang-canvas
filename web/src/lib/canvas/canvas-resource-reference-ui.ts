const MAX_REFERENCE_TITLE_WIDTH = 12;

export function referenceShortcutIndex(key: string, visibleReferenceCount: number) {
    if (!/^[1-9]$/.test(key)) return null;
    const index = Number(key) - 1;
    return index < visibleReferenceCount ? index : null;
}

// Chinese characters and other full-width glyphs take roughly two Latin character widths in the inline chip.
export function referenceChipTitle(title: string | undefined, fallback: string) {
    const source = title?.trim() || fallback;
    let width = 0;
    let result = "";
    for (const character of source) {
        const characterWidth = isFullWidth(character) ? 2 : 1;
        if (width + characterWidth > MAX_REFERENCE_TITLE_WIDTH) break;
        result += character;
        width += characterWidth;
    }
    return result;
}

export function referenceLabelIndex(label: string | undefined) {
    const match = label?.match(/(\d+)\s*$/u);
    return match?.[1];
}

export function compactReferenceDuration(durationMs: number | undefined) {
    if (!Number.isFinite(durationMs) || !durationMs || durationMs <= 0) return undefined;
    const tenths = Math.max(1, Math.round(durationMs / 100));
    if (tenths < 600) return `${tenths / 10}s`;
    const seconds = Math.round(durationMs / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function isFullWidth(character: string) {
    const code = character.codePointAt(0) || 0;
    return code >= 0x1100 && (code <= 0x115f || code === 0x2329 || code === 0x232a || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe19) || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6));
}
