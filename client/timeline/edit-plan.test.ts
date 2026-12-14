import { describe, expect, test } from "vitest";
import { applyEditorOperation, type EditorDocument, type VideoClip } from "../../shared/editor";
import {
  fitInGap,
  minClipSeconds,
  planMove,
  planNudge,
  planSplit,
  planTrim,
  planTrimToTime,
  previewRejection,
  trackAccepts,
} from "./edit-plan";
import { collectSnapPoints } from "./snap";
import { context, fixtureDocument } from "./test-support";

const clip = (document: EditorDocument, id: string): VideoClip =>
  document.clips.find((c) => c.id === id)!;

function withSecondVideoTrack(document: EditorDocument, locked = false): EditorDocument {
  return {
    ...document,
    tracks: [
      ...document.tracks,
      {
        id: "V2",
        kind: "video",
        name: "Video 2",
        muted: false,
        hidden: false,
        ...(locked ? { locked: true } : {}),
      },
    ],
  };
}

function lockTrack(document: EditorDocument, trackId: string): EditorDocument {
  return {
    ...document,
    tracks: document.tracks.map((t) => (t.id === trackId ? { ...t, locked: true } : t)),
  };
}

/** Applies a planned operation the way the server would and returns the result. */
function commit(document: EditorDocument, operation: Parameters<typeof applyEditorOperation>[1]) {
  return applyEditorOperation(document, operation, context(["x1", "x2", "x3"]));
}

describe("fitInGap", () => {
  const blocks = [
    { start: 2, end: 4 },
    { start: 10, end: 12 },
  ];
  test("keeps the desired start when it fits", () => {
    expect(fitInGap(blocks, 3, 5)).toBe(5);
  });
  test("slides to the nearest gap that is large enough", () => {
    expect(fitInGap(blocks, 3, 9)).toBe(7);
    expect(fitInGap(blocks, 3, 2.5)).toBe(4);
    expect(fitInGap(blocks, 7, 2)).toBe(12);
  });
  test("never goes before zero", () => {
    expect(fitInGap([], 3, 0)).toBe(0);
    expect(fitInGap([{ start: 0, end: 2 }], 1, 0)).toBe(2);
  });
});

describe("planMove", () => {
  test("a free move produces one move_clip and no rejection", () => {
    const document = fixtureDocument();
    const plan = planMove(document, "c1", { start: 1 })!;
    expect(plan.operation).toEqual({ type: "move_clip", clipId: "c1", start: 1 });
    expect(plan.rejection).toBeNull();
    expect(clip(commit(document, plan.operation!).document, "c1").start).toBe(1);
  });

  test("dropping onto a neighbour slides to the nearest free gap instead of overlapping", () => {
    const document = fixtureDocument();
    const plan = planMove(document, "c1", { start: 5 })!;
    expect(plan.start).toBe(2);
    expect(plan.rejection).toBeNull();
  });

  test("nothing changes when the clip lands where it started", () => {
    const plan = planMove(fixtureDocument(), "c1", { start: 0 })!;
    expect(plan.operation).toBeNull();
    expect(plan.start).toBe(0);
    expect(planMove(fixtureDocument(), "c1", { start: 0.0000001 })!.operation).toBeNull();
  });

  test("never moves before time zero", () => {
    expect(planMove(fixtureDocument(), "a1", { start: -5 })!.start).toBe(0);
  });

  test("snaps either edge to a clip edge, the playhead, a marker or the range", () => {
    const document = fixtureDocument();
    const points = collectSnapPoints(document, { playhead: 0, excludeClipIds: ["a1"] });
    const plan = planMove(document, "a1", { start: 1.96, snap: { points, threshold: 0.2 } })!;
    expect(plan.start).toBe(2);
    expect(plan.snap).toEqual({ time: 2, kind: "clip" });
    // The clip's end edge (8 + 1.96 - 0 = 9.96) is what lands on the clip end at 10.
    const end = planMove(document, "a1", {
      start: 2.05,
      snap: { points: [{ time: 10, kind: "marker" }], threshold: 0.2 },
    })!;
    expect(end.start).toBe(2);
    expect(end.snap).toEqual({ time: 10, kind: "marker" });
  });

  test("a snap that would overlap is dropped together with the guide", () => {
    const document = fixtureDocument();
    const plan = planMove(document, "c1", {
      start: 3,
      snap: { points: [{ time: 3.1, kind: "marker" }], threshold: 0.2 },
    })!;
    expect(plan.start).toBe(2);
    expect(plan.snap).toBeNull();
  });

  test("moves between compatible tracks and reports the new track", () => {
    const document = withSecondVideoTrack(fixtureDocument());
    const plan = planMove(document, "c2", { start: 12, trackId: "V2" })!;
    expect(plan.trackId).toBe("V2");
    expect(plan.operation).toEqual({ type: "move_clip", clipId: "c2", start: 12, trackId: "V2" });
    expect(plan.rejection).toBeNull();
    expect(
      commit(document, plan.operation!).document.clips.find((c) => c.id === "c2")!.trackId,
    ).toBe("V2");
  });

  test("refuses incompatible tracks (video onto audio or title) and stays put", () => {
    const document = fixtureDocument();
    const audio = planMove(document, "c1", { start: 1, trackId: "A1" })!;
    expect(audio.trackId).toBe("V1");
    expect(audio.refusedTrack).toBe("kind");
    const title = planMove(document, "c1", { start: 1, trackId: "T1" })!;
    expect(title.refusedTrack).toBe("kind");
    const onVideo = planMove(document, "t1", { start: 2, trackId: "V1" })!;
    expect(onVideo.refusedTrack).toBe("kind");
  });

  test("refuses a locked target track", () => {
    const document = withSecondVideoTrack(fixtureDocument(), true);
    const plan = planMove(document, "c2", { start: 12, trackId: "V2" })!;
    expect(plan.refusedTrack).toBe("locked");
    expect(plan.trackId).toBe("V1");
    expect(plan.operation).toBeNull();
  });

  test("returns null for an unknown clip", () => {
    expect(planMove(fixtureDocument(), "nope", { start: 1 })).toBeNull();
  });

  test("track rules mirror core for titles, media and the audio track", () => {
    const document = fixtureDocument();
    const [v1, a1, t1] = document.tracks;
    expect(trackAccepts(document, clip(document, "c1"), v1!)).toBe(true);
    expect(trackAccepts(document, clip(document, "c1"), a1!)).toBe(false);
    expect(trackAccepts(document, clip(document, "a1"), a1!)).toBe(true);
    expect(trackAccepts(document, clip(document, "t1"), t1!)).toBe(true);
    expect(trackAccepts(document, clip(document, "t1"), v1!)).toBe(false);
  });
});

