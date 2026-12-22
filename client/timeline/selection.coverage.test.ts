import { describe, expect, test } from "vitest";
import {
  currentSelection,
  liveSelection,
  modeFor,
  pruneSelection,
  selectClip,
  selectMany,
} from "./selection";
import { fixtureDocument } from "./test-support";

const doc = fixtureDocument(); // V1: c1 [0,10), c2 [12,18); A1: a1; T1: t1
const none = { selectedClipId: null, selectedClipIds: [] as string[] };

describe("selection model", () => {
  test("modeFor gives toggle priority over range", () => {
    expect(modeFor({ shift: false, toggle: false })).toBe("replace");
    expect(modeFor({ shift: true, toggle: false })).toBe("range");
    expect(modeFor({ shift: false, toggle: true })).toBe("toggle");
    expect(modeFor({ shift: true, toggle: true })).toBe("toggle");
  });

  test("currentSelection reconciles the primary id with the list", () => {
    expect(currentSelection(none)).toEqual([]);
    expect(currentSelection({ selectedClipId: null, selectedClipIds: ["x"] })).toEqual([]);
    expect(currentSelection({ selectedClipId: "a", selectedClipIds: [] })).toEqual(["a"]);
    expect(currentSelection({ selectedClipId: "b", selectedClipIds: ["a", "b", "c"] })).toEqual([
      "b",
      "a",
      "c",
    ]);
  });

  test("liveSelection drops missing clips and orders by track then start", () => {
    const live = liveSelection(doc, {
      selectedClipId: "t1",
      selectedClipIds: ["t1", "c2", "ghost", "a1", "c1"],
    });
    expect(live.map((clip) => clip.id)).toEqual(["c1", "c2", "a1", "t1"]);
  });

  test("replace selects exactly one clip; null or unknown clears", () => {
    expect(selectClip(doc, none, "c1", "replace")).toEqual({
      selectedClipId: "c1",
      selectedClipIds: ["c1"],
    });
    expect(selectClip(doc, selectMany(["c1", "c2"]), null, "replace")).toEqual(none);
    expect(selectClip(doc, selectMany(["c1"]), "ghost", "toggle")).toEqual(none);
  });

  test("toggle adds, then removes, and picks a new primary", () => {
    let state = selectClip(doc, none, "c1", "replace");
    state = selectClip(doc, state, "c2", "toggle");
    expect(state.selectedClipIds).toEqual(["c1", "c2"]);
    expect(state.selectedClipId).toBe("c2");
    state = selectClip(doc, state, "c2", "toggle");
    expect(state).toEqual({ selectedClipId: "c1", selectedClipIds: ["c1"] });
    state = selectClip(doc, state, "c1", "toggle");
    expect(state).toEqual(none);
  });

  test("toggling a non-primary clip off keeps the primary", () => {
    const state = selectClip(doc, selectMany(["c1", "c2", "a1"]), "c1", "toggle");
    expect(state.selectedClipId).toBe("a1");
    expect(state.selectedClipIds).not.toContain("c1");
  });

  test("range selects clips on the same track between the anchor and the target", () => {
    const state = selectClip(doc, selectClip(doc, none, "c1", "replace"), "c2", "range");
    expect([...state.selectedClipIds].sort()).toEqual(["c1", "c2"]);
    expect(state.selectedClipId).toBe("c2");
  });

  test("range across tracks, or with no anchor, just adds the clip", () => {
    const across = selectClip(doc, selectClip(doc, none, "c1", "replace"), "a1", "range");
    expect(across.selectedClipIds).toEqual(["c1", "a1"]);
    expect(selectClip(doc, none, "c2", "range")).toEqual({
      selectedClipId: "c2",
      selectedClipIds: ["c2"],
    });
  });

  test("selectMany de-duplicates and makes the last primary", () => {
    expect(selectMany(["a", "b", "a"])).toEqual({ selectedClipId: "b", selectedClipIds: ["a", "b"] });
    expect(selectMany([])).toEqual(none);
  });

  test("pruneSelection removes deleted clips and repairs the primary", () => {
    expect(
      pruneSelection(doc, { selectedClipId: "ghost", selectedClipIds: ["ghost", "c1", "c2"] }),
    ).toEqual({ selectedClipId: "c2", selectedClipIds: ["c1", "c2"] });
    expect(pruneSelection(doc, { selectedClipId: "ghost", selectedClipIds: ["ghost"] })).toEqual(none);
    expect(pruneSelection(doc, selectMany(["c1"]))).toEqual({
      selectedClipId: "c1",
      selectedClipIds: ["c1"],
    });
  });
});
