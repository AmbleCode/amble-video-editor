import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  type EditorDocument,
  type EditorOperation,
  type VideoAsset,
} from "../editor";
import { planSilenceCuts, MIN_SILENCE_PIECE } from "./silence-ops";
import { REFRAME_RATIOS, reframeSize, type ReframeRatio } from "./reframe";
import { resolveFit } from "./transform";

const NOW = "2026-12-21T00:00:00.000Z";
function context() {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => `n${(index += 1)}` };
}
const asset = (id: string, duration = 30): VideoAsset => ({
  id,
  kind: "video",
  name: `${id}.mp4`,
  mime: "video/mp4",
  bytes: 1,
  duration,
  width: 1920,
  height: 1080,
  missing: false,
  source: { kind: "store", key: id },
});

function run(document: EditorDocument, operation: unknown) {
  return applyEditorOperation(document, editorOperationSchema.parse(operation), context());
}
function codeOf(document: EditorDocument, operation: unknown): string {
  try {
    run(document, operation);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

/** V1 holds a (0..5, in 10), b (5..9, in 0) and c (12..15). */
function project(): EditorDocument {
  let document: EditorDocument = { ...defaultEditorDocument(NOW), assets: [asset("m", 30)] };
  const add = (id: string, start: number, inPoint: number, duration: number) => {
    document = applyEditorOperation(
      document,
      { type: "add_clip", trackId: "V1", assetId: "m", start, inPoint, duration },
      { now: NOW, actor: "agent", id: () => id },
    ).document;
  };
  add("a", 0, 10, 5);
  add("b", 5, 0, 4);
  add("c", 12, 0, 3);
  return document;
}
const clip = (document: EditorDocument, id: string) => document.clips.find((entry) => entry.id === id)!;

describe("slip_clip", () => {
  test("moves the in-point and nothing else", () => {
    const result = run(project(), { type: "slip_clip", clipId: "a", by: -3 });
    expect(clip(result.document, "a")).toMatchObject({ start: 0, duration: 5, inPoint: 7 });
    expect(result.document.revision).toBe(project().revision + 1);
  });
  test("zero is a no-op that does not advance the revision", () => {
    const result = run(project(), { type: "slip_clip", clipId: "a", by: 0 });
    expect(result.changed).toBe(false);
    expect(result.document.revision).toBe(project().revision);
  });
  test("cannot slip before the start or past the end of the source", () => {
    expect(codeOf(project(), { type: "slip_clip", clipId: "a", by: -10.5 })).toBe("VIDEO_EDITOR_MEDIA_RANGE");
    expect(codeOf(project(), { type: "slip_clip", clipId: "a", by: 15.5 })).toBe("VIDEO_EDITOR_MEDIA_RANGE");
    expect(run(project(), { type: "slip_clip", clipId: "a", by: 15 }).document.clips[0]).toMatchObject({ inPoint: 25 });
  });
  test("speed widens the source span that has to fit", () => {
    let document = project();
    document = run(document, { type: "set_clip_speed", clipId: "a", speed: 2, keep: "duration" }).document;
    expect(clip(document, "a").duration).toBe(5);
    // 5 s of timeline at 2x covers 10 source seconds: in-point 10 + 10 + slip 10 = 30 fits, 31 does not.
    expect(codeOf(document, { type: "slip_clip", clipId: "a", by: 10 })).toBe("");
    expect(codeOf(document, { type: "slip_clip", clipId: "a", by: 11 })).toBe("VIDEO_EDITOR_MEDIA_RANGE");
  });
  test("rejects unknown clips, titles and strict-schema extras", () => {
    expect(codeOf(project(), { type: "slip_clip", clipId: "zz", by: 1 })).toBe("VIDEO_EDITOR_CLIP_NOT_FOUND");
    const titled = run(project(), { type: "add_title", text: "T", start: 20, duration: 2 }).document;
    const title = titled.clips.find((entry) => entry.kind === "title")!;
    expect(codeOf(titled, { type: "slip_clip", clipId: title.id, by: 1 })).toBe("VIDEO_EDITOR_CLIP_KIND");
    expect(editorOperationSchema.safeParse({ type: "slip_clip", clipId: "a", by: 1, x: 1 }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "slip_clip", clipId: "a", by: 4000 }).success).toBe(false);
  });
});

describe("roll_edit", () => {
  test("moves the cut and keeps total length and the source frames at the outer ends", () => {
    const result = run(project(), { type: "roll_edit", leftClipId: "a", rightClipId: "b", at: 6 });
    expect(clip(result.document, "a")).toMatchObject({ start: 0, duration: 6 });
    expect(clip(result.document, "b")).toMatchObject({ start: 6, duration: 3, inPoint: 1 });
  });
  test("rolling to the same place changes nothing", () => {
    expect(run(project(), { type: "roll_edit", leftClipId: "a", rightClipId: "b", at: 5 }).changed).toBe(false);
  });
  test("needs adjacent clips on one track", () => {
    expect(codeOf(project(), { type: "roll_edit", leftClipId: "a", rightClipId: "c", at: 6 })).toBe("VIDEO_EDITOR_NOT_ADJACENT");
    expect(codeOf(project(), { type: "roll_edit", leftClipId: "a", rightClipId: "a", at: 6 })).toBe("VIDEO_EDITOR_NOT_ADJACENT");
    expect(codeOf(project(), { type: "roll_edit", leftClipId: "b", rightClipId: "a", at: 6 })).toBe("VIDEO_EDITOR_NOT_ADJACENT");
  });
  test("cannot roll the cut past either clip or before the source starts", () => {
    expect(codeOf(project(), { type: "roll_edit", leftClipId: "a", rightClipId: "b", at: 9 })).toBe("VIDEO_EDITOR_TIME");
    expect(codeOf(project(), { type: "roll_edit", leftClipId: "a", rightClipId: "b", at: 0 })).toBe("VIDEO_EDITOR_TIME");
    // b starts at source 0, so pulling its head earlier would need negative footage.
    expect(codeOf(project(), { type: "roll_edit", leftClipId: "a", rightClipId: "b", at: 4 })).toBe("VIDEO_EDITOR_MEDIA_RANGE");
  });
});

describe("slide_clip", () => {
  test("moves a clip and shifts the neighbouring cut points", () => {
    const result = run(project(), { type: "slide_clip", clipId: "b", start: 6 });
    expect(clip(result.document, "b")).toMatchObject({ start: 6, duration: 4 });
    expect(clip(result.document, "a")).toMatchObject({ start: 0, duration: 6 });
  });
  test("a clip with no touching neighbour cannot slide, a zero move is a no-op", () => {
    expect(codeOf(project(), { type: "slide_clip", clipId: "c", start: 13 })).toBe("VIDEO_EDITOR_NO_NEIGHBOUR");
    expect(run(project(), { type: "slide_clip", clipId: "b", start: 5 }).changed).toBe(false);
  });
});

describe("ripple_delete_clip, close_gap, move_clips", () => {
  test("ripple delete pulls only later clips on the same track", () => {
    const withAudio = { ...project(), assets: [...project().assets, { ...asset("s"), kind: "audio" as const, mime: "audio/mpeg", width: null, height: null }] };
    const document = run(withAudio, { type: "add_clip", trackId: "A1", assetId: "s", start: 6, duration: 2 }).document;
    const result = run(document, { type: "ripple_delete_clip", clipId: "b" }).document;
    expect(result.clips.find((entry) => entry.id === "b")).toBeUndefined();
    expect(clip(result, "c").start).toBe(8);
    expect(clip(result, "a").start).toBe(0);
    expect(result.clips.find((entry) => entry.trackId === "A1")!.start).toBe(6);
  });
  test("ripple delete of an unknown clip fails and the input is untouched", () => {
    const before = project();
    const snapshot = JSON.stringify(before);
    expect(codeOf(before, { type: "ripple_delete_clip", clipId: "zz" })).toBe("VIDEO_EDITOR_CLIP_NOT_FOUND");
    expect(JSON.stringify(before)).toBe(snapshot);
  });
  test("close_gap with nothing to close changes nothing", () => {
    const packed = run(project(), { type: "close_gap", trackId: "V1" }).document;
    expect(clip(packed, "c").start).toBe(9);
    expect(run(packed, { type: "close_gap", trackId: "V1" }).changed).toBe(false);
  });
  test("move_clips shifts a group, rejects duplicates, negative starts and missing tracks", () => {
    const moved = run(project(), { type: "move_clips", clipIds: ["b", "c"], offset: 1 }).document;
    expect(clip(moved, "b").start).toBe(6);
    expect(clip(moved, "c").start).toBe(13);
    expect(codeOf(project(), { type: "move_clips", clipIds: ["b", "b"], offset: 1 })).toBe("VIDEO_EDITOR_SELECTION_INVALID");
    expect(codeOf(project(), { type: "move_clips", clipIds: ["a"], offset: -1 })).toBe("VIDEO_EDITOR_TIME");
    expect(codeOf(project(), { type: "move_clips", clipIds: ["a"], offset: 0, trackOffset: -1 })).toBe("VIDEO_EDITOR_TRACK_NOT_FOUND");
    expect(run(project(), { type: "move_clips", clipIds: ["a"], offset: 0 }).changed).toBe(false);
  });
  test("moving a clip onto another clip is refused", () => {
    expect(codeOf(project(), { type: "move_clips", clipIds: ["c"], offset: -5 })).not.toBe("");
  });
});

describe("paste_clips", () => {
  test("pastes with new ids at the requested time keeping relative offsets", () => {
    const base = project();
    const copies = [clip(base, "a"), clip(base, "b")] as unknown as Record<string, unknown>[];
    const result = run(base, { type: "paste_clips", clips: copies, start: 20 }).document;
    const added = result.clips.slice(base.clips.length);
    expect(added.map((entry) => entry.start)).toEqual([20, 25]);
    expect(new Set(result.clips.map((entry) => entry.id)).size).toBe(result.clips.length);
  });
  test("rejects clip data that is not a clip and pastes that overlap", () => {
    const base = project();
    expect(codeOf(base, { type: "paste_clips", clips: [{ nonsense: true }], start: 20 })).not.toBe("");
    expect(codeOf(base, { type: "paste_clips", clips: [clip(base, "a")], start: 1 })).not.toBe("");
  });
});

describe("batch", () => {
  test("one revision for the whole batch and one failure rolls back everything", () => {
    const base = project();
    const ok = run(base, {
      type: "batch",
      operations: [
        { type: "slip_clip", clipId: "a", by: 1 },
        { type: "slip_clip", clipId: "c", by: 1 },
      ],
    });
    expect(ok.document.revision).toBe(base.revision + 1);
    const snapshot = JSON.stringify(base);
    expect(
      codeOf(base, {
        type: "batch",
        operations: [
          { type: "slip_clip", clipId: "a", by: 1 },
          { type: "slip_clip", clipId: "zz", by: 1 },
        ],
      }),
    ).toBe("VIDEO_EDITOR_CLIP_NOT_FOUND");
    expect(JSON.stringify(base)).toBe(snapshot);
  });
  test("a batch of no-ops is unchanged, and the schema bounds its size", () => {
    const base = project();
    const result = run(base, { type: "batch", operations: [{ type: "slip_clip", clipId: "a", by: 0 }] });
    expect(result.changed).toBe(false);
    expect(result.document).toBe(base);
    const many = Array.from({ length: 21 }, () => ({ type: "slip_clip", clipId: "a", by: 0 }));
    expect(editorOperationSchema.safeParse({ type: "batch", operations: many }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "batch", operations: [] }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "batch", operations: [{ type: "batch", operations: [] }] }).success).toBe(false);
  });
});