describe("planTrim", () => {
  test("trimming the end shortens the clip and keeps its source in-point", () => {
    const document = fixtureDocument();
    const plan = planTrim(document, "c1", "end", 7.3)!;
    expect(plan.operation).toEqual({ type: "trim_clip", clipId: "c1", inPoint: 0, duration: 7.3 });
    expect(plan.rejection).toBeNull();
  });

  test("the end stops at the next clip on the track", () => {
    const plan = planTrim(fixtureDocument(), "c1", "end", 14)!;
    expect(plan.duration).toBe(12);
  });

  test("the end stops at the end of the source media", () => {
    const document = fixtureDocument();
    const plan = planTrim(document, "c2", "end", 40)!;
    // c2 plays source 4.. of a 20 s asset, so it can be at most 16 s long.
    expect(plan.duration).toBe(16);
    expect(plan.rejection).toBeNull();
    expect(commit(document, plan.operation!).changed).toBe(true);
  });

  test("a clip never gets shorter than one frame", () => {
    const document = fixtureDocument();
    const plan = planTrim(document, "c1", "end", -3)!;
    expect(plan.duration).toBe(minClipSeconds(document.fps));
    const start = planTrim(document, "c1", "start", 99)!;
    expect(start.duration).toBeCloseTo(minClipSeconds(document.fps));
  });

  test("trimming the start moves the in-point and the start together, as one batch", () => {
    const document = fixtureDocument();
    const plan = planTrim(document, "c2", "start", 14)!;
    expect(plan).toMatchObject({ start: 14, inPoint: 6, duration: 4 });
    expect(plan.operation).toEqual({
      type: "batch",
      operations: [
        { type: "trim_clip", clipId: "c2", inPoint: 6, duration: 4 },
        { type: "move_clip", clipId: "c2", start: 14 },
      ],
    });
    const result = commit(document, plan.operation!);
    expect(result.document.revision).toBe(document.revision + 1);
    expect(clip(result.document, "c2")).toMatchObject({ start: 14, inPoint: 6, duration: 4 });
  });

  test("extending the start left reveals earlier source and stops at the previous clip", () => {
    const document = fixtureDocument();
    const plan = planTrim(document, "c2", "start", 9)!;
    // The previous clip ends at 10, so the start cannot go earlier.
    expect(plan).toMatchObject({ start: 10, inPoint: 2, duration: 8 });
    expect(
      (plan.operation as { operations: Array<{ type: string }> }).operations.map((o) => o.type),
    ).toEqual(["move_clip", "trim_clip"]);
    expect(plan.rejection).toBeNull();
    expect(clip(commit(document, plan.operation!).document, "c2")).toMatchObject({
      start: 10,
      inPoint: 2,
      duration: 8,
    });
  });

  test("the start cannot extend past the beginning of the source media", () => {
    const document = fixtureDocument();
    // c1 starts at 0 with in-point 0: nothing earlier exists.
    expect(planTrim(document, "c1", "start", -2)!.operation).toBeNull();
  });

  test("a sped-up clip trims by source span", () => {
    const base = fixtureDocument();
    const document: EditorDocument = {
      ...base,
      clips: base.clips.map((c) =>
        c.id === "c1" && c.kind === "media" ? Object.assign({}, c, { speed: 2 }) : c,
      ),
    };
    const plan = planTrim(document, "c1", "start", 2)!;
    expect(plan).toMatchObject({ start: 2, inPoint: 4, duration: 8 });
    expect(plan.rejection).toBeNull();
    // At 2x the clip already consumes the whole 20 s asset, so it cannot be extended.
    expect(planTrim(document, "c1", "end", 11)!.operation).toBeNull();
  });

  test("overlay clips have no source: only start and duration change", () => {
    const document = fixtureDocument();
    const plan = planTrim(document, "t1", "start", 1)!;
    expect(plan).toMatchObject({ start: 1, inPoint: 0, duration: 4 });
    expect(plan.rejection).toBeNull();
    expect(clip(commit(document, plan.operation!).document, "t1")).toMatchObject({
      start: 1,
      duration: 4,
      inPoint: 0,
    });
  });

  test("snaps the dragged edge to a snap point and reports it", () => {
    const document = fixtureDocument();
    const points = collectSnapPoints(document, { playhead: 6, excludeClipIds: ["a1"] });
    const plan = planTrim(document, "a1", "end", 5.9, { points, threshold: 0.2 })!;
    expect(plan.duration).toBe(6);
    expect(plan.snap).toEqual({ time: 6, kind: "playhead" });
  });

  test("returns null for an unknown clip and no operation when nothing moved", () => {
    expect(planTrim(fixtureDocument(), "nope", "end", 3)).toBeNull();
    expect(planTrim(fixtureDocument(), "c1", "end", 10)!.operation).toBeNull();
  });
});

