import { appPopupLayer } from "@/lib/app-layers";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, CSSProperties, KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    canvasPromptDocumentsEqual,
    createCanvasPromptDocument,
    findCanvasPromptReferenceMatches,
    normalizeCanvasPromptDocument,
    projectCanvasPromptDocument,
    recognizeCanvasPromptReferences,
    replaceCanvasPromptReference,
} from "@/lib/canvas/canvas-prompt-document";
import { isImeComposing } from "@/lib/keyboard-event";
import { referenceChipTitle } from "@/lib/canvas/canvas-resource-reference-ui";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasPromptDocument, CanvasPromptEdit, CanvasPromptPart } from "@/types/canvas-prompt";
import { CanvasReferenceImagePreview } from "./canvas-reference-image-preview";
import { CanvasResourceMentionMenu, type CanvasResourceMentionAnchorSource } from "./canvas-resource-mention-menu";
import { bindCanvasPromptAtomicSelection, mapCanvasPromptCaret, readCanvasPromptCaret, restoreCanvasPromptCaret, type CanvasPromptCaret } from "./canvas-prompt-selection";
import { useCanvasReferenceUrls } from "./use-canvas-reference-urls";
import { nanoid } from "nanoid";
import { useCanvasPromptLibrary } from "./canvas-prompt-library-context";
import { activePromptMention, promptDomOffset, promptDomRange, readPromptDom, readSnippetNode, serializePromptEditor } from "./canvas-prompt-dom";
import { CanvasPromptSnippetEditor, createSnippetNode, updateSnippetNode } from "./canvas-prompt-snippet";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import type { PromptLibraryItem } from "@/services/api/prompt-library";
import type { CanvasPromptSnippet } from "@/types/canvas-prompt";
import { MAX_CANVAS_CLOUD_TEXT_BYTES } from "@/types/canvas-cloud";
import { isCanvasClipboardNodePacket } from "@/pages/canvas/canvas-clipboard";
import { isImportableCanvasMediaFile } from "@/lib/canvas/canvas-generation-helpers";
export { serializeCanvasPromptNodes } from "./canvas-prompt-dom";

export type CanvasPromptHistoryStepResult = {
    stepped: boolean;
    targetDocument?: CanvasPromptDocument;
};

type Props = {
    mediaScope: string;
    value: string;
    document?: CanvasPromptDocument;
    references: CanvasResourceReference[];
    getMentionCandidates?: () => CanvasResourceReference[];
    touch?: boolean;
    smartReferences?: boolean;
    onChange: (value: string, document?: CanvasPromptDocument) => void;
    onDiscreteChange?: (value: string, document?: CanvasPromptDocument) => void;
    onReferenceSelect?: (reference: CanvasResourceReference, value: string, document: CanvasPromptDocument) => boolean;
    onReferenceReplace?: (
        replacementNodeId: string,
        preparePrompt: (reference: CanvasResourceReference, references: CanvasResourceReference[]) => (() => void) | null,
    ) => boolean;
    onEditBoundary?: () => void;
    onPasteFiles?: (files: File[]) => void | Promise<void>;
    onEscape?: () => boolean;
    onHistoryStep?: (direction: "undo" | "redo") => CanvasPromptHistoryStepResult;
    className?: string;
    style?: CSSProperties;
    placeholder?: string;
};

type ResourcePickerState =
    | { mode: "insert"; query: string; anchor: CanvasResourceMentionAnchorSource; candidates: CanvasResourceReference[] }
    | { mode: "replace"; query: string; anchor: CanvasResourceMentionAnchorSource; candidates: CanvasResourceReference[]; sourceNodeId: string; chip: HTMLElement; partIndex: number; document: CanvasPromptDocument };

export type CanvasPromptChipInputHandle = {
    insertReference: (reference: CanvasResourceReference) => void;
    commit: (finishEditing?: boolean) => CanvasPromptEdit | null;
    focus?: () => void;
};

type ImageHoverPreview = {
    url: string;
    rect: DOMRect;
    layer: number;
};

type PromptFocusTransaction = {
    startDocument: CanvasPromptDocument;
    startCaret: CanvasPromptCaret | null;
    currentDocument: CanvasPromptDocument;
    latestDocument?: CanvasPromptDocument;
    latestCaret?: CanvasPromptCaret | null;
    affinity: CanvasPromptCaret["affinity"];
    afterHistoryStep: boolean;
};

type PendingHistoryCaret = {
    sourceDocument: CanvasPromptDocument;
    targetDocument: CanvasPromptDocument;
    caret: CanvasPromptCaret;
};

type SavedPromptSelection = {
    sourceDocument: CanvasPromptDocument;
    start: CanvasPromptCaret;
    end: CanvasPromptCaret;
};

