import { describe, expect, test } from "vitest";
import type { EditorSnapshot } from "../../shared/editor";
import { historySummary, rowState, stepsToEntry } from "./index";

describe("history panel model", () => {
  test("historySummary copies only the undo and redo state", () => {
    const snapshot = {
      canUndo: true,
      canRedo: false,
      undoLabel: "Split clip",
      redoLabel: null,
      document: {},
    } as unknown as EditorSnapshot;
    expect(historySummary(snapshot)).toEqual({
      canUndo: true,
      canRedo: false,
      undoLabel: "Split clip",
      redoLabel: null,
    });
  });

  test("stepsToEntry is the signed distance to the state right after an entry", () => {
    // Three edits applied: entries 0, 1, 2. Current = 3.
    expect(stepsToEntry(3, 2)).toBe(0); // already there
    expect(stepsToEntry(3, 0)).toBe(-2); // undo twice
    expect(stepsToEntry(3, -1)).toBe(-3); // back to before any edit
    expect(stepsToEntry(1, 4)).toBe(4); // redo four times
  });

  test("rowState marks applied, current and undone rows", () => {
    const states = [0, 1, 2, 3].map((index) => rowState(2, index));
    expect(states).toEqual(["applied", "current", "undone", "undone"]);
    expect([0, 1].map((index) => rowState(0, index))).toEqual(["undone", "undone"]);
  });

  test("jumping to a row lands on the row that is then current", () => {
    for (let current = 0; current <= 4; current += 1)
      for (let target = 0; target < 5; target += 1) {
        const after = current + stepsToEntry(current, target);
        expect(rowState(after, target)).toBe("current");
      }
  });
});
