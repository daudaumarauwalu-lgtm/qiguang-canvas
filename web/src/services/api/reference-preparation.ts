type ReferenceRead<T> = { key?: string; read: (signal: AbortSignal) => Promise<T> };
export type ReferencePreparationProgress = { completed: number; total: number; retryingIndex?: number };
// Same ten-minute material budget as image-storage. Retries share it, never reset it.
export const REFERENCE_PREPARATION_TIMEOUT_MS = 10 * 60 * 1000;
const RETRY_DELAYS_MS = [500, 1500];

function preparationError(error: unknown, count: number, label: string) {
    const raw = error && typeof error === "object" ? error as Record<string, unknown> : {};
    if (typeof raw.code !== "string" || !raw.code.startsWith("CANVAS_ORIGINAL_")) return error;
    const status = typeof raw.status === "number" ? raw.status : undefined;
    const reason = status === 401 ? "登录已失效，请重新登录后重试"
        : status === 403 ? `没有访问${label}的权限，请重新选择素材`
        : status === 404 || status === 410 || raw.code === "CANVAS_ORIGINAL_MISSING" ? `${label}原件不存在，请重新选择或上传素材`
        : raw.code === "CANVAS_ORIGINAL_NETWORK" ? `${label}读取中断，请检查网络后重试`
        : raw.code === "CANVAS_ORIGINAL_HTTP" ? `${label}暂时无法读取，请稍后重试`
        : raw.code === "CANVAS_ORIGINAL_INVALID" && raw.readStage === "encoding" ? `${label}读取失败，请重新选择或上传素材`
        : `未能取得完整的${label}，请重新选择或上传素材`;
    return Object.assign(new Error(`${reason}；尚未提交生成`), {
        code: raw.code.replace("CANVAS_ORIGINAL_", "REFERENCE_PREPARATION_"),
        status, readStage: raw.readStage, sourceKind: raw.sourceKind, count,
    });
}
function transientRead(error: unknown) {
    const raw = error && typeof error === "object" ? error as Record<string, unknown> : {};
    return raw.code === "CANVAS_ORIGINAL_NETWORK" || raw.code === "CANVAS_ORIGINAL_HTTP"
        && typeof raw.status === "number" && (raw.status === 408 || raw.status === 429 || raw.status >= 500 && raw.status <= 599);
}
function waitForRetry(ms: number, signal: AbortSignal) {
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
        signal.addEventListener("abort", abort, { once: true });
    });
}

// One submission only: original keys share encoding, order and duplicates in the
// provider payload stay intact. Two readers bound transient decoded/file buffers.
export async function prepareReferenceDataUrls<T = string>(inputs: ReferenceRead<T>[], parent?: AbortSignal, options?: { referenceLabel?: string; onProgress?: (value: ReferencePreparationProgress) => void }) {
    parent?.throwIfAborted();
    if (!inputs.length) return [];
    const controller = new AbortController();
    const signal = controller.signal;
    const abortFromParent = () => controller.abort(parent?.reason);
    parent?.addEventListener("abort", abortFromParent, { once: true });
    const label = options?.referenceLabel || "参考素材";
    const deadline = setTimeout(() => controller.abort(Object.assign(new Error(`${label}准备超时，请检查网络后重试；尚未提交生成`), {
        code: "REFERENCE_PREPARATION_TIMEOUT", readStage: "preparing", count: inputs.length,
    })), REFERENCE_PREPARATION_TIMEOUT_MS);
    const positions = new Map<string, number>();
    const unique: ReferenceRead<T>[] = [];
    const indices = inputs.map(input => {
        if (input.key && positions.has(input.key)) return positions.get(input.key)!;
        const index = unique.push(input) - 1;
        if (input.key) positions.set(input.key, index);
        return index;
    });
    const values: T[] = [];
    let next = 0, completed = 0;
    const publish = (retryingIndex?: number) => options?.onProgress?.({ completed, total: inputs.length, ...(retryingIndex === undefined ? {} : { retryingIndex }) });
    async function work() {
        while (next < unique.length) {
            signal.throwIfAborted();
            const index = next++;
            for (let attempt = 0; ; attempt++) {
                signal.throwIfAborted();
                try {
                    const value = await unique[index].read(signal);
                    signal.throwIfAborted();
                    values[index] = value;
                    completed += indices.filter(position => position === index).length;
                    publish();
                    break;
                } catch (error) {
                    signal.throwIfAborted();
                    if (!transientRead(error) || attempt >= RETRY_DELAYS_MS.length) throw preparationError(error, inputs.length, label);
                    publish(indices.indexOf(index) + 1);
                    await waitForRetry(RETRY_DELAYS_MS[attempt], signal);
                }
            }
        }
    }
    try {
        signal.throwIfAborted();
        publish();
        await Promise.all(Array.from({ length: Math.min(2, unique.length) }, work));
        return indices.map(index => values[index]);
    } catch (error) {
        controller.abort(error);
        throw error;
    } finally {
        clearTimeout(deadline);
        parent?.removeEventListener("abort", abortFromParent);
        positions.clear(); unique.length = 0; values.length = 0;
    }
}