// Prompt-panel contentEditable input: @ references embed thumbnail chips instead of plain label text.
// Serialization converts chips back to reference labels so the generated value matches the former textarea semantics.
export const CanvasPromptChipInput = forwardRef<CanvasPromptChipInputHandle, Props>(function CanvasPromptChipInput({
    mediaScope,
    value,
    document: suppliedDocument,
    references,
    getMentionCandidates,
    touch = false,
    smartReferences = true,
    onChange,
    onDiscreteChange,
    onReferenceSelect,
    onReferenceReplace,
    onEditBoundary,
    onPasteFiles,
    onEscape,
    onHistoryStep,
    className,
    style,
    placeholder,
}, forwardedRef) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const editorRef = useRef<HTMLDivElement>(null);
    const registerTarget = useCanvasPromptLibrary()?.registerTarget;
    const snippetDisplay = useCanvasPreferencesStore(state => state.promptSnippetDisplay);
    const snippetDisplayRef = useRef(snippetDisplay); snippetDisplayRef.current = snippetDisplay;
    const appliedSnippetDisplay = useRef(snippetDisplay);
    const savedSelectionRef = useRef<SavedPromptSelection | null>(null);
    const [snippetEditor, setSnippetEditor] = useState<{ snippet: CanvasPromptSnippet; anchor: HTMLElement } | null>(null);
    const snippetEditorRef = useRef(snippetEditor); snippetEditorRef.current = snippetEditor;
    const composingRef = useRef(false);
    const mutatingDomRef = useRef(false);
    const promotionFrameRef = useRef<number | null>(null);
    const promotionFinalizesTrailingRef = useRef(false);
    const literalTextNodesRef = useRef(new WeakSet<Node>());
    const currentDocumentRef = useRef<CanvasPromptDocument>(createCanvasPromptDocument(value));
    const focusTransactionRef = useRef<PromptFocusTransaction | null>(null);
    const pendingHistoryCaretRef = useRef<PendingHistoryCaret | null>(null);
    const deferredRemovedReferenceNodeIdsRef = useRef(new Set<string>());
    // The parent normally echoes both fields. Legacy callers may only retain value, so a matching focused
    // scalar still counts as our own echo and must not rebuild the native editing DOM.
    const lastEmittedRef = useRef<CanvasPromptEdit | null>(null);
    const [picker, setPicker] = useState<ResourcePickerState | null>(null);
    const [imageHoverPreview, setImageHoverPreview] = useState<ImageHoverPreview | null>(null);
    const [compositionRevision, setCompositionRevision] = useState(0);

    const urls = useCanvasReferenceUrls(references.filter((item) => item.active), mediaScope);
    const urlsRef = useRef(urls);
    urlsRef.current = urls;
    const activeReferences = useMemo(() => references.filter((item) => item.active), [references]);
    // Prompt recognition is semantic; arriving thumbnails must not rebuild
    // contentEditable or move the caret while the user is typing.
    const referenceByNodeId = useMemo(() => new Map(references.map((item) => [item.nodeId, { ...item, previewUrl: undefined }])), [references]);
    const renderedDocument = useMemo(() => recognizeCanvasPromptReferences(
        normalizeCanvasPromptDocument(suppliedDocument ?? createCanvasPromptDocument(value)),
        activeReferences,
        { smartAliases: smartReferences },
    ), [activeReferences, smartReferences, suppliedDocument, value]);

    useEffect(() => () => {
        if (promotionFrameRef.current !== null) cancelAnimationFrame(promotionFrameRef.current);
    }, []);

    useEffect(() => {
        if (picker?.mode !== "replace") return;
        if (picker.chip.isConnected && canvasPromptDocumentsEqual(picker.document, renderedDocument)
            && references.some((reference) => reference.nodeId === picker.sourceNodeId && reference.active && reference.replaceable)) return;
        setPicker(null);
    }, [picker, references, renderedDocument]);

    const captureCaret = (affinity: CanvasPromptCaret["affinity"] = "after") => {
        const editor = editorRef.current;
        if (!editor) return null;
        return readCanvasPromptCaret(
            editor,
            currentDocumentRef.current,
            affinity,
        );
    };

    const beginFocusTransaction = (affinity: CanvasPromptCaret["affinity"] = "after") => {
        const currentDocument = currentDocumentRef.current;
        const current = focusTransactionRef.current;
        if (!current || current.afterHistoryStep || !canvasPromptDocumentsEqual(current.currentDocument, currentDocument)) {
            focusTransactionRef.current = {
                startDocument: currentDocument,
                startCaret: captureCaret(affinity),
                currentDocument,
                affinity,
                afterHistoryStep: false,
            };
            return;
        }
        current.affinity = affinity;
    };

    const stepPromptHistory = (direction: "undo" | "redo"): CanvasPromptHistoryStepResult => {
        if (!onHistoryStep) return { stepped: false };
        const sourceDocument = currentDocumentRef.current;
        const transaction = focusTransactionRef.current;
        const currentCaret = captureCaret(transaction?.affinity ?? "after");
        if (transaction && !transaction.afterHistoryStep) {
            transaction.latestDocument = sourceDocument;
            transaction.latestCaret = currentCaret;
            transaction.currentDocument = sourceDocument;
        }
        const result = onHistoryStep(direction);
        if (!result.stepped || !result.targetDocument) {
            pendingHistoryCaretRef.current = null;
            return result;
        }
        const targetDocument = recognizeCanvasPromptReferences(
            normalizeCanvasPromptDocument(result.targetDocument),
            activeReferences,
            { smartAliases: smartReferences },
        );
        let caret: CanvasPromptCaret | null = null;
        let exactTransactionBoundary = false;
        if (transaction && direction === "undo" && canvasPromptDocumentsEqual(targetDocument, transaction.startDocument)) {
            caret = transaction.startCaret;
            exactTransactionBoundary = true;
        } else if (transaction?.latestDocument && direction === "redo" && canvasPromptDocumentsEqual(targetDocument, transaction.latestDocument)) {
            caret = transaction.latestCaret ?? null;
            exactTransactionBoundary = true;
        }
        if (!exactTransactionBoundary && currentCaret) caret = mapCanvasPromptCaret(sourceDocument, targetDocument, currentCaret);
        pendingHistoryCaretRef.current = caret ? { sourceDocument, targetDocument, caret } : null;
        if (transaction) transaction.afterHistoryStep = true;
        return result;
    };

    // Rebuild only for initial/external state. Self echoes are deliberately left in place so typing, selection,
    // scroll position, browser undo, and IME composition keep using one stable contentEditable tree.
    useEffect(() => {
        const editor = editorRef.current;
        if (!editor) return;
        if (composingRef.current) {
            const renderedReferenceNodeIds = new Set(renderedDocument.parts.flatMap((part) => part.type === "reference" ? [part.nodeId] : []));
            currentDocumentRef.current.parts.forEach((part) => {
                if (part.type === "reference" && !renderedReferenceNodeIds.has(part.nodeId)) deferredRemovedReferenceNodeIdsRef.current.add(part.nodeId);
            });
            return;
        }
        const last = lastEmittedRef.current;
        const isOwnEcho = Boolean(last && last.value === value && (!suppliedDocument || canvasPromptDocumentsEqual(last.document, suppliedDocument)));
        const activeElement = globalThis.document.activeElement;
        const pickerOwnsFocus = activeElement instanceof Element && Boolean(activeElement.closest("[data-canvas-resource-mention-menu]"));
        if ((activeElement === editor || pickerOwnsFocus || snippetEditorRef.current) && isOwnEcho) return;
        const pending = pendingHistoryCaretRef.current;
        const pendingSourceIsCurrent = Boolean(pending && canvasPromptDocumentsEqual(currentDocumentRef.current, pending.sourceDocument));
        const restoresPendingCaret = Boolean(pending && pendingSourceIsCurrent && canvasPromptDocumentsEqual(renderedDocument, pending.targetDocument));
        const stillWaitingForTarget = Boolean(pending && canvasPromptDocumentsEqual(renderedDocument, pending.sourceDocument));
        if (pending && !restoresPendingCaret && !stillWaitingForTarget) pendingHistoryCaretRef.current = null;
        if (!isOwnEcho && !restoresPendingCaret && !stillWaitingForTarget) focusTransactionRef.current = null;
        const liveCaret = activeElement === editor && !isOwnEcho && !canvasPromptDocumentsEqual(currentDocumentRef.current, renderedDocument)
            ? readCanvasPromptCaret(editor, currentDocumentRef.current) : null;
        const mappedCaret = liveCaret ? mapCanvasPromptCaret(currentDocumentRef.current, renderedDocument, liveCaret) : null;
        renderPromptDocument(editor, renderedDocument, referenceByNodeId, theme, snippetDisplayRef.current, urlsRef.current);
        currentDocumentRef.current = renderedDocument;
        if (!isOwnEcho) lastEmittedRef.current = null;
        if (restoresPendingCaret && pending) {
            pendingHistoryCaretRef.current = null;
            if (globalThis.document.activeElement === editor) restoreCanvasPromptCaret(editor, renderedDocument, pending.caret);
        } else if (mappedCaret) restoreCanvasPromptCaret(editor, renderedDocument, mappedCaret);
    }, [compositionRevision, referenceByNodeId, renderedDocument, suppliedDocument, theme, value]);

    useLayoutEffect(() => {
        // Only the open node mounts this editor. Display is a browser preference,
        // never a node edit; wait for IME ownership to end before changing its DOM.
        if (composingRef.current || appliedSnippetDisplay.current === snippetDisplay) return;
        editorRef.current?.querySelectorAll<HTMLElement>("[data-prompt-snippet]").forEach(node => {
            const snippet = readSnippetNode(node);
            if (snippet) updateSnippetNode(node, snippet, snippetDisplay);
        });
        appliedSnippetDisplay.current = snippetDisplay;
    }, [snippetDisplay, compositionRevision]);

    const rememberPromptSelection = () => {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const editor = editorRef.current;
        if (range && editor?.contains(range.startContainer) && editor.contains(range.endContainer)) {
            savedSelectionRef.current = readSavedPromptSelection(editor, currentDocumentRef.current, range);
        }
    };
    useEffect(() => {
        const editor = editorRef.current;
        if (!editor) return;
        const releaseAtomicSelection = bindCanvasPromptAtomicSelection(editor, {
            isComposing: () => composingRef.current,
            onSelectionChange: () => {
                if (document.activeElement === editor) rememberPromptSelection();
            },
        });
        const rememberBeforeFocusLeaves = () => {
            if (document.activeElement === editorRef.current) rememberPromptSelection();
        };
        document.addEventListener("pointerdown", rememberBeforeFocusLeaves, true);
        return () => {
            releaseAtomicSelection();
            document.removeEventListener("pointerdown", rememberBeforeFocusLeaves, true);
        };
    }, []);

    // URL leases can finish while the user is typing. Refresh media in place without rebuilding
    // contentEditable, moving its caret, or interrupting an IME composition.
    useEffect(() => {
        editorRef.current?.querySelectorAll<HTMLElement>("[data-ref-node-id]").forEach(chip => {
            const reference = referenceByNodeId.get(chip.dataset.refNodeId || "");
            const url = reference ? urls.get(reference.id) : undefined;
            chip.dataset.refMissing = reference ? "false" : "true";
            chip.dataset.refReplaceable = reference?.replaceable ? "true" : "false";
            chip.style.opacity = reference ? "1" : "0.7";
            chip.title = reference ? reference.title || chip.dataset.refLabel || "" : `引用当前不可用：${chip.dataset.refLabel || "引用"}`;
            const title = chip.querySelector<HTMLElement>("[data-ref-chip-title]");
            if (title) title.textContent = reference
                ? referenceChipTitle(reference.title, chip.dataset.refLabel || reference.label)
                : `${referenceChipTitle(undefined, chip.dataset.refLabel || "引用")}（当前不可用）`;
            const media = chip.querySelector<HTMLImageElement | HTMLVideoElement>("img, video");
            syncReferenceReplaceControl(chip, reference, theme);
            if (!media) return;
            media.hidden = !url;
            if (url && media.getAttribute("src") !== url) media.src = url;
            else if (!url) media.removeAttribute("src");
        });
    }, [referenceByNodeId, urls]);

    const emit = (nextDocument: CanvasPromptDocument, discrete = false, selectedReference?: CanvasResourceReference) => {
        const normalized = normalizeCanvasPromptDocument(nextDocument);
        const edit = { value: projectCanvasPromptDocument(normalized).replace(/﻿/g, ""), document: normalized };
        const currentValue = projectCanvasPromptDocument(currentDocumentRef.current).replace(/﻿/g, "");
        if (edit.value === currentValue && canvasPromptDocumentsEqual(edit.document, currentDocumentRef.current)) return edit;
        if (selectedReference && onReferenceSelect && !onReferenceSelect(selectedReference, edit.value, edit.document)) return false;
        currentDocumentRef.current = edit.document;
        lastEmittedRef.current = edit;
        if (!selectedReference || !onReferenceSelect) (discrete ? onDiscreteChange || onChange : onChange)(edit.value, edit.document);
        if (focusTransactionRef.current) focusTransactionRef.current.currentDocument = edit.document;
        return edit;
    };

    const readEditor = (finalizeTrailingReference = true): CanvasPromptEdit | null => {
        const editor = editorRef.current;
        if (!editor || composingRef.current) return null;
        const rawDocument = serializePromptEditor(editor, literalTextNodesRef.current);
        const nextDocument = recognizeCanvasPromptReferences(rawDocument, activeReferences, {
            smartAliases: smartReferences,
            deferTrailingSmartReference: !finalizeTrailingReference,
        });
        return { value: projectCanvasPromptDocument(nextDocument).replace(/﻿/g, ""), document: nextDocument };
    };

    const scheduleReferencePromotion = (finalizeTrailingReference: boolean) => {
        promotionFinalizesTrailingRef.current ||= finalizeTrailingReference;
        if (promotionFrameRef.current !== null) return;
        promotionFrameRef.current = requestAnimationFrame(() => {
            promotionFrameRef.current = null;
            const finalize = promotionFinalizesTrailingRef.current;
            promotionFinalizesTrailingRef.current = false;
            const editor = editorRef.current;
            if (!editor || composingRef.current) return;
            mutatingDomRef.current = true;
            try {
                promoteEditorReferences(editor, activeReferences, smartReferences, !finalize, theme, urlsRef.current);
            } finally {
                mutatingDomRef.current = false;
            }
        });
    };

    const syncFromEditor = (finalizeTrailingReference = false, changeKind: "auto" | "continuous" | "discrete" = "auto") => {
        const edit = readEditor(finalizeTrailingReference);
        if (!edit) return;
        const previousReferenceCounts = canvasPromptReferenceCounts(currentDocumentRef.current);
        const nextReferenceCounts = canvasPromptReferenceCounts(edit.document);
        const removedReference = [...previousReferenceCounts].some(([nodeId, count]) => (nextReferenceCounts.get(nodeId) || 0) < count);
        emit(edit.document, changeKind === "discrete" || (changeKind === "auto" && removedReference));
        if (needsReferencePromotion(editorRef.current, edit.document)) scheduleReferencePromotion(finalizeTrailingReference);
        syncMention();
    };

    const finishComposition = () => {
        if (!composingRef.current) return;
        composingRef.current = false;
        const deferredRemovedReferenceNodeIds = deferredRemovedReferenceNodeIdsRef.current;
        if (deferredRemovedReferenceNodeIds.size) {
            deferredRemovedReferenceNodeIdsRef.current = new Set();
            mutatingDomRef.current = true;
            try {
                editorRef.current?.querySelectorAll<HTMLElement>("[data-prompt-reference]").forEach((chip) => {
                    if (deferredRemovedReferenceNodeIds.has(chip.dataset.refNodeId || "")) chip.remove();
                });
            } finally {
                mutatingDomRef.current = false;
            }
        }
        // Keep confirmed IME text as one edit. Cancellation and duplicate end
        // notifications remain no-ops through the existing document comparison.
        syncFromEditor(true, "discrete");
        setCompositionRevision((revision) => revision + 1);
    };

    const commit = (finishEditing = false) => {
        if (finishEditing) {
            editorRef.current?.blur();
            composingRef.current = false;
        }
        const edit = readEditor(true);
        if (!edit) return null;
        if (!canvasPromptDocumentsEqual(edit.document, currentDocumentRef.current) || edit.value !== projectCanvasPromptDocument(currentDocumentRef.current)) emit(edit.document);
        if (needsReferencePromotion(editorRef.current, edit.document)) scheduleReferencePromotion(true);
        return edit;
    };

    const syncMention = () => {
        const mention = editorRef.current ? activePromptMention(editorRef.current) : null;
        if (!mention) {
            closePicker();
            return;
        }
        const query = mention.query;
        const anchor = createCaretAnchor(editorRef.current);
        setPicker((current) => current?.mode === "insert"
            ? { ...current, query, anchor }
            : { mode: "insert", query, anchor, candidates: getMentionCandidates?.() || references });
    };

    const closePicker = () => setPicker(null);

    const closeMentionMenu = (restoreFocus = false) => {
        closePicker();
        if (!restoreFocus || !editorRef.current?.isConnected) return;
        editorRef.current.focus({ preventScroll: true });
        restoreSavedPromptSelection(editorRef.current, currentDocumentRef.current, savedSelectionRef.current);
    };

    const insertReference = (reference: CanvasResourceReference) => {
        const editor = editorRef.current;
        if (!editor) return false;
        const previousDocument = currentDocumentRef.current;
        const restoreSelection = document.activeElement !== editor;
        editor.focus({ preventScroll: true });
        if (restoreSelection) {
            const restoredRange = restoreSavedPromptSelection(editor, currentDocumentRef.current, savedSelectionRef.current);
            if (!restoredRange && savedSelectionRef.current) return false;
            if (!restoredRange) placeCaretAtEnd(editor);
        }
        beginFocusTransaction("after");
        const chip = createReferenceChip({ ...reference, previewUrl: urls.get(reference.id) }, reference.label, theme);
        const space = document.createTextNode(" ");
        const selection = window.getSelection();
        const selectedRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const range = activePromptMention(editor)?.range ?? (selectedRange && editor.contains(selectedRange.startContainer) ? selectedRange : null);
        if (range) {
            replaceRangeWithNodes(range, [chip, space]);
            range.setStart(space, space.length);
            range.collapse(true);
            selection?.removeAllRanges();
            selection?.addRange(range);
        } else {
            editor.append(chip, space);
            placeCaretAtEnd(editor);
        }
        const accepted = emit(serializePromptEditor(editor, literalTextNodesRef.current), true, reference);
        closePicker();
        if (accepted !== false) return true;
        renderPromptDocument(editor, previousDocument, referenceByNodeId, theme, snippetDisplayRef.current, urlsRef.current);
        currentDocumentRef.current = previousDocument;
        editor.focus({ preventScroll: true });
        placeCaretAtEnd(editor);
        return false;
    };

    const openReferenceReplacement = (element: Element | null) => {
        if (composingRef.current) return false;
        const editor = editorRef.current;
        const chip = element?.closest<HTMLElement>("[data-prompt-reference]");
        if (!chip || !editor?.contains(chip) || chip.dataset.refReplaceable !== "true") return false;
        const sourceNodeId = chip.dataset.refNodeId;
        if (!sourceNodeId) return false;
        const sourceDocument = serializePromptEditor(editor, literalTextNodesRef.current);
        if (!canvasPromptDocumentsEqual(sourceDocument, currentDocumentRef.current)) return false;
        const occurrence = [...editor.querySelectorAll("[data-prompt-reference]")].indexOf(chip);
        const partIndex = sourceDocument.parts.flatMap((part, index) => part.type === "reference" ? [index] : [])[occurrence];
        if (partIndex === undefined) return false;
        rememberPromptSelection();
        beginFocusTransaction("after");
        setImageHoverPreview(null);
        setPicker({
            mode: "replace",
            query: "",
            anchor: createElementAnchor(chip),
            candidates: getMentionCandidates?.() || references,
            sourceNodeId,
            chip,
            partIndex,
            document: sourceDocument,
        });
        return true;
    };

    const replaceReference = (replacement: CanvasResourceReference) => {
        const activePicker = picker;
        const editor = editorRef.current;
        if (!editor || activePicker?.mode !== "replace" || composingRef.current) return false;
        const targetIsCurrent = () => editor.contains(activePicker.chip)
            && canvasPromptDocumentsEqual(activePicker.document, currentDocumentRef.current)
            && canvasPromptDocumentsEqual(activePicker.document, serializePromptEditor(editor, literalTextNodesRef.current));
        if (!targetIsCurrent()) { closeMentionMenu(true); return false; }
        if (replacement.nodeId === activePicker.sourceNodeId) {
            closeMentionMenu(true);
            return true;
        }
        const accepted = onReferenceReplace?.(
            replacement.nodeId,
            (resolvedReference, currentReferences) => {
                if (!targetIsCurrent() || !currentReferences.some(item => item.nodeId === activePicker.sourceNodeId && item.replaceable)) return null;
                const nextDocument = replaceCanvasPromptReference(
                    currentDocumentRef.current,
                    activePicker.partIndex,
                    resolvedReference,
                );
                if (nextDocument === currentDocumentRef.current) return null;
                // Prepare both representations before the page commits the connection.
                const nextChip = createReferenceChip({ ...resolvedReference, previewUrl: urlsRef.current.get(resolvedReference.id) }, resolvedReference.label, theme);
                return () => {
                    mutatingDomRef.current = true;
                    try { activePicker.chip.replaceWith(nextChip); }
                    finally { mutatingDomRef.current = false; }
                    emit(nextDocument);
                };
            },
        );
        if (accepted) closeMentionMenu(true);
        return Boolean(accepted);
    };

    const insertSnippet = (item: PromptLibraryItem) => {
        const editor = editorRef.current;
        if (!editor?.isConnected || composingRef.current) return false;
        const snippet: CanvasPromptSnippet = { type: "snippet", id: nanoid(), title: item.title, text: item.content, originalText: item.content };
        if (document.activeElement === editor) rememberPromptSelection();
        editor.focus({ preventScroll: true });
        const restoredRange = restoreSavedPromptSelection(editor, currentDocumentRef.current, savedSelectionRef.current);
        if (!restoredRange) placeCaretAtEnd(editor);
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const selected = range && editor.contains(range.startContainer) && editor.contains(range.endContainer)
            ? projectCanvasPromptDocument(serializePromptEditor(range.cloneContents())) : "";
        const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
        if (bytes(item.content) > MAX_CANVAS_CLOUD_TEXT_BYTES || bytes(projectCanvasPromptDocument(currentDocumentRef.current)) - bytes(selected) + bytes(item.content) > MAX_CANVAS_CLOUD_TEXT_BYTES) {
            throw new Error("插入后将超过画布提示词长度上限，请精简后使用。库里的原文完整保留。");
        }
        const current = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (!current) return false;
        beginFocusTransaction("after");
        current.deleteContents();
        const chip = createSnippetNode(snippet, theme, snippetDisplayRef.current);
        current.insertNode(chip); current.setStartAfter(chip); current.collapse(true);
        selection?.removeAllRanges(); selection?.addRange(current);
        emit(serializePromptEditor(editor, literalTextNodesRef.current), true);
        savedSelectionRef.current = readSavedPromptSelection(editor, currentDocumentRef.current, current);
        closePicker();
        return true;
    };
    const insertSnippetRef = useRef(insertSnippet); insertSnippetRef.current = insertSnippet;
    const releasePromptTarget = useRef<(() => void) | undefined>(undefined);
    const activatePromptTarget = () => {
        releasePromptTarget.current?.();
        releasePromptTarget.current = registerTarget?.(item => insertSnippetRef.current(item));
    };
    useEffect(() => () => releasePromptTarget.current?.(), [registerTarget]);

    const openSnippet = (element: Element | null) => {
        const anchor = element?.closest<HTMLElement>("[data-prompt-snippet]");
        if (!anchor || !editorRef.current?.contains(anchor)) return false;
        const snippet = readSnippetNode(anchor);
        if (!snippet) return false;
        commit(); onEditBoundary?.(); closePicker();
        setSnippetEditor({ snippet, anchor });
        return true;
    };
    const changeSnippet = (text: string) => {
        const active = snippetEditorRef.current;
        if (!active) return;
        const current = currentDocumentRef.current.parts.find((part): part is CanvasPromptSnippet => part.type === "snippet" && part.id === active.snippet.id);
        if (!current || current.text === text) return;
        const next = { ...current, text };
        updateSnippetNode(active.anchor, next, snippetDisplayRef.current);
        emit({ version: 1, parts: currentDocumentRef.current.parts.map(part => part === current ? next : part) });
    };
    const closeSnippet = (restoreFocus: boolean) => {
        const active = snippetEditorRef.current;
        onEditBoundary?.();
        setSnippetEditor(null);
        if (restoreFocus && editorRef.current?.isConnected) {
            editorRef.current.focus({ preventScroll: true });
            if (active?.anchor.isConnected) {
                const range = document.createRange(); range.setStartAfter(active.anchor); range.collapse(true);
                const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
            }
        }
    };

    useImperativeHandle(forwardedRef, () => ({
        insertReference,
        commit,
        focus: () => editorRef.current?.focus(),
    }));

    const showPlaceholder = !value.trim() && !renderedDocument.parts.some(part => part.type === "snippet");

    return (
        <div className="relative flex min-h-[80px] w-full flex-1">
            {showPlaceholder && placeholder ? (
                <div className="pointer-events-none absolute left-3 top-2 text-sm leading-5" style={{ color: theme.node.placeholder }}>
                    {placeholder}
                </div>
            ) : null}
            <div
                ref={editorRef}
                data-canvas-prompt-editor
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                className={`${className || ""} overflow-y-auto whitespace-pre-wrap break-words outline-none`}
                style={{ ...style, cursor: "text" }}
                onFocus={activatePromptTarget}
                onBeforeInput={(event) => {
                    if (composingRef.current) return;
                    beginFocusTransaction(historyCaretAffinity((event.nativeEvent as InputEvent).inputType));
                }}
                onInput={(event) => {
                    if (!composingRef.current && !mutatingDomRef.current) {
                        if (!focusTransactionRef.current) beginFocusTransaction("after");
                        const inputType = (event.nativeEvent as InputEvent).inputType;
                        syncFromEditor(false, inputType === "deleteByCut" || inputType === "insertFromDrop" ? "discrete" : "auto");
                    }
                }}
                onCompositionStart={() => {
                    focusTransactionRef.current = null;
                    pendingHistoryCaretRef.current = null;
                    beginFocusTransaction("after");
                    composingRef.current = true;
                }}
                onCompositionEnd={finishComposition}
                onPaste={(event) => {
                    const plainText = event.clipboardData.getData("text/plain");
                    if (isCanvasClipboardNodePacket(plainText)) {
                        event.preventDefault();
                        return;
                    }
                    const clipboardFiles = Array.from(event.clipboardData.items || [])
                        .filter((item) => item.kind === "file")
                        .map((item) => item.getAsFile())
                        .filter((file): file is File => Boolean(file && isImportableCanvasMediaFile(file)));
                    const files = clipboardFiles.length
                        ? clipboardFiles
                        : Array.from(event.clipboardData.files || []).filter((file) => isImportableCanvasMediaFile(file));
                    if (files.length && !plainText.trim() && onPasteFiles) {
                        event.preventDefault();
                        void onPasteFiles(files);
                        return;
                    }
                    if (!plainText && !files.length && onPasteFiles && typeof window !== "undefined" && typeof window.desktopApi?.readClipboardFiles === "function") {
                        event.preventDefault();
                        void window.desktopApi.readClipboardFiles().then((entries) => {
                            if (!Array.isArray(entries) || !entries.length) return;
                            const desktopFiles = entries
                                .map((entry) => {
                                    const raw = entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes || []);
                                    const copy = new Uint8Array(raw.byteLength);
                                    copy.set(raw);
                                    return new File([copy], entry.fileName || "clipboard-file", { type: entry.mimeType || "application/octet-stream" });
                                })
                                .filter((file) => isImportableCanvasMediaFile(file));
                            if (desktopFiles.length) void onPasteFiles(desktopFiles);
                        }).catch(() => undefined);
                        return;
                    }
                    event.preventDefault();
                    beginFocusTransaction("after");
                    mutatingDomRef.current = true;
                    try {
                        insertPlainTextAtSelection(editorRef.current, plainText);
                    } finally {
                        mutatingDomRef.current = false;
                    }
                    syncFromEditor(true, "discrete");
                }}
                onCopy={(event) => copyPromptSelection(event, editorRef.current)}
                onCut={(event) => {
                    if (composingRef.current) return;
                    const selection = window.getSelection();
                    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
                    if (!range || range.collapsed || !editorRef.current?.contains(range.commonAncestorContainer)) return;
                    beginFocusTransaction("after");
                    copyPromptSelection(event, editorRef.current);
                    range.deleteContents();
                    syncFromEditor(true, "discrete");
                }}
                onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                    event.stopPropagation();
                    if (isImeComposing(event)) return;
                    if ((event.key === "Enter" || event.key === " ") && event.target !== event.currentTarget && openSnippet(event.target as Element)) { event.preventDefault(); return; }
                    if (routeCanvasHistoryShortcut(event, onHistoryStep ? stepPromptHistory : undefined)) return;
                    if (picker && event.key === "Escape") {
                        event.preventDefault();
                        closeMentionMenu(true);
                        return;
                    }
                    if (event.key === "Escape" && onEscape?.()) {
                        event.preventDefault();
                        return;
                    }
                    let removedReference = false;
                    if (event.key === "Backspace" || event.key === "Delete") {
                        beginFocusTransaction(event.key === "Backspace" ? "after" : "before");
                        mutatingDomRef.current = true;
                        try {
                            removedReference = removeAdjacentReference(event.key);
                        } finally {
                            mutatingDomRef.current = false;
                        }
                    }
                    if (removedReference) {
                        event.preventDefault();
                        syncFromEditor(false, "discrete");
                        return;
                    }
                }}
                onPointerOver={(event) => showReferenceHover(event.target, setImageHoverPreview)}
                onClick={event => {
                    const target = event.target as Element;
                    if (openReferenceReplacement(target) || openSnippet(target)) event.stopPropagation();
                }}
                onPointerOut={(event) => hideReferenceHover(event.target, event.relatedTarget, setImageHoverPreview)}
                onBlur={(event) => {
                    rememberPromptSelection();
                    // Publish a lost compositionend draft before receipt/history
                    // focusout microtasks resume; ordinary blur timing stays intact.
                    finishComposition();
                    if (event.relatedTarget instanceof Element && event.relatedTarget.closest("[data-canvas-resource-mention-menu]")) return;
                    window.setTimeout(() => {
                        if (document.activeElement instanceof Element && document.activeElement.closest("[data-canvas-resource-mention-menu]")) return;
                        syncFromEditor(true);
                        focusTransactionRef.current = null;
                        pendingHistoryCaretRef.current = null;
                        closePicker();
                    }, 120);
                }}
            />
            {picker ? (
                <CanvasResourceMentionMenu
                    editor={editorRef.current}
                    anchor={picker.anchor}
                    mediaScope={mediaScope}
                    mode={picker.mode}
                    query={picker.query}
                    currentReferences={activeReferences}
                    currentPreviewUrls={urls}
                    candidates={picker.candidates}
                    selectedReferenceNodeId={picker.mode === "replace" ? picker.sourceNodeId : undefined}
                    touch={touch}
                    theme={theme}
                    onSelect={picker.mode === "replace" ? replaceReference : insertReference}
                    onClose={closeMentionMenu}
                />
            ) : null}
            {imageHoverPreview ? <ReferenceImageHoverPreview preview={imageHoverPreview} /> : null}
            {snippetEditor ? <CanvasPromptSnippetEditor key={snippetEditor.snippet.id} snippet={renderedDocument.parts.find((part): part is CanvasPromptSnippet => part.type === "snippet" && part.id === snippetEditor.snippet.id) ?? snippetEditor.snippet} anchor={snippetEditor.anchor} theme={theme} onChange={changeSnippet} onClose={closeSnippet} /> : null}
        </div>
    );
});

