import { useCallback, useEffect, useRef, useState } from "react";

export type CanvasImageDialogConfirm<Params> = (params: Params, signal: AbortSignal) => Promise<void>;

type CanvasImageDialogSubmitOptions<Params> = {
    open: boolean;
    operationKey: string;
    onClose: () => void;
    onConfirm: CanvasImageDialogConfirm<Params>;
    fallbackError: string;
};

function isAbortError(error: unknown) {
    return (error instanceof DOMException || error instanceof Error) && error.name === "AbortError";
}

function errorMessage(error: unknown, fallbackError: string) {
    return error instanceof Error && error.message ? error.message : fallbackError;
}

/** Keeps an image-tool dialog responsive while its local image operation is running. */
export function useCanvasImageDialogSubmit<Params>({ open, operationKey, onClose, onConfirm, fallbackError }: CanvasImageDialogSubmitOptions<Params>) {
    const controllerRef = useRef<AbortController | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const abortPending = useCallback(() => {
        const controller = controllerRef.current;
        controllerRef.current = null;
        controller?.abort();
        setBusy(false);
    }, []);

    useEffect(() => {
        if (open) setError(null);
        else abortPending();
        return abortPending;
    }, [abortPending, open, operationKey]);

    const cancel = useCallback(() => {
        abortPending();
        onClose();
    }, [abortPending, onClose]);

    const submit = useCallback(
        async (params: Params) => {
            if (!open || controllerRef.current) return;
            const controller = new AbortController();
            controllerRef.current = controller;
            setBusy(true);
            setError(null);
            try {
                await onConfirm(params, controller.signal);
            } catch (reason) {
                if (!controller.signal.aborted && !isAbortError(reason)) setError(errorMessage(reason, fallbackError));
            } finally {
                if (controllerRef.current === controller) {
                    controllerRef.current = null;
                    setBusy(false);
                }
            }
        },
        [fallbackError, onConfirm, open],
    );

    return { busy, error, cancel, submit };
}
