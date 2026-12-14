import { describe, expect, test } from "vitest";
import { buildVideoCapabilities } from "../capabilities";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
  type EditorOperation,
  type VideoAsset,
  type VideoClip,
} from "../editor";
import { applyVideoEditDescription } from "../actions/editing";
import { EDITOR_FEATURES } from "./index";
import { assertLockedTracksUntouched, hasSolo, isTrackAudible, isTrackVisible } from "./tracks";

const NOW = "2026-11-02T00:00:00.000Z";

function context(prefix = "n") {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => `${prefix}${++index}` };
}

function asset(id: string, kind: VideoAsset["kind"] = "video", duration = 20): VideoAsset {
  return {
    id,
    kind,
    name: `${id}.${kind === "audio" ? "mp3" : "mp4"}`,
    mime: kind === "audio" ? "audio/mpeg" : kind === "image" ? "image/png" : "video/mp4",
    bytes: 10,
    duration: kind === "image" ? null : duration,
    width: 1920,
    height: 1080,
    missing: false,
    source: { kind: "store", key: `assets/${id}` },
  };
}

function media(
  id: string,
  trackId: string,
  start: number,
  duration: number,
  extra: Partial<VideoClip> = {},
) {
  return {
    id,
    kind: "media",
    trackId,
    assetId: trackId.startsWith("A") ? "snd" : "vid",
    start,
    duration,
    inPoint: 0,
    opacity: 1,
    volume: 1,
    muted: false,
    ...extra,
  } as VideoClip;
}

function onTrack(document: EditorDocument, clipId: string, trackId: string): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((clip) =>
      clip.id === clipId ? { ...clip, trackId } : clip,
    ) as VideoClip[],
  };
}

/** V1: c1 0-4, c2 4-8, c3 10-13; A1: a1 0-6; T1: t1 2-4. */
function project(): EditorDocument {
  return {
    ...defaultEditorDocument(NOW),
    assets: [asset("vid"), asset("snd", "audio", 30), asset("img", "image")],
    clips: [
      media("c1", "V1", 0, 4),
      media("c2", "V1", 4, 4, { inPoint: 4 }),
      media("c3", "V1", 10, 3),
      media("a1", "A1", 0, 6),
      {
        id: "t1",
        kind: "title",
        trackId: "T1",
        title: {
          text: "Hi",
          fontSize: 64,
          color: "#ffffff",
          background: "#000000",
          position: "bottom",
        },
        start: 2,
        duration: 2,
        inPoint: 0,
        opacity: 1,
        volume: 0,
        muted: true,
      },
    ],
  };
}

function run(document: EditorDocument, operation: unknown, ids = "n") {
  return applyEditorOperation(document, operation as EditorOperation, context(ids));
}
const clipOf = (document: EditorDocument, id: string) =>
  document.clips.find((clip) => clip.id === id)!;
const startOf = (document: EditorDocument, id: string) => clipOf(document, id).start;

describe("tracks: add, remove, reorder", () => {
  test("add_track appends a track with the next free id and a default name", () => {
    const result = run(project(), { type: "add_track", kind: "video" });
    expect(result.document.tracks.at(-1)).toMatchObject({
      id: "V2",
      kind: "video",
      name: "Video 2",
      muted: false,
      hidden: false,
    });
    expect(result.document.revision).toBe(2);
    expect(result.label).toBe("Add track Video 2");
    const again = run(result.document, {
      type: "add_track",
      kind: "audio",
      name: "Music",
      index: 0,
    });
    expect(again.document.tracks.map((track) => track.id)).toEqual(["A2", "V1", "A1", "T1", "V2"]);
    expect(again.document.tracks[0]).toMatchObject({ name: "Music" });
  });

  test("ids of removed tracks are reused and never collide", () => {
    let document = run(project(), { type: "add_track", kind: "video" }).document;
    document = run(document, { type: "add_track", kind: "video" }).document;
    expect(document.tracks.map((track) => track.id)).toEqual(["V1", "A1", "T1", "V2", "V3"]);
    document = run(document, { type: "remove_track", trackId: "V2" }).document;
    document = run(document, { type: "add_track", kind: "video" }).document;
    expect(new Set(document.tracks.map((track) => track.id)).size).toBe(document.tracks.length);
  });

  test("the 12 track limit is strict", () => {
    let document = project();
    for (let count = document.tracks.length; count < 12; count += 1) {
      document = run(document, { type: "add_track", kind: "audio" }).document;
    }
    expect(document.tracks).toHaveLength(12);
    expect(() => run(document, { type: "add_track", kind: "video" })).toThrow(
      "VIDEO_EDITOR_TRACK_LIMIT",
    );
  });

  test("add_track rejects an index past the end and an empty name", () => {
    expect(() => run(project(), { type: "add_track", kind: "video", index: 9 })).toThrow(
      "VIDEO_EDITOR_TRACK_INDEX",
    );
    expect(
      editorOperationSchema.safeParse({ type: "add_track", kind: "video", name: "" }).success,
    ).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "add_track", kind: "mixer" }).success).toBe(
      false,
    );
  });

  test("remove_track refuses a track with clips unless deleteClips is set", () => {
    expect(() => run(project(), { type: "remove_track", trackId: "V1" })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_EMPTY",
    );
    const removed = run(project(), { type: "remove_track", trackId: "V1", deleteClips: true });
    expect(removed.document.tracks.map((track) => track.id)).toEqual(["A1", "T1"]);
    expect(removed.document.clips.map((clip) => clip.id)).toEqual(["a1", "t1"]);
    const empty = run(run(project(), { type: "add_track", kind: "video" }).document, {
      type: "remove_track",
      trackId: "V2",
    });
    expect(empty.document.tracks.map((track) => track.id)).toEqual(["V1", "A1", "T1"]);
  });

  test("remove_track keeps at least one track and rejects unknown and locked tracks", () => {
    const single = { ...project(), tracks: [project().tracks[0]!], clips: [] } as EditorDocument;
    expect(() => run(single, { type: "remove_track", trackId: "V1" })).toThrow(
      "VIDEO_EDITOR_TRACK_LAST",
    );
    expect(() => run(project(), { type: "remove_track", trackId: "nope" })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
    const locked = run(project(), {
      type: "set_track_state",
      trackId: "T1",
      locked: true,
    }).document;
    expect(() => run(locked, { type: "remove_track", trackId: "T1", deleteClips: true })).toThrow(
      "VIDEO_EDITOR_TRACK_LOCKED",
    );
  });

  test("reorder_track sets the final position, no-ops on the same position and validates the index", () => {
    const moved = run(project(), { type: "reorder_track", trackId: "T1", index: 0 });
    expect(moved.document.tracks.map((track) => track.id)).toEqual(["T1", "V1", "A1"]);
    expect(moved.changed).toBe(true);
    const same = run(project(), { type: "reorder_track", trackId: "V1", index: 0 });
    expect(same.changed).toBe(false);
    expect(() => run(project(), { type: "reorder_track", trackId: "V1", index: 3 })).toThrow(
      "VIDEO_EDITOR_TRACK_INDEX",
    );
    expect(() => run(project(), { type: "reorder_track", trackId: "zz", index: 0 })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
    // Clips follow their track; nothing else changes.
    expect(moved.document.clips).toEqual(project().clips);
  });

  test("rename still goes through set_track", () => {
    const renamed = run(project(), { type: "set_track", trackId: "V1", name: "Main" });
    expect(renamed.document.tracks[0]!.name).toBe("Main");
  });
});