function createReferenceChip(reference: CanvasResourceReference | undefined, label: string, theme: (typeof canvasThemes)[keyof typeof canvasThemes], nodeId = reference?.nodeId || "") {
    const wrapper = document.createElement("span");
    wrapper.contentEditable = "false";
    wrapper.dataset.promptReference = "true";
    wrapper.dataset.refNodeId = nodeId;
    wrapper.dataset.refLabel = label;
    wrapper.dataset.refMissing = reference ? "false" : "true";
    wrapper.dataset.refReplaceable = reference?.replaceable ? "true" : "false";
    wrapper.className = "group relative mx-px inline-flex h-7 max-w-40 items-center gap-1 overflow-hidden rounded-md border px-1 align-middle";
    Object.assign(wrapper.style, { background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text, opacity: reference ? "1" : "0.7" } as CSSProperties);
    wrapper.title = reference ? reference.title || label : `引用当前不可用：${label}`;

    if (reference?.kind === "image") {
        const image = document.createElement("img");
        image.draggable = false;
        if (reference.previewUrl) image.src = reference.previewUrl;
        image.hidden = !reference.previewUrl;
        image.onerror = () => { image.hidden = true; };
        image.alt = reference.title;
        image.className = "size-5 shrink-0 rounded object-cover";
        wrapper.appendChild(image);
    } else if (reference?.kind === "video") {
        const image = document.createElement("img");
        image.draggable = false;
        if (reference.previewUrl) image.src = reference.previewUrl;
        image.hidden = !reference.previewUrl;
        image.alt = reference.title;
        image.className = "size-5 shrink-0 rounded object-cover";
        wrapper.appendChild(image);
    } else {
        const icon = document.createElement("span");
        icon.className = "grid size-5 shrink-0 place-items-center rounded bg-black/10 text-[10px]";
        icon.textContent = reference?.kind === "audio" ? "音" : reference?.kind === "text" ? "文" : "资";
        wrapper.appendChild(icon);
    }
    const title = document.createElement("span");
    title.dataset.refChipTitle = "true";
    title.className = "block truncate text-xs leading-none";
    title.textContent = reference ? referenceChipTitle(reference.title, label) : `${referenceChipTitle(undefined, label)}（当前不可用）`;
    wrapper.appendChild(title);
    syncReferenceReplaceControl(wrapper, reference, theme);
    return wrapper;
}

