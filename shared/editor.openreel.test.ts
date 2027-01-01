// Ported from Augani/openreel-video packages/core/src/timeline/clip-manager.test.ts,
// timeline/project-duration.test.ts and timeline/timeline-placement.test.ts @367d7e90 (MIT,
// Copyright (c) 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel), adapted to the
// operation model of shared/editor.ts (add_clip, move_clip, trim_clip, split_clip, remove_clip),
// projectDuration and the track lock of shared/features/tracks.ts. Upstream's ClipManager is an
// async class with mutable project state; Amble applies pure operations to a document and
// throws VIDEO_EDITOR_* codes. Behaviour with no Amble equivalent is listed in
// docs/test-inheritance.md (snap grid inside the manager, auto-created placement rows, media
// kinds mixed on one track).
import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  projectDuration,
  type EditorDocument,
  type EditorOperation,
  type VideoAsset,
} from "./editor";

const NOW = "2026-11-02T00:00:00.000Z";

function context() {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => `n${++index}` };
}

function asset(id: string, kind: VideoAsset["kind"] = "video", duration = 20): VideoAsset {
  return {
    id,
    kind,
    name: `${id}.mp4`,
    mime: kind === "audio" ? "audio/mpeg" : "video/mp4",
    bytes: 10,
    duration: kind === "image" ? null : duration,
    width: 1920,
    height: 1080,
    missing: false,
    source: { kind: "store", key: `assets/${id}` },
  };
}

function base(): EditorDocument {
  return { ...defaultEditorDocument(NOW), assets: [asset("vid"), asset("snd", "audio", 30)] };
}

function run(document: EditorDocument, operation: unknown) {
  return applyEditorOperation(document, operation as EditorOperation, context());
}

function withClip(start = 0, duration = 10, extra: Record<string, unknown> = {}) {
  return run(base(), {
    type: "add_clip",
    trackId: "V1",
    assetId: "vid",
    start,
    duration,
    ...extra,
  }).document;
}

const clip = (document: EditorDocument, id: string) => document.clips.find((c) => c.id === id);