describe("tracks: lock and solo state", () => {
  test("set_track_state stores a flag only while it is true", () => {
    const locked = run(project(), {
      type: "set_track_state",
      trackId: "V1",
      locked: true,
      solo: true,
    });
    expect(locked.document.tracks[0]).toMatchObject({ locked: true, solo: true });
    expect(locked.label).toBe("Lock and Solo Video 1");
    const cleared = run(locked.document, {
      type: "set_track_state",
      trackId: "V1",
      locked: false,
      solo: false,
    });
    expect(cleared.document.tracks[0]).toEqual(project().tracks[0]);
    expect("locked" in cleared.document.tracks[0]!).toBe(false);
    expect(run(project(), { type: "set_track_state", trackId: "V1", locked: false }).changed).toBe(
      false,
    );
    expect(
      run(locked.document, { type: "set_track_state", trackId: "V1", solo: true }).changed,
    ).toBe(false);
    expect(() => run(project(), { type: "set_track_state", trackId: "zz", locked: true })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
  });

  test("solo and mute interplay in the visibility helpers", () => {
    const tracks = [
      { id: "V1", muted: false, hidden: false, solo: true },
      { id: "V2", muted: false, hidden: false },
      { id: "A1", muted: true, hidden: false, solo: true },
      { id: "T1", muted: false, hidden: true, solo: true },
    ];
    expect(hasSolo(tracks)).toBe(true);
    expect(isTrackVisible(tracks, tracks[0]!)).toBe(true);
    expect(isTrackVisible(tracks, tracks[1]!)).toBe(false);
    expect(isTrackVisible(tracks, tracks[3]!)).toBe(false);
    expect(isTrackAudible(tracks, tracks[0]!)).toBe(true);
    expect(isTrackAudible(tracks, tracks[1]!)).toBe(false);
    expect(isTrackAudible(tracks, tracks[2]!)).toBe(false);
    const none = tracks.map((track) => Object.assign({}, track, { solo: false }));
    expect(hasSolo(none)).toBe(false);
    expect(isTrackVisible(none, none[1]!)).toBe(true);
    expect(isTrackAudible(none, none[1]!)).toBe(true);
    expect(isTrackAudible(none, none[2]!)).toBe(false);
    expect(isTrackVisible(none, none[3]!)).toBe(false);
  });
});

describe("locked tracks reject clip edits", () => {
  const locked = () =>
    run(project(), { type: "set_track_state", trackId: "V1", locked: true }).document;
  const LOCKED = "VIDEO_EDITOR_TRACK_LOCKED";

  test.each([
    ["add_clip", { type: "add_clip", trackId: "V1", assetId: "vid", start: 20, duration: 2 }],
    ["move_clip within", { type: "move_clip", clipId: "c3", start: 11 }],
    ["trim_clip", { type: "trim_clip", clipId: "c1", inPoint: 1, duration: 3 }],
    ["split_clip", { type: "split_clip", clipId: "c1", at: 2 }],
    ["remove_clip", { type: "remove_clip", clipId: "c1" }],
    ["set_clip", { type: "set_clip", clipId: "c1", opacity: 0.5 }],
    ["ripple_delete_clip", { type: "ripple_delete_clip", clipId: "c1" }],
    ["close_gap", { type: "close_gap", trackId: "V1" }],
    ["duplicate_clip into", { type: "duplicate_clip", clipId: "c3" }],
    ["move_clips", { type: "move_clips", clipIds: ["c1", "a1"], offset: 20 }],
    ["slip_clip", { type: "slip_clip", clipId: "c1", by: 1 }],
    ["slide_clip", { type: "slide_clip", clipId: "c2", start: 5 }],
    ["roll_edit", { type: "roll_edit", leftClipId: "c1", rightClipId: "c2", at: 5 }],
  ])("%s", (_name, operation) => {
    expect(() => run(locked(), operation)).toThrow(LOCKED);
  });

  test("moving a clip off a locked track or onto one is rejected", () => {
    const two = run(project(), { type: "add_track", kind: "video" }).document;
    const lockedFirst = run(two, { type: "set_track_state", trackId: "V1", locked: true }).document;
    expect(() =>
      run(lockedFirst, { type: "move_clip", clipId: "c3", start: 0, trackId: "V2" }),
    ).toThrow(LOCKED);
    const lockedSecond = run(two, {
      type: "set_track_state",
      trackId: "V2",
      locked: true,
    }).document;
    expect(() =>
      run(lockedSecond, { type: "move_clip", clipId: "c3", start: 0, trackId: "V2" }),
    ).toThrow(LOCKED);
    expect(() =>
      run(lockedSecond, { type: "move_clips", clipIds: ["c3"], offset: 0, trackOffset: 3 }),
    ).toThrow();
  });

  test("duplicating onto a locked track and pasting into one are rejected", () => {
    const lockedAudio = run(project(), {
      type: "set_track_state",
      trackId: "A1",
      locked: true,
    }).document;
    expect(() => run(lockedAudio, { type: "duplicate_clip", clipId: "a1", start: 10 })).toThrow(
      LOCKED,
    );
    expect(() =>
      run(lockedAudio, { type: "paste_clips", clips: [clipOf(project(), "a1")], start: 8 }),
    ).toThrow(LOCKED);
    const lockedVideo = locked();
    expect(() =>
      run(lockedVideo, {
        type: "paste_clips",
        clips: [clipOf(project(), "c1")],
        start: 20,
        trackId: "V1",
      }),
    ).toThrow(LOCKED);
  });

  test("a batch with one locked edit fails as a whole", () => {
    expect(() =>
      run(locked(), {
        type: "batch",
        operations: [
          { type: "set_clip", clipId: "a1", opacity: 0.4 },
          { type: "remove_clip", clipId: "c1" },
        ],
      }),
    ).toThrow(LOCKED);
  });

  test("other tracks, track settings, lock changes and removing clips elsewhere still work", () => {
    const document = locked();
    expect(run(document, { type: "set_clip", clipId: "a1", opacity: 0.4 }).changed).toBe(true);
    expect(
      run(document, { type: "set_track", trackId: "V1", name: "Renamed", hidden: true }).changed,
    ).toBe(true);
    expect(run(document, { type: "reorder_track", trackId: "V1", index: 2 }).changed).toBe(true);
    const unlocked = run(document, {
      type: "set_track_state",
      trackId: "V1",
      locked: false,
    }).document;
    expect(run(unlocked, { type: "remove_clip", clipId: "c1" }).changed).toBe(true);
  });

  test("unchanged operations on a locked track are no-ops, not errors", () => {
    expect(run(locked(), { type: "move_clip", clipId: "c1", start: 0 }).changed).toBe(false);
  });

  test("the guard compares clips structurally and ignores key order", () => {
    const before = locked();
    const reordered = {
      ...before,
      clips: before.clips.map(
        (clip) => Object.fromEntries(Object.entries(clip).toReversed()) as VideoClip,
      ),
    };
    expect(() => assertLockedTracksUntouched(before, reordered)).not.toThrow();
    expect(() =>
      assertLockedTracksUntouched(before, { ...before, clips: before.clips.slice(1) }),
    ).toThrow(LOCKED);
  });
});

describe("duplicate, ripple delete and close gap", () => {
  test("duplicate_clip copies after the original with a new id and independent data", () => {
    const result = run(project(), { type: "duplicate_clip", clipId: "c3" });
    const copy = result.document.clips.at(-1)!;
    expect(copy).toMatchObject({
      id: "n1",
      kind: "media",
      trackId: "V1",
      start: 13,
      duration: 3,
      assetId: "vid",
    });
    expect(result.document.clips).toHaveLength(6);
    // The title's nested style is copied, not shared.
    const title = run(project(), {
      type: "duplicate_clip",
      clipId: "t1",
      start: 6,
    }).document.clips.at(-1) as Extract<VideoClip, { kind: "title" }>;
    expect(title.title).toEqual((clipOf(project(), "t1") as typeof title).title);
    expect(title.title).not.toBe((clipOf(project(), "t1") as typeof title).title);
  });

  test("duplicate_clip rejects overlap, unknown clips and wrong-kind tracks", () => {
    expect(() => run(project(), { type: "duplicate_clip", clipId: "c1" })).toThrow(
      "VIDEO_EDITOR_OVERLAP",
    );
    expect(() => run(project(), { type: "duplicate_clip", clipId: "zz" })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
    expect(() =>
      run(project(), { type: "duplicate_clip", clipId: "c1", trackId: "A1", start: 8 }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() => run(project(), { type: "duplicate_clip", clipId: "c1", trackId: "zz" })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
    expect(() =>
      run(project(), { type: "duplicate_clip", clipId: "t1", trackId: "V1", start: 20 }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
  });

  test("duplicate_clip can copy to another track and respects the clip limit", () => {
    const withTrack = run(project(), { type: "add_track", kind: "video" }).document;
    const copy = run(withTrack, {
      type: "duplicate_clip",
      clipId: "c1",
      trackId: "V2",
    }).document.clips.at(-1)!;
    expect(copy).toMatchObject({ trackId: "V2", start: 0 });
    const full = {
      ...project(),
      clips: Array.from({ length: 500 }, (_, index) =>
        media(`x${index}`, "A1", index * 2, 1, { assetId: "snd" } as Partial<VideoClip>),
      ),
    } as EditorDocument;
    expect(() => run(full, { type: "duplicate_clip", clipId: "x0", start: 2000 })).toThrow(
      "VIDEO_EDITOR_CLIP_LIMIT",
    );
  });

  test("ripple_delete_clip shifts later clips on the same track only", () => {
    const result = run(project(), { type: "ripple_delete_clip", clipId: "c1" });
    expect(result.document.clips.find((clip) => clip.id === "c1")).toBeUndefined();
    expect(startOf(result.document, "c2")).toBe(0);
    expect(startOf(result.document, "c3")).toBe(6);
    expect(startOf(result.document, "a1")).toBe(0);
    expect(startOf(result.document, "t1")).toBe(2);
    expect(() => run(project(), { type: "ripple_delete_clip", clipId: "zz" })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
    // The last clip has nothing to pull in; it still deletes.
    expect(
      run(project(), { type: "ripple_delete_clip", clipId: "c3" }).document.clips,
    ).toHaveLength(4);
  });

  test("close_gap at a time closes just that gap, including a leading one", () => {
    const result = run(project(), { type: "close_gap", trackId: "V1", at: 9 });
    expect(startOf(result.document, "c3")).toBe(8);
    expect(startOf(result.document, "c2")).toBe(4);
    const leading = run(project(), {
      type: "move_clips",
      clipIds: ["c1", "c2", "c3"],
      offset: 2,
    }).document;
    const closed = run(leading, { type: "close_gap", trackId: "V1", at: 1 }).document;
    expect(startOf(closed, "c1")).toBe(0);
    expect(startOf(closed, "c3")).toBe(10);
    expect(() => run(project(), { type: "close_gap", trackId: "V1", at: 2 })).toThrow(
      "VIDEO_EDITOR_GAP_NOT_FOUND",
    );
    expect(() => run(project(), { type: "close_gap", trackId: "nope" })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
  });

  test("close_gap without a time packs every later clip and keeps the first start", () => {
    let document = run(project(), { type: "move_clip", clipId: "c2", start: 6 }).document;
    document = run(document, { type: "move_clip", clipId: "c1", start: 1 }).document;
    const packed = run(document, { type: "close_gap", trackId: "V1" }).document;
    expect(["c1", "c2", "c3"].map((id) => startOf(packed, id))).toEqual([1, 5, 9]);
    expect(run(packed, { type: "close_gap", trackId: "V1" }).changed).toBe(false);
    expect(run(project(), { type: "close_gap", trackId: "T1" }).changed).toBe(false);
  });
});

describe("move_clips and paste_clips", () => {
  test("move_clips keeps relative offsets across tracks and rounds to milliseconds", () => {
    const result = run(project(), { type: "move_clips", clipIds: ["c3", "a1"], offset: 1.0004 });
    expect(startOf(result.document, "c3")).toBe(11);
    expect(startOf(result.document, "a1")).toBe(1);
    expect(result.document.revision).toBe(2);
    expect(startOf(result.document, "c1")).toBe(0);
  });

  test("move_clips lets a block move into space it vacates itself", () => {
    const result = run(project(), { type: "move_clips", clipIds: ["c1", "c2"], offset: 1 });
    expect([startOf(result.document, "c1"), startOf(result.document, "c2")]).toEqual([1, 5]);
  });

  test("move_clips rejects overlap with unmoved clips, negative times, duplicates and unknown ids", () => {
    expect(() => run(project(), { type: "move_clips", clipIds: ["c1", "c2"], offset: 3 })).toThrow(
      "VIDEO_EDITOR_OVERLAP",
    );
    expect(() => run(project(), { type: "move_clips", clipIds: ["c1", "c2"], offset: -1 })).toThrow(
      "VIDEO_EDITOR_TIME",
    );
    expect(() => run(project(), { type: "move_clips", clipIds: ["c1", "c1"], offset: 1 })).toThrow(
      "VIDEO_EDITOR_SELECTION_INVALID",
    );
    expect(() => run(project(), { type: "move_clips", clipIds: ["zz"], offset: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
    expect(() => run(project(), { type: "move_clips", clipIds: ["c1"], offset: 3597 })).toThrow(
      "VIDEO_EDITOR_TIME",
    );
    expect(run(project(), { type: "move_clips", clipIds: ["c1"], offset: 0 }).changed).toBe(false);
  });

  test("move_clips can shift tracks and kind rules still apply", () => {
    const withTrack = run(project(), { type: "add_track", kind: "video", index: 1 }).document;
    // Tracks are now V1, V2, A1, T1.
    const moved = run(withTrack, {
      type: "move_clips",
      clipIds: ["c3"],
      offset: 0,
      trackOffset: 1,
    });
    expect(clipOf(moved.document, "c3").trackId).toBe("V2");
    expect(() =>
      run(withTrack, { type: "move_clips", clipIds: ["c3"], offset: 0, trackOffset: 2 }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() =>
      run(withTrack, { type: "move_clips", clipIds: ["c3"], offset: 0, trackOffset: 9 }),
    ).toThrow("VIDEO_EDITOR_TRACK_NOT_FOUND");
  });

  test("paste_clips inserts copies with new ids, keeping relative timing", () => {
    const source = project();
    const result = run(source, {
      type: "paste_clips",
      clips: [clipOf(source, "c1"), clipOf(source, "c3")],
      start: 20,
    });
    const added = result.document.clips.slice(5);
    expect(added.map((clip) => [clip.id, clip.trackId, clip.start])).toEqual([
      ["n1", "V1", 20],
      ["n2", "V1", 30],
    ]);
    expect(result.label).toBe("Paste 2 clips");
    expect(result.document.clips.map((clip) => clip.id)).not.toContain("c1x");
  });

  test("paste_clips targets a track, keeps multi-track structure and validates the data", () => {
    const source = project();
    const withTrack = run(source, { type: "add_track", kind: "video" }).document;
    const single = run(withTrack, {
      type: "paste_clips",
      clips: [clipOf(source, "c1")],
      start: 20,
      trackId: "V2",
    });
    expect(single.document.clips.at(-1)).toMatchObject({ trackId: "V2", start: 20 });
    // A cut-and-pasted pair from two adjacent tracks keeps its track offset.
    const pair = run(withTrack, {
      type: "paste_clips",
      clips: [clipOf(source, "a1"), clipOf(source, "t1")],
      start: 30,
      trackId: "A1",
    });
    expect(pair.document.clips.slice(-2).map((clip) => [clip.trackId, clip.start])).toEqual([
      ["A1", 30],
      ["T1", 32],
    ]);
    expect(() =>
      run(source, { type: "paste_clips", clips: [clipOf(source, "a1")], start: 30, trackId: "V1" }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() =>
      run(source, { type: "paste_clips", clips: [{ kind: "media" }], start: 1 }),
    ).toThrow("VIDEO_EDITOR_PASTE_INVALID");
    expect(() =>
      run(source, { type: "paste_clips", clips: [clipOf(source, "c1")], start: 1 }),
    ).toThrow("VIDEO_EDITOR_OVERLAP");
    expect(() =>
      run(source, { type: "paste_clips", clips: [clipOf(source, "c1")], start: 20, trackId: "zz" }),
    ).toThrow("VIDEO_EDITOR_TRACK_NOT_FOUND");
    const ghost = { ...clipOf(source, "c1"), trackId: "GONE" };
    expect(() => run(source, { type: "paste_clips", clips: [ghost], start: 30 })).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
    expect(
      run(source, { type: "paste_clips", clips: [ghost], start: 30, trackId: "V1" }).document.clips,
    ).toHaveLength(6);
    const missingAsset = { ...clipOf(source, "c1"), assetId: "gone" };
    expect(() => run(source, { type: "paste_clips", clips: [missingAsset], start: 30 })).toThrow(
      "VIDEO_EDITOR_ASSET_NOT_FOUND",
    );
  });

  test("cut then paste (remove then paste) round-trips a clip to a new place", () => {
    const source = project();
    const cutData = clipOf(source, "c3");
    const afterCut = run(source, { type: "remove_clip", clipId: "c3" }).document;
    const pasted = run(afterCut, { type: "paste_clips", clips: [cutData], start: 20 });
    expect(pasted.document.clips.at(-1)).toMatchObject({
      start: 20,
      duration: 3,
      assetId: "vid",
      id: "n1",
    });
  });
});

describe("slip, slide and roll", () => {
  test("slip_clip shifts the in-point and keeps timing, within the source", () => {
    const result = run(project(), { type: "slip_clip", clipId: "c2", by: 2 });
    expect(clipOf(result.document, "c2")).toMatchObject({ start: 4, duration: 4, inPoint: 6 });
    expect(
      clipOf(run(project(), { type: "slip_clip", clipId: "c2", by: -4 }).document, "c2"),
    ).toMatchObject({ inPoint: 0 });
    expect(() => run(project(), { type: "slip_clip", clipId: "c2", by: -4.5 })).toThrow(
      "VIDEO_EDITOR_MEDIA_RANGE",
    );
    // 4s clip at inPoint 4 reaches 8; the asset is 20s long.
    expect(() => run(project(), { type: "slip_clip", clipId: "c2", by: 12.5 })).toThrow(
      "VIDEO_EDITOR_MEDIA_RANGE",
    );
    expect(run(project(), { type: "slip_clip", clipId: "c2", by: 12 }).changed).toBe(true);
    expect(run(project(), { type: "slip_clip", clipId: "c2", by: 0 }).changed).toBe(false);
  });

  test("slip_clip is speed-aware", () => {
    const fast = {
      ...project(),
      clips: project().clips.map((clip) =>
        clip.id === "c2" ? (Object.assign({}, clip, { speed: 2 }) as VideoClip) : clip,
      ),
    } as EditorDocument;
    // 4s at 2x consumes 8 source seconds from 4: ends at 12; 8 more fit, 9 do not.
    expect(run(fast, { type: "slip_clip", clipId: "c2", by: 8 }).changed).toBe(true);
    expect(() => run(fast, { type: "slip_clip", clipId: "c2", by: 8.5 })).toThrow(
      "VIDEO_EDITOR_MEDIA_RANGE",
    );
  });

  test("slip_clip rejects overlays, images and unknown clips", () => {
    expect(() => run(project(), { type: "slip_clip", clipId: "t1", by: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_KIND",
    );
    const still = {
      ...project(),
      clips: [{ ...media("i1", "V1", 0, 3), assetId: "img" } as VideoClip],
    } as EditorDocument;
    expect(() => run(still, { type: "slip_clip", clipId: "i1", by: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_KIND",
    );
    expect(() => run(project(), { type: "slip_clip", clipId: "zz", by: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
  });

  test("roll_edit moves the cut: the left clip grows, the right clip is head-trimmed", () => {
    const result = run(project(), {
      type: "roll_edit",
      leftClipId: "c1",
      rightClipId: "c2",
      at: 5,
    });
    expect(clipOf(result.document, "c1")).toMatchObject({ start: 0, duration: 5, inPoint: 0 });
    expect(clipOf(result.document, "c2")).toMatchObject({ start: 5, duration: 3, inPoint: 5 });
    const back = run(project(), { type: "roll_edit", leftClipId: "c1", rightClipId: "c2", at: 3 });
    expect(clipOf(back.document, "c1")).toMatchObject({ duration: 3 });
    expect(clipOf(back.document, "c2")).toMatchObject({ start: 3, duration: 5, inPoint: 3 });
    expect(
      run(project(), { type: "roll_edit", leftClipId: "c1", rightClipId: "c2", at: 4 }).changed,
    ).toBe(false);
  });

  test("roll_edit validates adjacency, bounds and speed", () => {
    expect(() =>
      run(project(), { type: "roll_edit", leftClipId: "c2", rightClipId: "c3", at: 9 }),
    ).toThrow("VIDEO_EDITOR_NOT_ADJACENT");
    expect(() =>
      run(project(), { type: "roll_edit", leftClipId: "c1", rightClipId: "c3", at: 9 }),
    ).toThrow("VIDEO_EDITOR_NOT_ADJACENT");
    expect(() =>
      run(project(), { type: "roll_edit", leftClipId: "c1", rightClipId: "a1", at: 3 }),
    ).toThrow("VIDEO_EDITOR_NOT_ADJACENT");
    // Rolling past the end of the right clip, or earlier than the left clip's start.
    expect(() =>
      run(project(), { type: "roll_edit", leftClipId: "c1", rightClipId: "c2", at: 8 }),
    ).toThrow("VIDEO_EDITOR_TIME");
    expect(() =>
      run(project(), { type: "roll_edit", leftClipId: "c1", rightClipId: "c2", at: 0 }),
    ).toThrow("VIDEO_EDITOR_TIME");
    // The right clip starts at source 4; rolling it 5s earlier would need negative source time.
    const wide = run(project(), { type: "move_clip", clipId: "c1", start: 0 }).document;
    const longLeft = {
      ...wide,
      clips: wide.clips.map((clip) =>
        clip.id === "c1" ? (Object.assign({}, clip, { duration: 4 }) as VideoClip) : clip,
      ),
    } as EditorDocument;
    expect(() =>
      run(longLeft, { type: "roll_edit", leftClipId: "c1", rightClipId: "c2", at: -1 }),
    ).toThrow("VIDEO_EDITOR_TIME");
    // Left clip cannot grow past its asset: c1 plays source 0-4; make it 19s of a 20s asset.
    const tail = {
      ...project(),
      clips: [media("l", "V1", 0, 19, { inPoint: 1 }), media("r", "V1", 19, 3)],
    } as EditorDocument;
    expect(() =>
      run(tail, { type: "roll_edit", leftClipId: "l", rightClipId: "r", at: 20 }),
    ).toThrow("VIDEO_EDITOR_MEDIA_RANGE");
    const sped = {
      ...project(),
      clips: [media("l", "V1", 0, 4, { speed: 2 }), media("r", "V1", 4, 6, { inPoint: 8 })],
    } as EditorDocument;
    const rolled = run(sped, {
      type: "roll_edit",
      leftClipId: "l",
      rightClipId: "r",
      at: 6,
    }).document;
    expect(clipOf(rolled, "l")).toMatchObject({ duration: 6 });
    // 2 timeline seconds of a 1x right clip move the source in-point by 2.
    expect(clipOf(rolled, "r")).toMatchObject({ start: 6, duration: 4, inPoint: 10 });
  });

  test("roll and slide refuse reversed media", () => {
    const reversed = {
      ...project(),
      clips: project().clips.map((clip) =>
        clip.id === "c2" ? (Object.assign({}, clip, { reverse: true }) as VideoClip) : clip,
      ),
    } as EditorDocument;
    expect(() =>
      run(reversed, { type: "roll_edit", leftClipId: "c1", rightClipId: "c2", at: 5 }),
    ).toThrow("VIDEO_EDITOR_EDIT_UNSUPPORTED");
    expect(() => run(reversed, { type: "slide_clip", clipId: "c1", start: 1 })).toThrow(
      "VIDEO_EDITOR_EDIT_UNSUPPORTED",
    );
  });

  test("slide_clip moves a clip and trims the touching neighbours on both sides", () => {
    const touching = {
      ...project(),
      clips: [
        media("p", "V1", 0, 4, { inPoint: 2 }),
        media("m", "V1", 4, 3, { inPoint: 1 }),
        media("n", "V1", 7, 5, { inPoint: 6 }),
      ],
    } as EditorDocument;
    const result = run(touching, { type: "slide_clip", clipId: "m", start: 5 });
    expect(clipOf(result.document, "p")).toMatchObject({ start: 0, duration: 5, inPoint: 2 });
    expect(clipOf(result.document, "m")).toMatchObject({ start: 5, duration: 3, inPoint: 1 });
    expect(clipOf(result.document, "n")).toMatchObject({ start: 8, duration: 4, inPoint: 7 });
    const left = run(touching, { type: "slide_clip", clipId: "m", start: 2 });
    expect(clipOf(left.document, "p")).toMatchObject({ duration: 2 });
    expect(clipOf(left.document, "n")).toMatchObject({ start: 5, duration: 7, inPoint: 4 });
  });

  test("slide_clip validates neighbours, bounds and no-ops", () => {
    expect(() => run(project(), { type: "slide_clip", clipId: "c3", start: 11 })).toThrow(
      "VIDEO_EDITOR_NO_NEIGHBOUR",
    );
    const touching = {
      ...project(),
      clips: [
        media("p", "V1", 0, 4),
        media("m", "V1", 4, 3),
        media("n", "V1", 7, 5, { inPoint: 1 }),
      ],
    } as EditorDocument;
    // Sliding right by 5 would consume the whole next clip; sliding left would pull n before source 0.
    expect(() => run(touching, { type: "slide_clip", clipId: "m", start: 9 })).toThrow(
      "VIDEO_EDITOR_TIME",
    );
    expect(() => run(touching, { type: "slide_clip", clipId: "m", start: 2.5 })).toThrow(
      "VIDEO_EDITOR_MEDIA_RANGE",
    );
    expect(() => run(touching, { type: "slide_clip", clipId: "m", start: 0.5 })).toThrow(
      "VIDEO_EDITOR_MEDIA_RANGE",
    );
    expect(() => run(touching, { type: "slide_clip", clipId: "m", start: 0.01 })).toThrow(
      "VIDEO_EDITOR_TIME",
    );
    expect(run(touching, { type: "slide_clip", clipId: "m", start: 4 }).changed).toBe(false);
    // One-sided: only a previous neighbour (end of the run) can still slide.
    const tail = run(touching, { type: "slide_clip", clipId: "n", start: 8 }).document;
    expect(clipOf(tail, "m")).toMatchObject({ duration: 4 });
    expect(clipOf(tail, "n")).toMatchObject({ start: 8, duration: 5 });
  });

  test("slide_clip works with title neighbours too (overlay clips keep inPoint 0)", () => {
    const titles = {
      ...project(),
      clips: ["a", "b", "c"].map(
        (id, index) =>
          Object.assign({}, clipOf(project(), "t1"), {
            id,
            start: index * 2,
            duration: 2,
          }) as VideoClip,
      ),
    } as EditorDocument;
    const result = run(titles, { type: "slide_clip", clipId: "b", start: 3 });
    expect(clipOf(result.document, "a")).toMatchObject({ duration: 3, inPoint: 0 });
    expect(clipOf(result.document, "c")).toMatchObject({ start: 5, duration: 1, inPoint: 0 });
  });
});

describe("adjustment layers", () => {
  test("add_adjustment_layer uses a free video track or creates one", () => {
    const result = run(project(), { type: "add_adjustment_layer", start: 1, duration: 5 });
    const layer = result.document.clips.at(-1)!;
    expect(layer).toMatchObject({
      kind: "adjustment",
      trackId: "V2",
      start: 1,
      duration: 5,
      opacity: 1,
      muted: true,
      volume: 0,
      inPoint: 0,
    });
    expect(result.document.tracks.map((track) => track.id)).toEqual(["V1", "A1", "T1", "V2"]);
    const second = run(result.document, {
      type: "add_adjustment_layer",
      start: 7,
      duration: 2,
      opacity: 0.5,
    });
    expect(second.document.clips.at(-1)).toMatchObject({ trackId: "V2", opacity: 0.5 });
    expect(second.document.tracks).toHaveLength(4);
    const overlapping = run(second.document, {
      type: "add_adjustment_layer",
      start: 2,
      duration: 2,
    });
    expect(overlapping.document.clips.at(-1)!.trackId).toBe("V3");
  });

  test("add_adjustment_layer uses a given video track and refuses other kinds", () => {
    const empty = { ...project(), clips: [] } as EditorDocument;
    expect(
      run(empty, { type: "add_adjustment_layer", trackId: "V1", start: 0, duration: 3 }).document
        .clips[0]!.trackId,
    ).toBe("V1");
    expect(() =>
      run(project(), { type: "add_adjustment_layer", trackId: "A1", start: 8, duration: 1 }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() =>
      run(project(), { type: "add_adjustment_layer", trackId: "T1", start: 8, duration: 1 }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() =>
      run(project(), { type: "add_adjustment_layer", trackId: "zz", start: 8, duration: 1 }),
    ).toThrow("VIDEO_EDITOR_TRACK_NOT_FOUND");
    expect(() =>
      run(project(), { type: "add_adjustment_layer", trackId: "V1", start: 1, duration: 1 }),
    ).toThrow("VIDEO_EDITOR_OVERLAP");
    expect(() =>
      run(project(), { type: "add_adjustment_layer", start: 3599, duration: 5 }),
    ).toThrow("VIDEO_EDITOR_TIME");
  });

  test("an adjustment layer cannot be moved, duplicated or pasted onto an audio or title track", () => {
    const withLayer = run(project(), {
      type: "add_adjustment_layer",
      start: 20,
      duration: 2,
    }).document;
    const layerId = withLayer.clips.at(-1)!.id;
    expect(() =>
      run(withLayer, { type: "move_clip", clipId: layerId, start: 20, trackId: "T1" }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() =>
      run(withLayer, { type: "duplicate_clip", clipId: layerId, trackId: "A1", start: 20 }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() =>
      run(withLayer, {
        type: "paste_clips",
        clips: [clipOf(withLayer, layerId)],
        start: 30,
        trackId: "A1",
      }),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() => validateEditorDocument(onTrack(withLayer, layerId, "A1"))).toThrow(
      "VIDEO_EDITOR_TRACK_KIND",
    );
    // Split and ripple work as for any clip.
    expect(
      run(withLayer, { type: "split_clip", clipId: layerId, at: 21 }).document.clips.filter(
        (clip) => clip.kind === "adjustment",
      ),
    ).toHaveLength(2);
  });
});

describe("compatibility and the agent surface", () => {
  test("v1-shaped data (no locked/solo/v2 fields) passes every validator unchanged", () => {
    const document = project();
    expect(() => validateEditorDocument(document)).not.toThrow();
    expect(document.tracks.every((track) => !("locked" in track) && !("solo" in track))).toBe(true);
    const edited = run(document, { type: "move_clip", clipId: "c3", start: 11 });
    expect(edited.document.tracks).toEqual(document.tracks);
  });

  test("a batch of the new operations is atomic with one revision", () => {
    const result = run(project(), {
      type: "batch",
      operations: [
        { type: "add_track", kind: "video" },
        { type: "duplicate_clip", clipId: "c1", trackId: "V2" },
        { type: "set_track_state", trackId: "V2", locked: true },
      ],
    });
    expect(result.document.revision).toBe(2);
    expect(result.document.tracks.at(-1)).toMatchObject({ id: "V2", locked: true });
    expect(result.document.clips.at(-1)).toMatchObject({ trackId: "V2" });
    expect(() =>
      run(project(), {
        type: "batch",
        operations: [
          { type: "add_track", kind: "video" },
          { type: "ripple_delete_clip", clipId: "zz" },
        ],
      }),
    ).toThrow("VIDEO_EDITOR_CLIP_NOT_FOUND");
  });

  test("operations are advertised in capabilities and the agent description, flags are honest", () => {
    const capabilities = buildVideoCapabilities();
    for (const type of [
      "add_track",
      "remove_track",
      "reorder_track",
      "set_track_state",
      "duplicate_clip",
      "ripple_delete_clip",
      "close_gap",
      "move_clips",
      "paste_clips",
      "slip_clip",
      "slide_clip",
      "roll_edit",
      "add_adjustment_layer",
    ]) {
      expect(capabilities.operations).toContain(type);
      expect(applyVideoEditDescription()).toContain(type);
    }
    expect(capabilities.limits.tracks).toBe(12);
    const tracks = EDITOR_FEATURES.find((feature) => feature.id === "tracks")!;
    const layers = EDITOR_FEATURES.find((feature) => feature.id === "layers")!;
    expect(tracks.status).toMatchObject({ operations: true, ui: true });
    // Adjustment layers draw in the preview and the render-based export (stream C1).
    expect(layers.status).toMatchObject({ operations: true, render: true });
    expect(applyVideoEditDescription()).toContain("Nested sequences are not available");
  });

  test("the wire schema accepts the new operations and rejects extra keys", () => {
    expect(
      editorOperationSchema.safeParse({ type: "move_clips", clipIds: ["a"], offset: 1 }).success,
    ).toBe(true);
    expect(
      editorOperationSchema.safeParse({ type: "move_clips", clipIds: [], offset: 1 }).success,
    ).toBe(false);
    expect(
      editorOperationSchema.safeParse({ type: "move_clips", clipIds: ["a"], offset: 1, extra: 1 })
        .success,
    ).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "close_gap", trackId: "V1" }).success).toBe(
      true,
    );
    expect(
      editorOperationSchema.safeParse({ type: "slip_clip", clipId: "a", by: Number.NaN }).success,
    ).toBe(false);
  });
});