function syncReferenceReplaceControl(
    chip: HTMLElement,
    reference: CanvasResourceReference | undefined,
    theme: (typeof canvasThemes)[keyof typeof canvasThemes],
) {
    const existing = chip.querySelector<HTMLButtonElement>("[data-reference-replace-control]");
    if (!reference?.replaceable) {
        existing?.remove();
        return;
    }
    const control = existing || document.createElement("button");
    control.type = "button";
    control.tabIndex = -1;
    control.dataset.referenceReplaceControl = "true";
    control.setAttribute("aria-label", `替换${reference.label}`);
    control.title = `替换${reference.label}`;
    // Text inside a nested button corrupts Chromium's native IME replacement offsets.
    // Keep the accessible control, but draw its icon without editable text nodes.
    if (!existing) {
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("width", "16");
        icon.setAttribute("height", "16");
        icon.setAttribute("aria-hidden", "true");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", "M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", "currentColor");
        path.setAttribute("stroke-width", "2");
        icon.append(path);
        control.append(icon);
    }
    control.className = "absolute inset-0 grid place-items-center rounded-md text-sm font-semibold opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100";
    Object.assign(control.style, { background: theme.toolbar.panel, color: theme.node.text } as CSSProperties);
    if (!existing) chip.appendChild(control);
}

