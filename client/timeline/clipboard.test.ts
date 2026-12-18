import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  type EditorDocument,
  type EditorOperation,
  type VideoClip,
} from "../../shared/editor";
import {
  copyClips,
  pasteTarget,
  planCloseGap,
  planDelete,
  planDuplicate,
  planMoveSelection,
  planPaste,
  planRippleDelete,
  planSplit,
  trackAccepts,
} from "./clipboard";
import {
  currentSelection,
  liveSelection,
  modeFor,
  pruneSelection,
  selectClip,
  selectMany,
} from "./selection";

const NOW = "2026-11-02T00:00:00.000Z";

function media(
  id: string,
  trackId: string,
  start: number,
  duration: number,
  assetId = "vid",
): VideoClip {
  return {
    id,
    kind: "media",
    trackId,
    assetId,
    start,
    duration,
    inPoint: 0,
    opacity: 1,
    volume: 1,
    muted: false,
  };
}

function project(): EditorDocument {
  return {
    ...defaultEditorDocument(NOW),
    assets: [
      {
        id: "vid",
        kind: "video",
        name: "v.mp4",
        mime: "video/mp4",
        bytes: 1,
        duration: 60,
        width: 1,
        height: 1,
        missing: false,
        source: { kind: "store", key: "k" },
      },
      {
        id: "snd",
        kind: "audio",
        name: "s.mp3",
        mime: "audio/mpeg",
        bytes: 1,
        duration: 60,
        width: null,
        height: null,
        missing: false,
        source: { kind: "store", key: "k2" },
      },
    ],
    clips: [
      media("a", "V1", 0, 4),
      media("b", "V1", 4, 4),
      media("c", "V1", 10, 2),
      media("s", "A1", 0, 8, "snd"),
    ],
  };
}

const ids = (state: { selectedClipId: string | null; selectedClipIds: readonly string[] }) =>
  currentSelection(state);
const run = (document: EditorDocument, operation: EditorOperation) => {
  let n = 0;
  return applyEditorOperation(document, operation, {
    now: NOW,
    actor: "manual",
    id: () => `p${++n}`,
  });
};

