import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
  type VideoAsset,
} from "../editor";

const NOW = "2026-12-21T00:00:00.000Z";
let counter = 0;
const context = () => ({ now: NOW, actor: "agent" as const, id: () => `x${(counter += 1)}` });
const asset = (id: string, kind: VideoAsset["kind"] = "video"): VideoAsset => ({
  id,
  kind,
  name: `${id}.mp4`,
  mime: kind === "audio" ? "audio/mpeg" : "video/mp4",
  bytes: 1,
  duration: kind === "image" ? null : 60,
  width: kind === "audio" ? null : 1920,
  height: kind === "audio" ? null : 1080,
  missing: false,
  source: { kind: "store", key: `assets/${id}/${id}.mp4` },
});

function run(document: EditorDocument, operation: unknown): EditorDocument {
  const before = JSON.stringify(document);
  const result = applyEditorOperation(document, editorOperationSchema.parse(operation), context());
  // Operations never mutate their input, and a changed result is always a valid document.
  expect(JSON.stringify(document), "input mutated").toBe(before);
  if (result.changed) {
    expect(result.document.revision).toBe(document.revision + 1);
    expect(() => validateEditorDocument(result.document)).not.toThrow();
  } else expect(result.document).toBe(document);
  return result.document;
}
function code(document: EditorDocument, operation: unknown): string {
  try {
    run(document, operation);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
const clipById = (document: EditorDocument, id: string) => document.clips.find((entry) => entry.id === id)!;

function base(): EditorDocument {
  let document: EditorDocument = { ...defaultEditorDocument(NOW), assets: [asset("m"), asset("n")] };
  const ids = ["v1", "v2"];
  for (const [index, id] of ids.entries()) {
    document = applyEditorOperation(
      document,
      { type: "add_clip", trackId: "V1", assetId: index === 0 ? "m" : "n", start: index * 10, duration: 10 },
      { now: NOW, actor: "agent", id: () => id },
    ).document;
  }
  return document;
}

describe("transitions", () => {
  test("add, update and remove a transition on a cut", () => {
    const added = run(base(), { type: "add_transition", clipId: "v2", edge: "in", transitionType: "fade", duration: 1 });
    expect(clipById(added, "v2")).toMatchObject({ transition: { in: { type: "fade", duration: 1 } } });
    const updated = run(added, { type: "update_transition", clipId: "v2", edge: "in", transitionType: "dissolve", duration: 2 });
    expect(clipById(updated, "v2")).toMatchObject({ transition: { in: { type: "dissolve", duration: 2 } } });
    const removed = run(updated, { type: "remove_transition", clipId: "v2", edge: "in" });
    expect(clipById(removed, "v2").transition?.in).toBeUndefined();
  });
  test("errors: missing transition, unknown clip, bad type and out-of-range duration", () => {
    expect(code(base(), { type: "remove_transition", clipId: "v1", edge: "out" })).toBe("VIDEO_EDITOR_TRANSITION_NOT_FOUND");
    expect(code(base(), { type: "update_transition", clipId: "v1", edge: "out", duration: 1 })).not.toBe("");
    expect(code(base(), { type: "add_transition", clipId: "ghost", edge: "in", transitionType: "fade" })).toBe("VIDEO_EDITOR_CLIP_NOT_FOUND");
    expect(editorOperationSchema.safeParse({ type: "add_transition", clipId: "v1", edge: "middle", transitionType: "fade" }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "add_transition", clipId: "v1", edge: "in", transitionType: "explode" }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "add_transition", clipId: "v1", edge: "in", transitionType: "fade", duration: 100 }).success).toBe(false);
  });
  test("a transition cannot go on audio", () => {
    let document = base();
    document = { ...document, assets: [...document.assets, asset("s", "audio")] };
    document = run(document, { type: "add_clip", trackId: "A1", assetId: "s", start: 0, duration: 5 });
    const audio = document.clips.find((entry) => entry.trackId === "A1")!;
    expect(code(document, { type: "add_transition", clipId: audio.id, edge: "in", transitionType: "fade" })).toBe("VIDEO_EDITOR_TRANSITION_TARGET");
  });
  test("splitting a clip with a transition keeps each edge on the right half", () => {
    let document = run(base(), { type: "add_transition", clipId: "v1", edge: "out", transitionType: "fade", duration: 0.5 });
    document = run(document, { type: "split_clip", clipId: "v1", at: 5 });
    const halves = document.clips.filter((entry) => entry.start < 10).sort((a, b) => a.start - b.start);
    expect(halves).toHaveLength(2);
    expect(halves[0]!.transition?.out).toBeUndefined();
    expect(halves[1]!.transition?.out).toBeDefined();
  });
});