function renderPromptDocument(
    editor: HTMLElement,
    promptDocument: CanvasPromptDocument,
    referenceByNodeId: Map<string, CanvasResourceReference>,
    theme: (typeof canvasThemes)[keyof typeof canvasThemes],
    snippetDisplay: "chip" | "full",
    urls: ReadonlyMap<string, string>,
) {
    editor.textContent = "";
    promptDocument.parts.forEach((part) => editor.append(createPromptPartNode(part, referenceByNodeId, theme, snippetDisplay, urls)));
}

function needsReferencePromotion(editor: HTMLElement | null, promptDocument: CanvasPromptDocument) {
    if (!editor) return false;
    const documentReferenceCount = promptDocument.parts.reduce((count, part) => count + Number(part.type === "reference"), 0);
    return documentReferenceCount > editor.querySelectorAll("[data-prompt-reference]").length;
}

function createPromptPartNode(
    part: CanvasPromptPart,
    referenceByNodeId: Map<string, CanvasResourceReference>,
    theme: (typeof canvasThemes)[keyof typeof canvasThemes],
    snippetDisplay: "chip" | "full",
    urls: ReadonlyMap<string, string>,
) {
    if (part.type === "snippet") return createSnippetNode(part, theme, snippetDisplay);
    if (part.type === "reference") {
        const reference = referenceByNodeId.get(part.nodeId);
        return createReferenceChip(reference ? { ...reference, previewUrl: urls.get(reference.id) } : undefined, part.label, theme, part.nodeId);
    }
    if (!part.literal) return document.createTextNode(part.text);
    const literal = document.createElement("span");
    literal.dataset.promptLiteral = "true";
    literal.textContent = part.text;
    return literal;
}

