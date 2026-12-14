/** Preserve pixels for PNG/transparent sources; avoid expanding photographic JPEGs to PNG.
 * A bounded quality search runs only on explicit export, never during drawing.
 */
export async function encodeAnnotation(
    source: Blob | undefined,
    encode: (type: string, quality?: number) => Promise<Blob>,
    check: () => void,
): Promise<Blob> {
    const type = source?.type === 'image/jpeg' ? 'image/jpeg' : source?.type === 'image/webp' ? 'image/webp' : 'image/png';
    check();
    let best = await encode(type, type === 'image/png' ? undefined : .94);
    check();
    if (type === 'image/png' || !source?.size) return best;
    // 20% headroom permits new marks without chasing exact bytes and damaging fine text.
    for (const quality of [.88, .82]) {
        if (best.size <= source.size * 1.2) break;
        const candidate = await encode(type, quality);
        check();
        if (candidate.size < best.size) best = candidate;
    }
    return best;
}