describe("shapes, adjustment layers and overlays", () => {
  test("add_shape places a shape on a free overlay track, update_shape patches it", () => {
    const added = run(base(), { type: "add_shape", start: 1, duration: 3, shape: { type: "rectangle" } });
    const shape = added.clips.find((entry) => entry.kind === "shape")!;
    expect(shape).toMatchObject({ start: 1, duration: 3 });
    const updated = run(added, { type: "update_shape", clipId: shape.id, shape: { type: "ellipse" } });
    expect((clipById(updated, shape.id) as { shape: { type: string } }).shape.type).toBe("ellipse");
    expect(run(updated, { type: "update_shape", clipId: shape.id, shape: { type: "ellipse" } })).toBe(updated);
    expect(code(base(), { type: "update_shape", clipId: "v1", shape: { type: "ellipse" } })).toBe("VIDEO_EDITOR_CLIP_KIND");
    expect(code(base(), { type: "update_shape", clipId: "ghost", shape: {} })).not.toBe("");
  });
  test("overlays are placed on the title track; an overlap is refused, a second title track takes it", () => {
    const first = run(base(), { type: "add_shape", start: 0, duration: 5, shape: { type: "star" } });
    expect(code(first, { type: "add_shape", start: 2, duration: 5, shape: { type: "star" } })).toBe("VIDEO_EDITOR_OVERLAP");
    expect(code(first, { type: "add_shape", start: 5, duration: 5, shape: { type: "star" } })).toBe("");
    expect(code(first, { type: "add_shape", trackId: "V1", start: 20, duration: 1, shape: { type: "star" } })).toBe("VIDEO_EDITOR_TRACK_KIND");
    expect(code(first, { type: "add_shape", trackId: "nope", start: 20, duration: 1, shape: { type: "star" } })).toBe("VIDEO_EDITOR_TRACK_NOT_FOUND");
    const second = run(first, { type: "add_track", kind: "title", name: "More titles" });
    const added = run(second, { type: "add_shape", trackId: second.tracks.at(-1)!.id, start: 2, duration: 5, shape: { type: "star" } });
    expect(added.clips.filter((entry) => entry.kind === "shape")).toHaveLength(2);
  });
  test("add_adjustment_layer needs a positive duration and fits the time limit", () => {
    const added = run(base(), { type: "add_adjustment_layer", start: 0, duration: 4, opacity: 0.5 });
    expect(added.clips.find((entry) => entry.kind === "adjustment")).toMatchObject({ opacity: 0.5, duration: 4 });
    expect(editorOperationSchema.safeParse({ type: "add_adjustment_layer", start: 0, duration: 0 }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "add_adjustment_layer", start: 0, duration: 4, opacity: 2 }).success).toBe(false);
    expect(code(base(), { type: "add_adjustment_layer", start: 3599, duration: 5 })).toBe("VIDEO_EDITOR_TIME");
  });
});