describe("planSilenceCuts", () => {
  const clipSpan = { start: 10, duration: 20 };
  test("sorts, merges overlapping and near-touching spans", () => {
    expect(planSilenceCuts(clipSpan, [
      { start: 20, end: 22 },
      { start: 12, end: 15 },
      { start: 14, end: 16 },
      { start: 16.03, end: 17 },
    ])).toEqual([{ start: 12, end: 17 }, { start: 20, end: 22 }]);
  });
  test("clamps to the clip, snaps near-edge cuts to the edge and drops slivers", () => {
    expect(planSilenceCuts(clipSpan, [{ start: 5, end: 10.5 }])).toEqual([{ start: 10, end: 10.5 }]);
    expect(planSilenceCuts(clipSpan, [{ start: 10.02, end: 12 }])).toEqual([{ start: 10, end: 12 }]);
    expect(planSilenceCuts(clipSpan, [{ start: 28, end: 29.98 }])).toEqual([{ start: 28, end: 30 }]);
    expect(planSilenceCuts(clipSpan, [{ start: 15, end: 15 + MIN_SILENCE_PIECE / 2 }])).toEqual([]);
  });
  test("throws on backwards, outside, and all-covering spans", () => {
    expect(() => planSilenceCuts(clipSpan, [{ start: 12, end: 12 }])).toThrow("VIDEO_EDITOR_SILENCE_SPAN");
    expect(() => planSilenceCuts(clipSpan, [{ start: 1, end: 10 }])).toThrow("VIDEO_EDITOR_SILENCE_RANGE");
    expect(() => planSilenceCuts(clipSpan, [{ start: 30, end: 31 }])).toThrow("VIDEO_EDITOR_SILENCE_RANGE");
    expect(() => planSilenceCuts(clipSpan, [{ start: 0, end: 40 }])).toThrow("VIDEO_EDITOR_SILENCE_ALL");
    expect(() => planSilenceCuts(clipSpan, [{ start: 10, end: 20 }, { start: 20, end: 30 }])).toThrow("VIDEO_EDITOR_SILENCE_ALL");
  });
});