describe("addClip (OpenReel ClipManager.addClip)", () => {
  test("adds a clip to a track at a specific time", () => {
    const document = withClip(5, 4);
    expect(document.clips).toHaveLength(1);
    expect(document.clips[0]).toMatchObject({ trackId: "V1", start: 5, duration: 4, inPoint: 0 });
  });

  test("fails when the track is not found", () => {
    expect(() => run(base(), { type: "add_clip", trackId: "nope", assetId: "vid" })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
  });

  test("fails when the track is locked", () => {
    const locked = run(base(), { type: "set_track_state", trackId: "V1", locked: true }).document;
    expect(() => run(locked, { type: "add_clip", trackId: "V1", assetId: "vid", start: 0 })).toThrow(
      "VIDEO_EDITOR_TRACK_LOCKED",
    );
  });

  test("uses the asset length (capped at 30 s) when no duration is given", () => {
    const document = run(base(), { type: "add_clip", trackId: "V1", assetId: "vid" }).document;
    expect(document.clips[0]!.duration).toBe(20);
  });

  test("appends after the last clip when no start is given", () => {
    const first = withClip(0, 4);
    const second = run(first, { type: "add_clip", trackId: "V1", assetId: "vid", duration: 3 });
    expect(second.document.clips[1]!.start).toBe(4);
  });

  test("rejects a negative start, a zero duration and a duration beyond the asset", () => {
    const add = (extra: Record<string, unknown>) => () =>
      run(base(), { type: "add_clip", trackId: "V1", assetId: "vid", ...extra });
    expect(add({ start: -1 })).toThrow();
    expect(add({ start: 0, duration: 0 })).toThrow();
    expect(add({ start: 0, duration: 25 })).toThrow("VIDEO_EDITOR_MEDIA_RANGE");
  });

  test("an empty timeline has zero duration", () => {
    expect(projectDuration(base())).toBe(0);
  });
});

describe("moveClip (OpenReel ClipManager.moveClip)", () => {
  test("fails when the clip is not found", () => {
    expect(() => run(withClip(), { type: "move_clip", clipId: "zz", start: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
  });

  test("fails when the clip's track is locked", () => {
    const document = run(withClip(), { type: "set_track_state", trackId: "V1", locked: true }).document;
    expect(() => run(document, { type: "move_clip", clipId: "n1", start: 3 })).toThrow(
      "VIDEO_EDITOR_TRACK_LOCKED",
    );
  });

  test("fails when the target track is missing", () => {
    expect(() =>
      run(withClip(), { type: "move_clip", clipId: "n1", start: 0, trackId: "nope" }),
    ).toThrow("VIDEO_EDITOR_TRACK_NOT_FOUND");
  });

  test("fails when the target track is locked", () => {
    let document = run(base(), { type: "add_track", kind: "video" }).document;
    document = run(document, { type: "add_clip", trackId: "V1", assetId: "vid", start: 0, duration: 2 }).document;
    document = run(document, { type: "set_track_state", trackId: "V2", locked: true }).document;
    const clipId = document.clips[0]!.id;
    expect(() => run(document, { type: "move_clip", clipId, start: 0, trackId: "V2" })).toThrow(
      "VIDEO_EDITOR_TRACK_LOCKED",
    );
  });

  test("moves a clip within the same track", () => {
    const moved = run(withClip(0, 4), { type: "move_clip", clipId: "n1", start: 7 }).document;
    expect(clip(moved, "n1")).toMatchObject({ start: 7, trackId: "V1" });
  });

  test("moves a clip to another track of the same kind", () => {
    let document = run(base(), { type: "add_track", kind: "video" }).document;
    document = run(document, { type: "add_clip", trackId: "V1", assetId: "vid", start: 0, duration: 2 }).document;
    const clipId = document.clips[0]!.id;
    const moved = run(document, { type: "move_clip", clipId, start: 1, trackId: "V2" }).document;
    expect(clip(moved, clipId)).toMatchObject({ trackId: "V2", start: 1 });
  });

  test("refuses a track of the wrong kind and an overlapping move", () => {
    expect(() =>
      run(withClip(0, 4), { type: "move_clip", clipId: "n1", start: 0, trackId: "A1" }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    const two = run(withClip(0, 4), { type: "add_clip", trackId: "V1", assetId: "vid", start: 6, duration: 3 }).document;
    expect(() => run(two, { type: "move_clip", clipId: "n1", start: 5 })).toThrow("VIDEO_EDITOR_OVERLAP");
  });
});

describe("trimClip (OpenReel ClipManager.trimClip)", () => {
  test("fails when the clip is not found", () => {
    expect(() => run(withClip(), { type: "trim_clip", clipId: "zz", inPoint: 0, duration: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
  });

  test("fails when the track is locked", () => {
    const document = run(withClip(), { type: "set_track_state", trackId: "V1", locked: true }).document;
    expect(() => run(document, { type: "trim_clip", clipId: "n1", inPoint: 1, duration: 4 })).toThrow(
      "VIDEO_EDITOR_TRACK_LOCKED",
    );
  });

  test("trims the in point and the length", () => {
    const trimmed = run(withClip(0, 10), { type: "trim_clip", clipId: "n1", inPoint: 2, duration: 5 }).document;
    expect(clip(trimmed, "n1")).toMatchObject({ inPoint: 2, duration: 5, start: 0 });
  });

  test("never leaves the asset: in point plus length past the end fails", () => {
    expect(() =>
      run(withClip(0, 10), { type: "trim_clip", clipId: "n1", inPoint: 15, duration: 10 }),
    ).toThrow("VIDEO_EDITOR_MEDIA_RANGE");
  });

  test("refuses a length below the minimum", () => {
    expect(() => run(withClip(), { type: "trim_clip", clipId: "n1", inPoint: 0, duration: 0.01 })).toThrow();
  });
});

describe("splitClip (OpenReel ClipManager.splitClip)", () => {
  test("fails when the clip is not found", () => {
    expect(() => run(withClip(), { type: "split_clip", clipId: "zz", at: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
  });

  test("fails when the track is locked", () => {
    const document = run(withClip(), { type: "set_track_state", trackId: "V1", locked: true }).document;
    expect(() => run(document, { type: "split_clip", clipId: "n1", at: 5 })).toThrow(
      "VIDEO_EDITOR_TRACK_LOCKED",
    );
  });

  test("fails when the split time is outside the clip", () => {
    expect(() => run(withClip(2, 6), { type: "split_clip", clipId: "n1", at: 1 })).toThrow(
      "VIDEO_EDITOR_SPLIT_RANGE",
    );
    expect(() => run(withClip(2, 6), { type: "split_clip", clipId: "n1", at: 8 })).toThrow(
      "VIDEO_EDITOR_SPLIT_RANGE",
    );
  });

  test("splits at a valid time into two contiguous clips covering the same media", () => {
    const split = run(withClip(2, 6), { type: "split_clip", clipId: "n1", at: 5 }).document;
    expect(split.clips).toHaveLength(2);
    const [left, right] = split.clips;
    expect(left).toMatchObject({ start: 2, duration: 3, inPoint: 0 });
    expect(right).toMatchObject({ start: 5, duration: 3, inPoint: 3 });
    expect(projectDuration(split)).toBe(8);
  });
});

describe("remove clip (OpenReel ClipManager.deleteClip)", () => {
  test("fails when the clip is not found", () => {
    expect(() => run(withClip(), { type: "remove_clip", clipId: "zz" })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
  });

  test("fails when the track is locked", () => {
    const document = run(withClip(), { type: "set_track_state", trackId: "V1", locked: true }).document;
    expect(() => run(document, { type: "remove_clip", clipId: "n1" })).toThrow(
      "VIDEO_EDITOR_TRACK_LOCKED",
    );
  });

  test("removes the clip from the document", () => {
    const removed = run(withClip(), { type: "remove_clip", clipId: "n1" }).document;
    expect(removed.clips).toHaveLength(0);
  });
});

describe("overlap detection and helpers (OpenReel ClipManager helpers, placement)", () => {
  test("clips that touch do not overlap; clips that cross do", () => {
    const document = withClip(0, 4);
    expect(() =>
      run(document, { type: "add_clip", trackId: "V1", assetId: "vid", start: 4, duration: 2 }),
    ).not.toThrow();
    expect(() =>
      run(document, { type: "add_clip", trackId: "V1", assetId: "vid", start: 3, duration: 2 }),
    ).toThrow("VIDEO_EDITOR_OVERLAP");
  });

  test("a row already holding a clip refuses an overlapping one, an empty row accepts it", () => {
    // Upstream resolveTimelinePlacement reuses the nearest clear row; Amble leaves row choice to
    // the caller, so the same decision is made by trying the target row and then a clear one.
    let document = run(withClip(1, 4), { type: "add_track", kind: "video" }).document;
    expect(() =>
      run(document, { type: "add_clip", trackId: "V1", assetId: "vid", start: 2, duration: 2 }),
    ).toThrow("VIDEO_EDITOR_OVERLAP");
    document = run(document, { type: "add_clip", trackId: "V2", assetId: "vid", start: 2, duration: 2 }).document;
    expect(document.clips.map((c) => c.trackId)).toEqual(["V1", "V2"]);
  });

  test("a document revision is bumped once per applied operation and not for a no-op", () => {
    const document = withClip(0, 4);
    expect(document.revision).toBe(2);
    const same = run(document, { type: "move_clip", clipId: "n1", start: 0 });
    expect(same.changed).toBe(false);
    expect(same.document).toBe(document);
  });
});

describe("projectDuration (OpenReel calculateProjectDuration)", () => {
  test("includes overlay clips when no media clips exist", () => {
    let document = run(base(), { type: "add_title", text: "Hi", start: 2, duration: 5 }).document;
    expect(projectDuration(document)).toBe(7);
    document = run(document, { type: "add_title", text: "Late", start: 7, duration: 3 }).document;
    expect(projectDuration(document)).toBe(10);
  });

  test("is the end of the last clip across all tracks", () => {
    let document = withClip(0, 4);
    document = run(document, { type: "add_clip", trackId: "A1", assetId: "snd", start: 1, duration: 12 }).document;
    expect(projectDuration(document)).toBe(13);
  });
});