describe("composite and transform", () => {
  test("blend, crop, flip, mask and chroma key set and clear their fields", () => {
    let document = run(base(), { type: "set_clip_blend", clipId: "v1", blendMode: "multiply" });
    expect(clipById(document, "v1")).toMatchObject({ blendMode: "multiply" });
    document = run(document, { type: "set_clip_blend", clipId: "v1", blendMode: "normal" });
    expect("blendMode" in clipById(document, "v1")).toBe(false);

    document = run(document, { type: "set_clip_crop", clipId: "v1", crop: { l: 0.1 } });
    expect((clipById(document, "v1") as { crop?: { l: number } }).crop?.l).toBe(0.1);
    expect(code(document, { type: "set_clip_crop", clipId: "v1", crop: {} })).toBe("VIDEO_EDITOR_VISUAL_EMPTY");

    const flipped = run(document, { type: "flip_clip", clipId: "v1", axis: "horizontal" });
    const flippedBack = run(flipped, { type: "flip_clip", clipId: "v1", axis: "horizontal" });
    expect(flipped).not.toEqual(document);
    expect(clipById(flippedBack, "v1")).toEqual(clipById(document, "v1"));

    document = run(document, { type: "set_clip_chroma_key", clipId: "v1", chromaKey: {} });
    expect((clipById(document, "v1") as { chromaKey?: unknown }).chromaKey).toBeDefined();
    document = run(document, { type: "set_clip_chroma_key", clipId: "v1", chromaKey: null });
    expect((clipById(document, "v1") as { chromaKey?: unknown }).chromaKey).toBeUndefined();

    document = run(document, { type: "set_clip_mask", clipId: "v1", mask: { invert: true } });
    expect((clipById(document, "v1") as { mask?: unknown }).mask).toBeDefined();
    expect(code(document, { type: "set_clip_mask", clipId: "v1", mask: {} })).toBe("VIDEO_EDITOR_VISUAL_EMPTY");
    document = run(document, { type: "set_clip_mask", clipId: "v1", mask: null });
    expect((clipById(document, "v1") as { mask?: unknown }).mask).toBeUndefined();
  });
  test("chroma key and crop are media-only", () => {
    const document = run(base(), { type: "add_title", text: "T", start: 30, duration: 2 });
    const title = document.clips.find((entry) => entry.kind === "title")!;
    expect(code(document, { type: "set_clip_chroma_key", clipId: title.id, chromaKey: {} })).not.toBe("");
    expect(code(document, { type: "set_clip_crop", clipId: title.id, crop: { l: 0.1 } })).not.toBe("");
  });
  test("a picture-in-picture preset moves and scales the clip, and every corner differs", () => {
    const positions = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
    const seen = new Set<string>();
    for (const position of positions) {
      const result = run(base(), { type: "apply_pip_preset", clipId: "v1", position, scale: 0.3 });
      const transform = (clipById(result, "v1") as { transform?: { x: number; y: number; scale: number } }).transform!;
      expect(transform.scale).toBe(0.3);
      seen.add(`${Math.sign(transform.x)},${Math.sign(transform.y)}`);
    }
    expect(seen.size).toBe(4);
    expect(editorOperationSchema.safeParse({ type: "apply_pip_preset", clipId: "v1", position: "centre" }).success).toBe(false);
  });
});

describe("tracks", () => {
  test("add, reorder and remove tracks; a track with clips needs deleteClips", () => {
    let document = run(base(), { type: "add_track", kind: "video", name: "Extra" });
    expect(document.tracks).toHaveLength(4);
    const extra = document.tracks.at(-1)!;
    expect(extra).toMatchObject({ kind: "video", name: "Extra" });
    document = run(document, { type: "reorder_track", trackId: extra.id, index: 0 });
    expect(document.tracks[0]!.id).toBe(extra.id);
    expect(run(document, { type: "reorder_track", trackId: extra.id, index: 0 })).toBe(document);
    expect(code(document, { type: "remove_track", trackId: "V1" })).not.toBe("");
    const removed = run(document, { type: "remove_track", trackId: "V1", deleteClips: true });
    expect(removed.clips).toEqual([]);
    expect(removed.tracks.map((track) => track.id)).not.toContain("V1");
    expect(code(base(), { type: "remove_track", trackId: "ghost" })).toBe("VIDEO_EDITOR_TRACK_NOT_FOUND");
    expect(code(base(), { type: "reorder_track", trackId: "V1", index: 11 })).not.toBe("");
  });
  test("the track limit is enforced and leaves the document alone", () => {
    let document = base();
    while (document.tracks.length < 12) document = run(document, { type: "add_track", kind: "video" });
    expect(code(document, { type: "add_track", kind: "audio" })).toBe("VIDEO_EDITOR_TRACK_LIMIT");
    expect(document.tracks).toHaveLength(12);
  });
});