describe("selection model", () => {
  const empty = { selectedClipId: null, selectedClipIds: [] as string[] };

  test("a plain click replaces the selection, null clears it, a missing clip clears it", () => {
    const document = project();
    expect(selectClip(document, empty, "a", "replace")).toEqual({
      selectedClipId: "a",
      selectedClipIds: ["a"],
    });
    const two = selectClip(document, selectClip(document, empty, "a", "replace"), "b", "toggle");
    expect(selectClip(document, two, "c", "replace")).toEqual({
      selectedClipId: "c",
      selectedClipIds: ["c"],
    });
    expect(selectClip(document, two, null, "replace")).toEqual(empty);
    expect(selectClip(document, two, "ghost", "toggle")).toEqual(empty);
  });

  test("ctrl-click toggles a clip in and out, moving the primary clip sensibly", () => {
    const document = project();
    let state = selectClip(document, empty, "a", "replace");
    state = selectClip(document, state, "c", "toggle");
    expect(state).toEqual({ selectedClipId: "c", selectedClipIds: ["a", "c"] });
    state = selectClip(document, state, "a", "toggle");
    expect(state).toEqual({ selectedClipId: "c", selectedClipIds: ["c"] });
    state = selectClip(document, state, "c", "toggle");
    expect(state).toEqual(empty);
    // Removing the primary clip hands the primary role to the last remaining one.
    state = selectMany(["a", "b", "c"]);
    expect(selectClip(document, state, "c", "toggle")).toEqual({
      selectedClipId: "b",
      selectedClipIds: ["a", "b"],
    });
  });

  test("shift-click selects the clips between the primary clip and the target on one track", () => {
    const document = project();
    const anchor = selectClip(document, empty, "a", "replace");
    const range = selectClip(document, anchor, "c", "range");
    expect(new Set(range.selectedClipIds)).toEqual(new Set(["a", "b", "c"]));
    expect(range.selectedClipId).toBe("c");
    const backwards = selectClip(
      document,
      selectClip(document, empty, "c", "replace"),
      "b",
      "range",
    );
    expect(new Set(backwards.selectedClipIds)).toEqual(new Set(["c", "b"]));
    // Another track: the clip is simply added.
    const across = selectClip(document, anchor, "s", "range");
    expect(new Set(across.selectedClipIds)).toEqual(new Set(["a", "s"]));
    // No anchor: behaves like a plain add.
    expect(selectClip(document, empty, "b", "range")).toEqual({
      selectedClipId: "b",
      selectedClipIds: ["b"],
    });
  });

  test("modifier keys map to modes, ctrl/cmd winning over shift", () => {
    expect(modeFor({ shift: false, toggle: false })).toBe("replace");
    expect(modeFor({ shift: true, toggle: false })).toBe("range");
    expect(modeFor({ shift: false, toggle: true })).toBe("toggle");
    expect(modeFor({ shift: true, toggle: true })).toBe("toggle");
  });

  test("currentSelection tolerates code that only sets the primary clip, and stale ids", () => {
    expect(ids({ selectedClipId: null, selectedClipIds: ["a", "b"] })).toEqual([]);
    expect(ids({ selectedClipId: "b", selectedClipIds: [] })).toEqual(["b"]);
    expect(ids({ selectedClipId: "b", selectedClipIds: ["a"] })).toEqual(["b"]);
    expect(ids({ selectedClipId: "b", selectedClipIds: ["a", "b"] })).toEqual(["b", "a"]);
    const document = project();
    expect(
      liveSelection(document, {
        selectedClipId: "ghost",
        selectedClipIds: ["ghost", "c", "a"],
      }).map((clip) => clip.id),
    ).toEqual(["a", "c"]);
    expect(
      liveSelection(document, { selectedClipId: "c", selectedClipIds: ["s", "c", "a"] }).map(
        (clip) => clip.id,
      ),
    ).toEqual(["a", "c", "s"]);
    expect(
      pruneSelection(document, { selectedClipId: "ghost", selectedClipIds: ["ghost", "a", "c"] }),
    ).toEqual({ selectedClipId: "c", selectedClipIds: ["a", "c"] });
  });

  test("selectMany de-duplicates and makes the last clip primary", () => {
    expect(selectMany(["a", "b", "a"])).toEqual({
      selectedClipId: "b",
      selectedClipIds: ["a", "b"],
    });
    expect(selectMany([])).toEqual({ selectedClipId: null, selectedClipIds: [] });
  });
});