describe("trim to playhead (Q and W)", () => {
  test("trims the chosen edge inward to the playhead", () => {
    const document = fixtureDocument();
    expect(planTrimToTime(document, "c1", "start", 4)!.operation).toMatchObject({ type: "batch" });
    expect(planTrimToTime(document, "c1", "end", 4)!.operation).toEqual({
      type: "trim_clip",
      clipId: "c1",
      inPoint: 0,
      duration: 4,
    });
  });

  test("does nothing when the playhead is outside the clip or on its edge", () => {
    const document = fixtureDocument();
    expect(planTrimToTime(document, "c1", "end", 11)).toBeNull();
    expect(planTrimToTime(document, "c1", "start", 0)).toBeNull();
    expect(planTrimToTime(document, "c1", "end", 10)).toBeNull();
  });

  test("does nothing on a locked track", () => {
    expect(planTrimToTime(lockTrack(fixtureDocument(), "V1"), "c1", "end", 4)).toBeNull();
  });
});

describe("planSplit (S)", () => {
  test("splits the selected clip when the playhead is inside it", () => {
    expect(planSplit(fixtureDocument(), 4, "c1")).toEqual({
      type: "split_clip",
      clipId: "c1",
      at: 4,
    });
  });

  test("with no usable selection splits every clip under the playhead in one batch", () => {
    const document = fixtureDocument();
    const operation = planSplit(document, 3, null)!;
    expect(operation.type).toBe("batch");
    const result = commit(document, operation);
    expect(result.document.clips.length).toBe(document.clips.length + 3);
    expect(result.document.revision).toBe(document.revision + 1);
    // A selected clip the playhead is not inside falls back to the clips that are.
    expect(planSplit(document, 3, "c2")!.type).toBe("batch");
  });

  test("skips locked tracks and slivers", () => {
    const locked = lockTrack(fixtureDocument(), "A1");
    const operation = planSplit(locked, 3, null)!;
    expect(
      (operation as { operations: Array<{ clipId: string }> }).operations
        .map((o) => o.clipId)
        .sort(),
    ).toEqual(["c1", "t1"]);
    expect(planSplit(fixtureDocument(), 0.02, null)).toBeNull();
    expect(planSplit(fixtureDocument(), 11, null)).toBeNull();
    expect(planSplit(lockTrack(fixtureDocument(), "V1"), 4, "c1")).toBeNull();
  });
});

describe("planNudge", () => {
  test("moves by the requested amount without snapping", () => {
    const plan = planNudge(fixtureDocument(), "c1", 1)!;
    expect(plan.operation).toEqual({ type: "move_clip", clipId: "c1", start: 1 });
  });

  test("bumps into the nearest free slot, and refuses on a locked track", () => {
    expect(planNudge(fixtureDocument(), "c2", -3)!.start).toBe(10);
    expect(planNudge(lockTrack(fixtureDocument(), "V1"), "c1", 1)).toBeNull();
  });
});

describe("previewRejection", () => {
  test("reports the core error code an operation would hit", () => {
    const document = fixtureDocument();
    expect(previewRejection(document, { type: "move_clip", clipId: "c1", start: 5 })).toBe(
      "VIDEO_EDITOR_OVERLAP",
    );
    expect(previewRejection(document, { type: "move_clip", clipId: "c1", start: 1 })).toBeNull();
    expect(previewRejection(document, { type: "move_clip", clipId: "zz", start: 1 })).toBe(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
  });
});