describe("markers, range and keyframes", () => {
  test("markers can be added, updated, removed and the last removal drops the field", () => {
    let document = run(base(), { type: "add_marker", time: 4, label: "A" });
    const id = document.markers![0]!.id;
    document = run(document, { type: "update_marker", markerId: id, time: 6, label: "B", color: "#00ff00" });
    expect(document.markers![0]).toMatchObject({ time: 6, label: "B", color: "#00ff00" });
    expect(run(document, { type: "update_marker", markerId: id, label: "B" })).toBe(document);
    expect(code(document, { type: "update_marker", markerId: "ghost", label: "x" })).toBe("VIDEO_EDITOR_MARKER_NOT_FOUND");
    document = run(document, { type: "remove_marker", markerId: id });
    expect("markers" in document).toBe(false);
    expect(code(document, { type: "remove_marker", markerId: id })).toBe("VIDEO_EDITOR_MARKER_NOT_FOUND");
  });
  test("range set, clear and clear when absent is a no-op", () => {
    let document = run(base(), { type: "set_range", in: 2, out: 8 });
    expect(document.range).toEqual({ in: 2, out: 8 });
    document = run(document, { type: "clear_range" });
    expect(document.range).toBeUndefined();
    expect(run(document, { type: "clear_range" })).toBe(document);
    expect(code(base(), { type: "set_range", in: 5, out: 5 })).not.toBe("");
    expect(code(base(), { type: "set_range", in: 5, out: 3 })).not.toBe("");
  });
  test("keyframes can be set, moved and removed; collisions and unknown ones fail", () => {
    let document = run(base(), { type: "set_keyframe", clipId: "v1", property: "opacity", t: 0, value: 0 });
    document = run(document, { type: "set_keyframe", clipId: "v1", property: "opacity", t: 4, value: 1 });
    const moved = run(document, { type: "move_keyframe", clipId: "v1", property: "opacity", from: 4, to: 6, value: 0.5 });
    expect(JSON.stringify(clipById(moved, "v1"))).toContain("0.5");
    expect(code(document, { type: "move_keyframe", clipId: "v1", property: "opacity", from: 4, to: 0 })).not.toBe("");
    expect(code(document, { type: "move_keyframe", clipId: "v1", property: "opacity", from: 3, to: 5 })).not.toBe("");
    const removed = run(document, { type: "remove_keyframe", clipId: "v1", property: "opacity", t: 4 });
    expect(JSON.stringify(clipById(removed, "v1"))).not.toContain('"t":4');
    expect(code(document, { type: "remove_keyframe", clipId: "v1", property: "opacity", t: 5 })).not.toBe("");
    expect(code(base(), { type: "remove_keyframe", clipId: "v1", property: "opacity", t: 0 })).toBe("VIDEO_EDITOR_KEYFRAME_NOT_FOUND");
    expect(code(base(), { type: "set_keyframe", clipId: "v1", property: "opacity", t: 0, value: 5 })).toBe("VIDEO_EDITOR_KEYFRAME_VALUE");
    expect(code(base(), { type: "set_keyframe", clipId: "v1", property: "not.a.property", t: 0, value: 1 })).not.toBe("");
  });
});

