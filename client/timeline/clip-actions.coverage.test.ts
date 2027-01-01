import { describe, expect, test } from "vitest";
import type { EditorDocument } from "../../shared/editor";
import {
  closeGaps,
  copySelection,
  cutSelection,
  deleteSelection,
  duplicateSelection,
  pasteAtPlayhead,
  rippleDeleteSelection,
  selectedClips,
  splitSelection,
} from "./clip-actions";
import { edit, fakeApi, fixtureDocument } from "./test-support";

function withSelection(document: EditorDocument, ids: string[], playhead = 0) {
  const fake = fakeApi(document, { selected: ids[0] ?? null, playhead });
  fake.api.store.set({ selectedClipId: ids.at(-1) ?? null, selectedClipIds: ids });
  return fake;
}

describe("clip verbs for the selection", () => {
  const document = fixtureDocument();

  test("selectedClips reads live clips in timeline order", () => {
    const { api } = withSelection(document, ["c2", "c1", "gone"]);
    expect(selectedClips(api).map((clip) => clip.id)).toEqual(["c1", "c2"]);
  });

  test("copy needs a selection and fills the clipboard with a notice", () => {
    const none = withSelection(document, []);
    copySelection(none.api);
    expect(none.api.store.get().notice).toBe("Select a clip to copy.");
    expect(none.api.store.get().clipboard).toBeNull();

    const one = withSelection(document, ["c1"]);
    copySelection(one.api);
    expect(one.api.store.get().notice).toBe("Copied 1 clip.");
    expect(one.api.store.get().clipboard?.map((clip) => clip.id)).toEqual(["c1"]);

    const two = withSelection(document, ["c2", "c1"]);
    copySelection(two.api);
    expect(two.api.store.get().notice).toBe("Copied 2 clips.");
    expect(two.api.store.get().clipboard?.map((clip) => clip.id)).toEqual(["c1", "c2"]);
  });

  test("cut copies then deletes; a locked track keeps its clips and the clipboard", () => {
    const fake = withSelection(document, ["c1"]);
    cutSelection(fake.api);
    expect(fake.api.store.get().clipboard?.map((clip) => clip.id)).toEqual(["c1"]);
    expect(fake.applied).toEqual([{ type: "remove_clip", clipId: "c1" }]);

    const locked = edit(document, { type: "set_track_state", trackId: "V1", locked: true });
    const refused = withSelection(locked, ["c1"]);
    cutSelection(refused.api);
    expect(refused.applied).toEqual([]);
    expect(refused.api.store.get().clipboard).toBeNull();
    expect(refused.api.store.get().error).toBe("VIDEO_EDITOR_TRACK_LOCKED");
  });

  test("delete, ripple delete and duplicate apply one operation or explain why not", () => {
    const fake = withSelection(document, ["c1", "c2"]);
    deleteSelection(fake.api);
    rippleDeleteSelection(fake.api);
    expect(fake.applied).toHaveLength(2);
    expect(fake.applied[0]).toMatchObject({ type: "batch" });
    // Ripple removes the later clip first.
    expect(JSON.stringify(fake.applied[1])).toMatch(/c2.*c1/);

    const empty = withSelection(document, []);
    deleteSelection(empty.api);
    expect(empty.applied).toEqual([]);
    expect(empty.api.store.get().notice).toBe("Select a clip first.");
    duplicateSelection(empty.api);
    expect(empty.applied).toEqual([]);
  });

  test("split cuts only selected clips under the playhead", () => {
    const hit = withSelection(document, ["c1"], 4);
    splitSelection(hit.api);
    expect(hit.applied).toEqual([{ type: "split_clip", clipId: "c1", at: 4 }]);

    const miss = withSelection(document, ["c1"], 11);
    splitSelection(miss.api);
    expect(miss.applied).toEqual([]);
    expect(miss.api.store.get().notice).toMatch(/playhead inside/);

    const edge = withSelection(document, ["c1"], 0.02);
    splitSelection(edge.api);
    expect(edge.applied).toEqual([]);
  });

  test("paste with nothing on the clipboard says so; paste puts clips at the playhead", () => {
    const empty = withSelection(document, ["c1"]);
    pasteAtPlayhead(empty.api);
    expect(empty.applied).toEqual([]);
    expect(empty.api.store.get().notice).not.toBeNull();

    const fake = withSelection(document, ["c1"]);
    copySelection(fake.api);
    pasteAtPlayhead(fake.api, { time: 30, trackId: "V1" });
    expect(fake.applied).toHaveLength(1);
    expect(JSON.stringify(fake.applied[0])).toContain("30");
  });

  test("closeGaps asks for one gap or every gap, and a locked track refuses", () => {
    const fake = withSelection(document, []);
    closeGaps(fake.api, "V1", 11);
    closeGaps(fake.api, "V1", null);
    expect(fake.applied).toEqual([
      { type: "close_gap", trackId: "V1", at: 11 },
      { type: "close_gap", trackId: "V1" },
    ]);
    const locked = edit(document, { type: "set_track_state", trackId: "V1", locked: true });
    const refused = withSelection(locked, []);
    closeGaps(refused.api, "V1", null);
    expect(refused.applied).toEqual([]);
    expect(refused.api.store.get().error).toBe("VIDEO_EDITOR_TRACK_LOCKED");
  });
});