function readSavedPromptSelection(editor: HTMLElement, sourceDocument: CanvasPromptDocument, range: Range): SavedPromptSelection {
    const snapshot = readPromptDom(editor);
    const offsetAt = (node: Node, offset: number, affinity: CanvasPromptCaret["affinity"]) => Math.min(
        promptSelectionUnitCount(sourceDocument),
        promptDomOffset(snapshot, { node, offset }, affinity),
    );
    return {
        sourceDocument,
        start: { offset: offsetAt(range.startContainer, range.startOffset, "before"), affinity: "before" },
        end: { offset: offsetAt(range.endContainer, range.endOffset, "after"), affinity: "after" },
    };
}

function restoreSavedPromptSelection(editor: HTMLElement, currentDocument: CanvasPromptDocument, saved: SavedPromptSelection | null): Range | null {
    if (!saved) return null;
    const map = (caret: CanvasPromptCaret) => canvasPromptDocumentsEqual(saved.sourceDocument, currentDocument)
        ? caret
        : mapCanvasPromptCaret(saved.sourceDocument, currentDocument, caret);
    const start = map(saved.start);
    const end = map(saved.end);
    if (!start || !end) return null;
    const range = promptDomRange(editor, readPromptDom(editor), start.offset, end.offset);
    if (!range) return null;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return range;
}

