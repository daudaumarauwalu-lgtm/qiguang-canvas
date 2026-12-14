// Temporary, tab-local flight recorder. Never receives prompt text, node IDs,
// keyboard characters, clipboard data, URLs or account information.
const retentionMs = 60_000;
const capacity = 12_000; // 60 seconds of resize + measurement + input at 60 Hz.
type Entry = { at: number; session: number; event: string; values: number[] };
const entries: Array<Entry | undefined> = new Array(capacity);
let cursor = 0;
let count = 0;
let sequence = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

function expire() {
    expiryTimer = undefined;
    const cutoff = performance.now() - retentionMs;
    while (count) {
        const oldest = (cursor - count + capacity) % capacity;
        if (entries[oldest]!.at > cutoff) break;
        entries[oldest] = undefined;
        count--;
    }
    if (count) expiryTimer = setTimeout(expire, Math.max(1, entries[(cursor - count + capacity) % capacity]!.at - cutoff));
}

function record(session: number, event: string, values: number[] = []) {
    entries[cursor] = { at: performance.now(), session, event, values };
    cursor = (cursor + 1) % capacity;
    count = Math.min(count + 1, capacity);
    if (expiryTimer === undefined) expiryTimer = setTimeout(expire, retentionMs);
}

export function promptDiagnosticSnapshot() {
    const now = performance.now();
    const recent: Entry[] = [];
    for (let i = 0; i < count; i++) {
        const entry = entries[(cursor - count + i + capacity) % capacity];
        if (entry && entry.at >= now - retentionMs) recent.push({ ...entry, values: [...entry.values] });
    }
    return {
        version: 1, savedAt: new Date().toISOString(), retentionMs, capacity,
        timeOrigin: performance.timeOrigin, capturedAt: now,
        // Column names make the numeric-only records interpretable without DOM dumps.
        columns: {
            geometry: ["panelX", "panelY", "panelWidth", "panelHeight", "editorWidth", "editorHeight", "editorScrollHeight", "editorScrollTop", "contentScrollTop", "rangeHeight", "fontSize", "lineHeight", "focused", "composing", "viewportWidth", "viewportHeight", "visualScale", "devicePixelRatio"],
            measure: ["naturalHeight", "chromeHeight", "availableHeight"],
            resize: ["panelChanged", "editorChanged"],
            mutation: ["panelStyleChanged", "editorContentChanged"],
        },
        entries: recent,
    };
}

export function savePromptDiagnostics() {
    record(0, "save");
    const blob = new Blob([JSON.stringify(promptDiagnosticSnapshot())], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `提示词诊断-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    document.body.append(link);
    try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

const active = new WeakMap<HTMLElement, number>();
// Called with values already read by the existing sizing algorithm: no additional layout read.
export function recordPromptMeasurement(panel: HTMLElement | null, natural: number, chrome: number, height: number) {
    const session = panel && active.get(panel);
    if (session) record(session, "measure", [natural, chrome, height]);
}

export function observePromptDiagnostics(panel: HTMLElement) {
    const editor = panel.querySelector<HTMLElement>("[data-canvas-prompt-editor]");
    if (!editor) return () => {};
    const session = ++sequence;
    active.set(panel, session);
    let composing = false;
    let frame: number | undefined;
    let previous = "";
    record(session, "mount");
    const sample = () => {
        frame = undefined;
        const p = panel.getBoundingClientRect();
        const r = document.createRange();
        r.selectNodeContents(editor);
        const css = getComputedStyle(editor);
        const visual = window.visualViewport;
        const values = [p.x, p.y, p.width, p.height, editor.clientWidth, editor.clientHeight,
            editor.scrollHeight, editor.scrollTop, panel.querySelector("[data-canvas-prompt-content]")?.scrollTop ?? 0,
            r.getBoundingClientRect().height, parseFloat(css.fontSize), parseFloat(css.lineHeight) || 0,
            Number(document.activeElement === editor), Number(composing), visual?.width ?? innerWidth,
            visual?.height ?? innerHeight, visual?.scale ?? 1, devicePixelRatio];
        const signature = values.join(",");
        if (signature !== previous) { record(session, "geometry", values); previous = signature; }
    };
    const schedule = () => { if (frame === undefined) frame = requestAnimationFrame(sample); };
    const handle = (event: Event) => {
        if (event.type === "compositionstart") composing = true;
        if (event.type === "compositionend") composing = false;
        // Only fixed event names, never event.data / key / target markup.
        record(session, event.type);
        schedule();
    };
    const events = ["beforeinput", "input", "compositionstart", "compositionupdate", "compositionend", "focusin", "focusout", "scroll", "pointerdown"];
    for (const event of events) panel.addEventListener(event, handle, { capture: true, passive: true });
    const resize = new ResizeObserver(changes => {
        record(session, "resize", [Number(changes.some(e => e.target === panel)), Number(changes.some(e => e.target === editor))]);
        schedule();
    });
    resize.observe(panel);
    resize.observe(editor);
    const mutation = new MutationObserver(changes => {
        record(session, "mutation", [Number(changes.some(e => e.type === "attributes")), Number(changes.some(e => e.type !== "attributes"))]);
        schedule();
    });
    mutation.observe(editor, { childList: true, characterData: true, subtree: true });
    // Observe only panel styles for positioning changes; never inspect attribute values.
    mutation.observe(panel, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", handle, { passive: true });
    window.visualViewport?.addEventListener("resize", handle, { passive: true });
    schedule();
    return () => {
        record(session, "unmount");
        active.delete(panel);
        resize.disconnect(); mutation.disconnect();
        for (const event of events) panel.removeEventListener(event, handle, true);
        window.removeEventListener("resize", handle);
        window.visualViewport?.removeEventListener("resize", handle);
        if (frame !== undefined) cancelAnimationFrame(frame);
    };
}