describe("reframeSize and reframe_project", () => {
  test("every ratio gives even sides within the limits and the right shape", () => {
    for (const ratio of Object.keys(REFRAME_RATIOS) as ReframeRatio[]) {
      for (const current of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 640, height: 640 }]) {
        const size = reframeSize(current, ratio);
        expect(size.width % 2, ratio).toBe(0);
        expect(size.height % 2, ratio).toBe(0);
        expect(Math.max(size.width, size.height)).toBe(Math.max(current.width, current.height));
        const [a, b] = REFRAME_RATIOS[ratio];
        expect(size.width / size.height).toBeCloseTo(a / b, 1);
      }
    }
  });
  test("a huge canvas is scaled down to the maximum and a thin result is refused", () => {
    expect(reframeSize({ width: 7680, height: 4320 }, "9:16")).toEqual({ width: 2430, height: 4320 });
    expect(() => reframeSize({ width: 200, height: 200 }, "21:9")).toThrow("VIDEO_EDITOR_REFRAME_SIZE");
  });
  test("a second identical reframe is a no-op, and unknown ratios or fits are schema errors", () => {
    const once = run(project(), { type: "reframe_project", ratio: "1:1", fit: "cover" });
    expect(once.changed).toBe(true);
    expect(once.document.clips.filter((entry) => entry.kind === "media").every((entry) => resolveFit(entry as never) === "cover")).toBe(true);
    expect(run(once.document, { type: "reframe_project", ratio: "1:1", fit: "cover" }).changed).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "reframe_project", ratio: "3:2", fit: "cover" }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "reframe_project", ratio: "1:1", fit: "stretch" }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "reframe_project", ratio: "1:1" }).success).toBe(false);
  });
  test("round trip: reframing back with contain restores the canvas and the fit", () => {
    const base = project();
    const there = run(base, { type: "reframe_project", ratio: "9:16", fit: "cover" }).document;
    const back = run(there, { type: "reframe_project", ratio: "16:9", fit: "contain" }).document;
    expect([back.width, back.height]).toEqual([1920, 1080]);
    expect(back.clips).toEqual(base.clips);
  });
});