function promptSelectionUnitCount(promptDocument: CanvasPromptDocument) {
    return normalizeCanvasPromptDocument(promptDocument).parts.reduce((count, part) => count + (part.type === "text" ? part.text.length : 1), 0);
}

function canvasPromptReferenceCounts(promptDocument: CanvasPromptDocument) {
    const counts = new Map<string, number>();
    promptDocument.parts.forEach((part) => {
        if (part.type === "reference") counts.set(part.nodeId, (counts.get(part.nodeId) || 0) + 1);
        if (part.type === "snippet") counts.set(`snippet:${part.id}`, (counts.get(`snippet:${part.id}`) || 0) + 1);
    });
    return counts;
}

function promoteEditorReferences(
    editor: HTMLElement,
    references: CanvasResourceReference[],
    smartReferences: boolean,
    deferTrailingSmartReference: boolean,
    theme: (typeof canvasThemes)[keyof typeof canvasThemes],
    urls: ReadonlyMap<string, string>,
) {
    const marker = insertCaretMarker(editor);
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
        if (current instanceof Text && !current.parentElement?.closest("[data-prompt-reference], [data-prompt-snippet], [data-prompt-literal], [data-prompt-caret-marker]")) textNodes.push(current);
        current = walker.nextNode();
    }
    for (const textNode of textNodes) {
        const matches = findCanvasPromptReferenceMatches(textNode.data, references, { smartAliases: smartReferences, deferTrailingSmartReference });
        if (!matches.length) continue;
        const nodes: Node[] = [];
        let cursor = 0;
        for (const match of matches) {
            const reference = references.find((item) => item.nodeId === match.nodeId);
            if (!reference) continue;
            if (match.start > cursor) nodes.push(document.createTextNode(textNode.data.slice(cursor, match.start)));
            nodes.push(createReferenceChip({ ...reference, previewUrl: urls.get(reference.id) }, match.label, theme));
            cursor = match.end;
        }
        if (!cursor) continue;
        if (cursor < textNode.data.length) nodes.push(document.createTextNode(textNode.data.slice(cursor)));
        const range = document.createRange();
        range.selectNodeContents(textNode);
        replaceRangeWithNodes(range, nodes);
    }
    restoreCaretMarker(marker);
}

function replaceRangeWithNodes(range: Range, nodes: Node[]) {
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    nodes.forEach((node) => fragment.append(node));
    range.insertNode(fragment);
}

function insertCaretMarker(editor: HTMLElement) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return null;
    const marker = document.createElement("span");
    marker.dataset.promptCaretMarker = "true";
    marker.textContent = "﻿";
    const markerRange = range.cloneRange();
    markerRange.insertNode(marker);
    return marker;
}

