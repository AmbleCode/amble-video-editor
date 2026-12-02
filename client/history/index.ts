import type { EditorSnapshot } from "../../shared/editor";

// Stream F owns this folder: the history panel (list of edits, jump to a point).
export interface HistorySummary {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

export function historySummary(snapshot: EditorSnapshot): HistorySummary {
  return {
    canUndo: snapshot.canUndo,
    canRedo: snapshot.canRedo,
    undoLabel: snapshot.undoLabel,
    redoLabel: snapshot.redoLabel,
  };
}

/**
 * Signed step count for jump_video_history to land on the state right after entry `index`
 * (`-1` means the state before any retained edit). `current` is how many edits are applied.
 */
export function stepsToEntry(current: number, index: number): number {
  return index + 1 - current;
}

export type HistoryRowState = "applied" | "current" | "undone";

/** Where an entry sits relative to the present: applied, the latest applied, or undone. */
export function rowState(current: number, index: number): HistoryRowState {
  if (index >= current) return "undone";
  return index === current - 1 ? "current" : "applied";
}