describe("subtitles", () => {
  const withCues = () =>
    run(base(), { type: "add_subtitle", cues: [{ start: 0, end: 2, text: "Hello big world" }, { start: 3, end: 5, text: "Second" }] });
  test("add, update, split, merge, shift and remove keep cues ordered and non-overlapping", () => {
    let document = withCues();
    const [first, second] = document.subtitles!.map((cue) => cue.id);
    document = run(document, { type: "update_subtitle", cueId: first, text: "Hello there big world" });
    expect(document.subtitles![0]!.text).toBe("Hello there big world");
    document = run(document, { type: "split_subtitle", cueId: first, at: 1 });
    expect(document.subtitles).toHaveLength(3);
    expect(document.subtitles![0]!.end).toBe(1);
    expect(document.subtitles![1]!.start).toBe(1);
    expect(document.subtitles!.map((cue) => cue.text).join(" ").replace(/\s+/g, " ")).toBe("Hello there big world Second");
    const ids = document.subtitles!.map((cue) => cue.id);
    document = run(document, { type: "merge_subtitles", cueIds: [ids[0]!, ids[1]!] });
    expect(document.subtitles).toHaveLength(2);
    expect(document.subtitles![0]).toMatchObject({ start: 0, end: 2 });
    document = run(document, { type: "shift_subtitles", delta: 1, cueIds: [second!] });
    expect(document.subtitles!.find((cue) => cue.id === second)).toMatchObject({ start: 4, end: 6 });
    document = run(document, { type: "remove_subtitle", cueIds: [second!] });
    expect(document.subtitles).toHaveLength(1);
    document = run(document, { type: "remove_subtitle", all: true });
    expect(document.subtitles ?? []).toHaveLength(0);
  });
  test("errors: unknown cue, split outside the cue, merge of one, remove with no target", () => {
    const document = withCues();
    const [first] = document.subtitles!.map((cue) => cue.id);
    expect(code(document, { type: "update_subtitle", cueId: "ghost", text: "x" })).toBe("VIDEO_EDITOR_SUBTITLE_NOT_FOUND");
    expect(code(document, { type: "split_subtitle", cueId: first, at: 2 })).not.toBe("");
    expect(code(document, { type: "split_subtitle", cueId: first, at: 10 })).not.toBe("");
    expect(code(document, { type: "merge_subtitles", cueIds: [first, first] })).toBe("VIDEO_EDITOR_SUBTITLE_NOT_FOUND");
    expect(code(document, { type: "remove_subtitle" })).toBe("VIDEO_EDITOR_SUBTITLE_NOT_FOUND");
    expect(code(document, { type: "shift_subtitles", delta: -10 })).not.toBe("");
    expect(editorOperationSchema.safeParse({ type: "merge_subtitles", cueIds: ["a"] }).success).toBe(false);
  });
  test("backwards cues are refused; overlapping cues are allowed (two speakers)", () => {
    expect(code(base(), { type: "add_subtitle", cues: [{ start: 2, end: 1, text: "x" }] })).not.toBe("");
    expect(code(withCues(), { type: "add_subtitle", cues: [{ start: 1, end: 4, text: "x" }] })).toBe("");
  });
  test("import_srt appends or replaces, with an offset", () => {
    const srt = "1\n00:00:10,000 --> 00:00:12,000\nFrom file\n\n2\n00:00:13,000 --> 00:00:14,500\nSecond line\n";
    let document = run(withCues(), { type: "import_srt", text: srt });
    expect(document.subtitles).toHaveLength(4);
    document = run(withCues(), { type: "import_srt", text: srt, mode: "replace", offset: 2 });
    expect(document.subtitles!.map((cue) => [cue.start, cue.end])).toEqual([[12, 14], [15, 16.5]]);
    expect(code(base(), { type: "import_srt", text: "this is not subtitles" })).not.toBe("");
  });
  test("a style preset applies to all cues, and per-cue style overrides only those cues", () => {
    let document = withCues();
    const [first] = document.subtitles!.map((cue) => cue.id);
    document = run(document, { type: "set_subtitle_style", style: { fontSize: 70 }, cueIds: [first!] });
    expect(document.subtitles![0]!.style?.fontSize).toBe(70);
    expect(document.subtitles![1]!.style).toBeUndefined();
    expect(code(document, { type: "set_subtitle_style", preset: "does-not-exist" })).not.toBe("");
    // Naming cues but no style changes nothing.
    expect(run(document, { type: "set_subtitle_style", cueIds: [first!] })).toBe(document);
  });
});

describe("titles and fades", () => {
  test("styled titles and style patches", () => {
    let document = run(base(), { type: "add_styled_title", text: "Big", start: 0, duration: 3 });
    const title = document.clips.find((entry) => entry.kind === "title")!;
    document = run(document, { type: "set_title_style", clipId: title.id, style: { fontSize: 99 } });
    expect((clipById(document, title.id) as { title: { fontSize: number } }).title.fontSize).toBe(99);
    expect(code(document, { type: "set_title_style", clipId: "v1", style: { fontSize: 99 } })).toBe("VIDEO_EDITOR_CLIP_KIND");
    expect(code(document, { type: "set_title_style", clipId: title.id, preset: "nope" })).not.toBe("");
  });
  test("fades are limited to the clip and zero removes them", () => {
    let document = run(base(), { type: "set_clip_fade", clipId: "v1", fadeIn: 2, fadeOut: 1 });
    expect(clipById(document, "v1")).toMatchObject({ fadeIn: 2, fadeOut: 1 });
    document = run(document, { type: "set_clip_fade", clipId: "v1", fadeIn: 0 });
    expect("fadeIn" in clipById(document, "v1") && (clipById(document, "v1") as { fadeIn?: number }).fadeIn).toBeFalsy();
    expect(editorOperationSchema.safeParse({ type: "set_clip_fade", clipId: "v1", fadeIn: -1 }).success).toBe(false);
  });
});
