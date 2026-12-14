export type CanvasVideoCandidate = { identity: string; url: string };

export type CanvasVideoPlaybackState = {
    requestedIdentity: string;
    displayed: CanvasVideoCandidate | null;
    pending: CanvasVideoCandidate | null;
    status: "loading" | "ready" | "error";
    attempt: number;
};

type Source = { identity: string; directUrl: string };

export type CanvasVideoPlaybackEvent =
    | ({ type: "source" } & Source)
    | { type: "resolved"; identity: string; url: string; attempt: number }
    | { type: "ready"; identity: string; url: string }
    | { type: "failed"; identity: string; url: string }
    | { type: "retry"; directUrl: string }
    | { type: "stop" };

function candidate(identity: string, url: string) {
    return url ? { identity, url } : null;
}

export function createCanvasVideoPlaybackState({ identity, directUrl }: Source): CanvasVideoPlaybackState {
    return { requestedIdentity: identity, displayed: null, pending: candidate(identity, directUrl), status: "loading", attempt: 0 };
}

export function reduceCanvasVideoPlayback(state: CanvasVideoPlaybackState, event: CanvasVideoPlaybackEvent): CanvasVideoPlaybackState {
    if (event.type === "stop") return { ...state, displayed: null, pending: null, status: "loading" };
    if (event.type === "source") {
        if (event.identity === state.requestedIdentity) return state;
        // A newly selected result has its own cover. Retaining the previous
        // player here lets its last frame flash underneath that new cover.
        return { requestedIdentity: event.identity, displayed: null, pending: candidate(event.identity, event.directUrl), status: "loading", attempt: 0 };
    }
    if (event.type === "retry") {
        return { ...state, pending: candidate(state.requestedIdentity, event.directUrl), status: "loading", attempt: state.attempt + 1 };
    }
    if (event.identity !== state.requestedIdentity) return state;
    if (event.type === "resolved") {
        if (event.attempt !== state.attempt) return state;
        if (state.displayed?.url === event.url) return { ...state, pending: null, status: "ready" };
        if (state.pending?.url === event.url) return state;
        return { ...state, pending: candidate(event.identity, event.url), status: "loading" };
    }
    if (event.type === "ready") {
        if (state.pending?.identity !== event.identity || state.pending.url !== event.url) return state;
        return { ...state, displayed: state.pending, pending: null, status: "ready" };
    }
    if (state.pending?.identity === event.identity && state.pending.url === event.url) {
        return { ...state, pending: null, status: "error" };
    }
    if (state.displayed?.identity === event.identity && state.displayed.url === event.url) {
        return { ...state, displayed: null, status: "error" };
    }
    if (!event.url) return { ...state, pending: null, status: "error" };
    return state;
}
