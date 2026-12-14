import type { Point } from "../core/types";

/** Unconfirmed points have their own history; they never undo the scene document. */
export class PathDraft {
  points: Point[] = [];
  revision: number | null = null;
  private undone: Point[] = [];
  get history() {
    return { active: this.revision !== null, canUndo: this.points.length > 0, canRedo: this.undone.length > 0 };
  }
  add(point: Point, revision: number) {
    this.revision ??= revision;
    this.points.push(point);
    this.undone = [];
  }
  undo() {
    const point = this.points.pop();
    if (point) this.undone.push(point);
  }
  redo() {
    const point = this.undone.pop();
    if (point) this.points.push(point);
  }
  clear() {
    this.points = [];
    this.undone = [];
    this.revision = null;
  }
  finish() {
    const points = this.points.filter((p, i, all) => !i || Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y) > 0.1);
    const revision = this.revision;
    this.clear();
    return points.length > 1 && revision !== null ? { points, revision } : null;
  }
}