function restoreCaretMarker(marker: HTMLElement | null) {
    if (!marker?.parentNode) return;
    const parent = marker.parentNode;
    const index = Array.prototype.indexOf.call(parent.childNodes, marker);
    marker.remove();
    const range = document.createRange();
    range.setStart(parent, Math.max(0, index));
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

// A chip represents the source words in the prompt. Backspace/Delete removes both while leaving
// the source node and its canvas connection untouched. The collapsed caret stays at that boundary.
function removeAdjacentReference(key: string) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const target = adjacentReferenceNode(range, key);
    const parent = target?.parentNode;
    if (!target || !parent) return false;
    const index = Array.prototype.indexOf.call(parent.childNodes, target);
    target.remove();
    range.setStart(parent, Math.max(0, index));
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

function routeCanvasHistoryShortcut(event: KeyboardEvent<HTMLDivElement>, onHistoryStep: Props["onHistoryStep"]) {
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const undo = modifier && !event.altKey && !event.shiftKey && key === "z";
    const redo = modifier && !event.altKey && ((event.shiftKey && key === "z") || (!event.shiftKey && key === "y"));
    if ((!undo && !redo) || !onHistoryStep) return false;
    event.preventDefault();
    onHistoryStep(redo ? "redo" : "undo");
    return true;
}

function historyCaretAffinity(inputType: string): CanvasPromptCaret["affinity"] {
    return inputType === "deleteContentForward" || inputType === "deleteWordForward" || inputType === "deleteSoftLineForward"
        ? "before"
        : "after";
}

function insertPlainTextAtSelection(editor: HTMLElement | null, text: string) {
    if (!editor) return;
    editor.focus();
    const activeSelection = window.getSelection();
    const activeRange = activeSelection?.rangeCount ? activeSelection.getRangeAt(0) : null;
    if (!activeRange || !editor.contains(activeRange.startContainer)) placeCaretAtEnd(editor);
    if (typeof document.execCommand === "function" && document.execCommand("insertText", false, text)) return;
    const selection = window.getSelection();
    const selectedRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const range = selectedRange && editor.contains(selectedRange.startContainer) ? selectedRange : document.createRange();
    if (!selectedRange || !editor.contains(selectedRange.startContainer)) {
        range.selectNodeContents(editor);
        range.collapse(false);
    }
    range.deleteContents();
    const inserted = document.createTextNode(text);
    range.insertNode(inserted);
    range.setStartAfter(inserted);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
}

function copyPromptSelection(event: ClipboardEvent<HTMLDivElement>, editor: HTMLElement | null) {
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;
    const fragment = range.cloneContents();
    const text = projectCanvasPromptDocument(serializePromptEditor(fragment));
    event.preventDefault();
    event.clipboardData.setData("text/plain", text);
}

function showReferenceHover(target: EventTarget | null, onPreview: (preview: ImageHoverPreview | null) => void) {
    const element = target instanceof Element ? target : null;
    if (element?.closest("[data-reference-replace-control]")) {
        onPreview(null);
        return;
    }
    const chip = element?.closest<HTMLElement>("[data-prompt-reference]");
    const image = chip?.querySelector<HTMLImageElement>("img");
    if (!chip || !image?.getAttribute("src") || image.hidden) return;
    onPreview({ url: image.src, rect: chip.getBoundingClientRect(), layer: appPopupLayer(chip) });
}

function hideReferenceHover(target: EventTarget | null, relatedTarget: EventTarget | null, onPreview: (preview: ImageHoverPreview | null) => void) {
    const element = target instanceof Element ? target : null;
    const chip = element?.closest<HTMLElement>("[data-prompt-reference]");
    if (!chip) return;
    if (relatedTarget instanceof Node && chip.contains(relatedTarget)) return;
    onPreview(null);
}

function adjacentReferenceNode(range: Range, key: string) {
    const container = range.startContainer;
    const offset = range.startOffset;
    const previous = key === "Backspace";
    if (container.nodeType === Node.TEXT_NODE) {
        const text = container.textContent || "";
        if ((previous && offset > 0) || (!previous && offset < text.length)) return null;
        return findReferenceSibling(container, previous);
    }
    const children = Array.from(container.childNodes);
    return findReferenceSibling(children[previous ? offset - 1 : offset] || container, previous, true);
}

function findReferenceSibling(node: Node, previous: boolean, includeSelf = false): HTMLElement | null {
    let current: Node | null = includeSelf ? node : previous ? node.previousSibling : node.nextSibling;
    while (current && current.nodeType === Node.TEXT_NODE && !(current.textContent || "").replace(/\uFEFF/g, "")) current = previous ? current.previousSibling : current.nextSibling;
    return current instanceof HTMLElement && (current.dataset.refLabel || current.dataset.promptSnippet) ? current : null;
}

function createCaretAnchor(editor: HTMLElement | null): CanvasResourceMentionAnchorSource {
    const selection = window.getSelection();
    const selectedRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const range = editor && selectedRange && editor.contains(selectedRange.startContainer) ? selectedRange.cloneRange() : null;
    range?.collapse(true);
    const editorRect = editor?.getBoundingClientRect();
    const initialRangeRect = range?.getBoundingClientRect();
    const fallbackOffset = editorRect && initialRangeRect && (initialRangeRect.width || initialRangeRect.height || initialRangeRect.left || initialRangeRect.top)
        ? {
            x: initialRangeRect.left - editorRect.left,
            y: initialRangeRect.top - editorRect.top,
            width: initialRangeRect.width,
            height: initialRangeRect.height,
        }
        : null;
    return {
        getRect: () => {
            if (!editor?.isConnected) return null;
            if (range?.startContainer.isConnected) {
                const rect = range.getBoundingClientRect();
                if (rect.width || rect.height || rect.left || rect.top) return rect;
            }
            // React may replace the text node while the picker is open. Preserve the
            // caret's local offset so the portal still follows the moving prompt.
            const currentEditorRect = editor.getBoundingClientRect();
            return fallbackOffset
                ? new DOMRect(currentEditorRect.left + fallbackOffset.x, currentEditorRect.top + fallbackOffset.y, fallbackOffset.width, fallbackOffset.height)
                : currentEditorRect;
        },
    };
}

function createElementAnchor(element: HTMLElement): CanvasResourceMentionAnchorSource {
    return { getRect: () => element.isConnected ? element.getBoundingClientRect() : null };
}

function ReferenceImageHoverPreview({ preview }: { preview: ImageHoverPreview }) {
    const width = 288;
    const gap = 8;
    const left = clamp(preview.rect.left, 8, window.innerWidth - width - 8);
    const top = preview.rect.bottom + gap + 208 > window.innerHeight ? Math.max(8, preview.rect.top - 208 - gap) : preview.rect.bottom + gap;
    return createPortal(
        <div className="pointer-events-none fixed overflow-hidden rounded-lg shadow-xl" style={{ zIndex: preview.layer, left, top, width }}>
            <CanvasReferenceImagePreview url={preview.url} alt="" />
        </div>,
        document.body,
    );
}

function closestEditor(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest("[contenteditable='true']") || null;
}

function placeCaretAtEnd(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

function clamp(value: number, min: number, max: number) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
}