describe("clipboard planning", () => {
  test("copyClips orders by start and deep-copies", () => {
    const document = project();
    const copy = copyClips([document.clips[2]!, document.clips[0]!]);
    expect(copy.map((clip) => clip.id)).toEqual(["a", "c"]);
    expect(copy[0]).toEqual(document.clips[0]);
    expect(copy[0]).not.toBe(document.clips[0]);
  });

  test("trackAccepts follows the core rules per clip kind", () => {
    const document = project();
    const [v, a, t] = document.tracks;
    expect(trackAccepts(document, v!, document.clips[0]!)).toBe(true);
    expect(trackAccepts(document, a!, document.clips[0]!)).toBe(false);
    expect(trackAccepts(document, a!, document.clips[3]!)).toBe(true);
    expect(trackAccepts(document, t!, document.clips[0]!)).toBe(false);
    expect(
      trackAccepts(document, v!, { ...document.clips[0]!, assetId: "ghost" } as VideoClip),
    ).toBe(false);
    const layer = {
      id: "l",
      kind: "adjustment",
      trackId: "V1",
      start: 0,
      duration: 1,
      inPoint: 0,
      opacity: 1,
      volume: 0,
      muted: true,
    } as VideoClip;
    expect(trackAccepts(document, v!, layer)).toBe(true);
    expect(trackAccepts(document, t!, layer)).toBe(false);
  });

  test("paste lands at the playhead on the focused track when it fits, else the original track", () => {
    const document = project();
    const clipboard = copyClips([document.clips[0]!]);
    const plan = planPaste(document, clipboard, { playhead: 20, focusedTrackId: "V1" });
    expect(plan).toMatchObject({
      ok: true,
      operation: { type: "paste_clips", start: 20, trackId: "V1" },
    });
    // The focused audio track does not fit a video clip: fall back to the clip's own track.
    expect(pasteTarget(document, clipboard, "A1")).toBe("V1");
    expect(pasteTarget(document, clipboard, null)).toBe("V1");
    // The original track is gone: first compatible track.
    const orphan = [{ ...clipboard[0]!, trackId: "GONE" } as VideoClip];
    expect(pasteTarget(document, orphan, "T1")).toBe("V1");
    expect(pasteTarget(document, orphan, "V1")).toBe("V1");
    // Several source tracks keep their layout.
    expect(
      pasteTarget(document, copyClips([document.clips[0]!, document.clips[3]!]), "V1"),
    ).toBeUndefined();
  });

  test("paste is refused with a reason when nothing was copied, the track is locked or nothing fits", () => {
    const document = project();
    expect(planPaste(document, null, { playhead: 0, focusedTrackId: null })).toMatchObject({
      ok: false,
    });
    expect(planPaste(document, [], { playhead: 0, focusedTrackId: null })).toMatchObject({
      ok: false,
    });
    const locked = {
      ...document,
      tracks: document.tracks.map((track) =>
        track.id === "V1" ? Object.assign({}, track, { locked: true }) : track,
      ),
    } as EditorDocument;
    expect(
      planPaste(locked, copyClips([document.clips[0]!]), { playhead: 20, focusedTrackId: "V1" }),
    ).toMatchObject({ ok: false, code: "VIDEO_EDITOR_TRACK_LOCKED" });
    const noFit = {
      ...document,
      tracks: document.tracks.filter((track) => track.kind !== "video"),
      clips: [],
    } as EditorDocument;
    expect(
      planPaste(noFit, [document.clips[0]!], { playhead: 0, focusedTrackId: null }),
    ).toMatchObject({ ok: false, code: "VIDEO_EDITOR_TRACK_KIND" });
  });

  test("copy, then paste through the real reducer, gives the clip a new id at the playhead", () => {
    const document = project();
    const plan = planPaste(document, copyClips([document.clips[1]!]), {
      playhead: 30,
      focusedTrackId: "V1",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const result = run(document, plan.operation);
    const pasted = result.document.clips.at(-1)!;
    expect(pasted).toMatchObject({
      id: "p1",
      trackId: "V1",
      start: 30,
      duration: 4,
      assetId: "vid",
    });
    expect(result.document.clips).toHaveLength(5);
  });

  test("cut is a copy plus a delete: removing then pasting moves the clip", () => {
    const document = project();
    const clips = [document.clips[2]!];
    const stash = copyClips(clips);
    const del = planDelete(document, clips);
    expect(del).toEqual({ ok: true, operation: { type: "remove_clip", clipId: "c" } });
    const cut = run(document, (del as { ok: true; operation: EditorOperation }).operation).document;
    const plan = planPaste(cut, stash, { playhead: 12, focusedTrackId: "V1" });
    expect(plan.ok).toBe(true);
    const pasted = run(cut, (plan as { ok: true; operation: EditorOperation }).operation).document;
    expect(pasted.clips.find((clip) => clip.id === "p1")).toMatchObject({
      start: 12,
      duration: 2,
      trackId: "V1",
    });
    expect(pasted.clips.find((clip) => clip.id === "c")).toBeUndefined();
  });

  test("multi-clip delete and ripple delete batch in the right order and respect locks and the batch limit", () => {
    const document = project();
    const two = [document.clips[0]!, document.clips[2]!];
    expect(planDelete(document, two)).toMatchObject({ ok: true, operation: { type: "batch" } });
    const ripple = planRippleDelete(document, two);
    expect(ripple).toMatchObject({
      ok: true,
      operation: { type: "batch", operations: [{ clipId: "c" }, { clipId: "a" }] },
    });
    const result = run(
      document,
      (ripple as { ok: true; operation: EditorOperation }).operation,
    ).document;
    expect(
      result.clips.filter((clip) => clip.trackId === "V1").map((clip) => [clip.id, clip.start]),
    ).toEqual([["b", 0]]);
    const locked = {
      ...document,
      tracks: document.tracks.map((track) =>
        track.id === "V1" ? Object.assign({}, track, { locked: true }) : track,
      ),
    } as EditorDocument;
    expect(planDelete(locked, two)).toMatchObject({ ok: false, code: "VIDEO_EDITOR_TRACK_LOCKED" });
    expect(planDelete(document, [])).toMatchObject({ ok: false });
    const many = Array.from({ length: 21 }, (_, index) => media(`m${index}`, "V1", index, 1));
    expect(planDelete({ ...document, clips: many }, many)).toMatchObject({
      ok: false,
      code: "VIDEO_EDITOR_SELECTION_LIMIT",
    });
  });

  test("split cuts every selected clip under the playhead and nothing else", () => {
    const document = project();
    const all = document.clips;
    const plan = planSplit(document, all, 2);
    expect(plan).toMatchObject({
      ok: true,
      operation: {
        type: "batch",
        operations: [
          { clipId: "a", at: 2 },
          { clipId: "s", at: 2 },
        ],
      },
    });
    expect(planSplit(document, all, 9)).toMatchObject({ ok: false });
    expect(planSplit(document, [document.clips[0]!], 0.01)).toMatchObject({ ok: false });
    const single = planSplit(document, [document.clips[0]!], 2);
    expect(single).toMatchObject({
      ok: true,
      operation: { type: "split_clip", clipId: "a", at: 2 },
    });
  });

  test("duplicate is one duplicate_clip for a clip and a pasted block after the selection for several", () => {
    const document = project();
    expect(planDuplicate(document, [document.clips[2]!])).toEqual({
      ok: true,
      operation: { type: "duplicate_clip", clipId: "c" },
    });
    const block = planDuplicate(document, [document.clips[2]!, document.clips[3]!]);
    expect(block).toMatchObject({ ok: true, operation: { type: "paste_clips", start: 12 } });
    const result = run(
      document,
      (block as { ok: true; operation: EditorOperation }).operation,
    ).document;
    // The block keeps its relative timing: the audio clip (earliest) lands at 12, the video clip 10s later.
    expect(result.clips.slice(4).map((clip) => [clip.trackId, clip.start])).toEqual([
      ["A1", 12],
      ["V1", 22],
    ]);
    expect(planDuplicate(document, [])).toMatchObject({ ok: false });
  });

  test("moving a selection keeps relative offsets; a single clip uses move_clip", () => {
    const document = project();
    expect(planMoveSelection(document, [document.clips[2]!], { offset: 2 })).toEqual({
      ok: true,
      operation: { type: "move_clip", clipId: "c", start: 12 },
    });
    const plan = planMoveSelection(document, [document.clips[1]!, document.clips[2]!], {
      offset: 3,
    });
    expect(plan).toMatchObject({
      ok: true,
      operation: { type: "move_clips", clipIds: ["b", "c"], offset: 3 },
    });
    expect(
      run(
        document,
        (plan as { ok: true; operation: EditorOperation }).operation,
      ).document.clips.map((clip) => clip.start),
    ).toEqual([0, 7, 13, 0]);
    expect(planMoveSelection(document, [document.clips[0]!], { offset: -9 })).toMatchObject({
      ok: true,
      operation: { start: 0 },
    });
  });

  test("close gap plans carry the time only when given and respect locks", () => {
    const document = project();
    expect(planCloseGap(document, "V1", 9)).toEqual({
      ok: true,
      operation: { type: "close_gap", trackId: "V1", at: 9 },
    });
    expect(planCloseGap(document, "V1", null)).toEqual({
      ok: true,
      operation: { type: "close_gap", trackId: "V1" },
    });
    const locked = {
      ...document,
      tracks: document.tracks.map((track) =>
        track.id === "V1" ? Object.assign({}, track, { locked: true }) : track,
      ),
    } as EditorDocument;
    expect(planCloseGap(locked, "V1", null)).toMatchObject({
      ok: false,
      code: "VIDEO_EDITOR_TRACK_LOCKED",
    });
  });
});
