import { applyCommands, LIMITS, validateDocument } from "./commands";
import type {
  CommandResult,
  EditorSnapshot,
  SceneDocument,
  SceneEditor,
} from "./types";

export function createSceneEditor(initialDocument: SceneDocument): SceneEditor {
  let document = validateDocument(initialDocument);
  const undoStack: SceneDocument[] = [],
    redoStack: SceneDocument[] = [];
  const listeners = new Set<() => void>();
  let snapshot: EditorSnapshot = Object.freeze({
    document,
    canUndo: false,
    canRedo: false,
    lastAction: "",
  });
  const failure = (error: unknown): CommandResult => ({
    ok: false,
    error: error instanceof Error ? error.message : "操作失败",
    revision: document.revision,
  });
  function publish(
    next: SceneDocument,
    label: string,
    revisionBase = document.revision,
  ): CommandResult {
    if (revisionBase >= Number.MAX_SAFE_INTEGER)
      return failure(new Error("修订号已达到上限"));
    document = Object.freeze({ ...next, revision: revisionBase + 1 });
    snapshot = Object.freeze({
      document,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      lastAction: label,
    });
    // Listener failures must never turn an already committed operation into an apparent failure.
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        console.error("场景订阅通知失败", error);
      }
    }
    return { ok: true, revision: document.revision };
  }
  function pushUndo() {
    undoStack.push(document);
    if (undoStack.length > LIMITS.history) undoStack.shift();
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    execute(commands, label = "修改场景", expectedRevision) {
      if (
        expectedRevision !== undefined &&
        (!Number.isInteger(expectedRevision) ||
          expectedRevision !== document.revision)
      )
        return failure(new Error(`修订冲突：当前为 ${document.revision}`));
      try {
        if (document.revision >= Number.MAX_SAFE_INTEGER)
          throw new Error("修订号已达到上限");
        const next = applyCommands(document, commands);
        pushUndo();
        redoStack.length = 0;
        return publish(next, label);
      } catch (error) {
        return failure(error);
      }
    },
    undo() {
      if (!undoStack.length) return failure(new Error("没有可撤销的操作"));
      if (document.revision >= Number.MAX_SAFE_INTEGER)
        return failure(new Error("修订号已达到上限"));
      const previous = undoStack.pop()!;
      redoStack.push(document);
      return publish(previous, "撤销");
    },
    redo() {
      if (!redoStack.length) return failure(new Error("没有可重做的操作"));
      if (document.revision >= Number.MAX_SAFE_INTEGER)
        return failure(new Error("修订号已达到上限"));
      const next = redoStack.pop()!;
      pushUndo();
      return publish(next, "重做");
    },
    replace(value, label = "载入场景") {
      try {
        const next = validateDocument(value);
        const revisionBase = Math.max(document.revision, next.revision);
        if (revisionBase >= Number.MAX_SAFE_INTEGER)
          throw new Error("修订号已达到上限");
        pushUndo();
        redoStack.length = 0;
        return publish(next, label, revisionBase);
      } catch (error) {
        return failure(error);
      }
    },
  };
}
