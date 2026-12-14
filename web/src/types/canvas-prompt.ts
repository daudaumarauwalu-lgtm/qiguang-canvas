/** Editable prompt content. Labels are display fallbacks; references bind node identity. */
export type CanvasPromptPart =
    | { type: "text"; text: string; literal?: true }
    | { type: "reference"; nodeId: string; label: string }
    | CanvasPromptSnippet;

/** A copy at insertion time, never a live link to the account template. */
export type CanvasPromptSnippet = { type: "snippet"; id: string; title: string; text: string; originalText: string };

export type CanvasPromptDocument = {
    version: 1;
    parts: CanvasPromptPart[];
};

export type CanvasPromptEdit = {
    value: string;
    document: CanvasPromptDocument;
};
