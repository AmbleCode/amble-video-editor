import { describe, expect, test } from "vitest";
import { applyEditorOperation, defaultEditorDocument, editorOperationSchema, editorDocumentSchema, type EditorDocument, type VideoAsset } from "./editor";
import { importEditorDocument } from "./editor-import";
import { EASING_NAMES } from "./features/easing";

const NOW = "2026-12-21T00:00:00.000Z";
function context() {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => `i${(index += 1)}` };
}
const asset = (id: string, patch: Partial<VideoAsset> = {}): VideoAsset => ({
  id,
  kind: "video",
  name: `${id}.mp4`,
  mime: "video/mp4",
  bytes: 100,
  duration: 20,
  width: 1920,
  height: 1080,
  missing: false,
  source: { kind: "store", key: `assets/${id}/${id}.mp4` },
  ...patch,
});
function run(document: EditorDocument, operation: unknown) {
  return applyEditorOperation(document, editorOperationSchema.parse(operation), context()).document;
}
type Json = Record<string, any>;
const imported = (document: EditorDocument) => importEditorDocument({ id: "amble-x", document, now: 123 });

describe("importEditorDocument", () => {
  test("an empty project becomes an empty project with the same canvas", () => {
    const result = imported(defaultEditorDocument(NOW));
    expect(result.id).toBe("amble-x");
    expect(result.media).toEqual([]);
    expect(result.notes).toEqual([]);
    const project = result.project as Json;
    expect(project).toMatchObject({
      id: "amble-x",
      name: "Untitled video",
      createdAt: 123,
      modifiedAt: 123,
      settings: { width: 1920, height: 1080, frameRate: 30 },
      textClips: [],
      shapeClips: [],
    });
    expect(project.timeline.duration).toBe(0);
    // A black background is the editor's default and is not written.
    expect(project.timeline.backgroundFillMode).toBeUndefined();
  });

  test("a coloured background, markers and the project name are carried over", () => {
    let document = defaultEditorDocument(NOW);
    document = run(document, { type: "set_document", title: "Trip", background: "#112233" });
    document = run(document, { type: "add_marker", time: 3, label: "Hook", color: "#ff0000" });
    const project = imported(document).project as Json;
    expect(project.name).toBe("Trip");
    expect(project.timeline).toMatchObject({ backgroundFillMode: "color", layoutBackgroundColor: "#112233" });
    expect(project.timeline.markers).toEqual([{ id: expect.any(String), time: 3, label: "Hook", color: "#ff0000" }]);
  });

  test("assets that are stored are listed for upload, missing ones are reported", () => {
    let document: EditorDocument = { ...defaultEditorDocument(NOW), assets: [asset("a"), asset("b", { missing: true }), asset("c", { source: { kind: "workspace", path: "x/y.mp4" } as never })] };
    document = editorDocumentSchema.parse(document);
    const result = imported(document);
    expect(result.media.map((entry) => entry.mediaId)).toEqual(["a"]);
    expect(result.notes.filter((text) => text.includes("needs to be added again"))).toHaveLength(2);
    const items = (result.project as Json).mediaLibrary.items as Json[];
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ id: "a", type: "video", metadata: { duration: 20, width: 1920, height: 1080, frameRate: 30 } });
  });

  test("tracks are reversed, titles and shapes leave the track list, adjustments are noted", () => {
    let document: EditorDocument = { ...defaultEditorDocument(NOW), assets: [asset("a")] };
    document = run(document, { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 4 });
    document = run(document, { type: "add_title", text: "Hello", start: 0, duration: 2 });
    document = run(document, { type: "add_shape", start: 2, duration: 2, shape: { type: "ellipse" } });
    document = run(document, { type: "add_adjustment_layer", start: 4, duration: 2 });
    const result = imported(document);
    const project = result.project as Json;
    expect(project.timeline.tracks.map((track: Json) => track.id)).toEqual(["T1", "A1", "V1"]);
    expect(project.timeline.tracks.find((track: Json) => track.id === "T1").type).toBe("text");
    expect(project.textClips.length).toBeGreaterThanOrEqual(1);
    expect(project.textClips[0]).toMatchObject({ startTime: 0, duration: 2 });
    expect(project.shapeClips).toHaveLength(1);
    expect(result.notes).toContain("Adjustment layers were not carried over.");
    // Overlay clips count toward the length too (the adjustment layer ends at 6).
    expect(project.timeline.duration).toBe(6);
  });

  test("subtitles keep their times and styles; middle becomes center", () => {
    let document = defaultEditorDocument(NOW);
    document = run(document, { type: "add_subtitle", cues: [{ start: 1, end: 2.5, text: "Hi there" }] });
    document = run(document, { type: "set_subtitle_style", style: { position: "middle", fontSize: 60 } });
    const cue = ((imported(document).project as Json).timeline.subtitles as Json[])[0]!;
    expect(cue).toMatchObject({ text: "Hi there", startTime: 1, endTime: 2.5, style: { position: "center", fontSize: 60 } });
    expect(cue.style.backgroundColor).toMatch(/^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
  });

  test("settings with no counterpart are reported once", () => {
    let document = defaultEditorDocument(NOW);
    document = run(document, { type: "set_master_audio", normalize: { target: "podcast" } });
    document = run(document, { type: "set_range", in: 1, out: 4 });
    const notes = imported(document).notes;
    expect(notes).toContain("Master audio settings were not carried over.");
    expect(notes).toContain("The in and out range was not carried over.");
    expect(new Set(notes).size).toBe(notes.length);
  });

  test("every easing name maps to a named easing the other editor knows, or is reported", () => {
    for (const name of EASING_NAMES) {
      let document: EditorDocument = { ...defaultEditorDocument(NOW), assets: [asset("a")] };
      document = run(document, { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 4 });
      const clip = document.clips[0]!;
      document = run(document, {
        type: "set_keyframe",
        clipId: clip.id,
        property: "opacity",
        t: 0,
        value: 0.2,
        easing: name,
        ...(name === "bezier" ? { bezier: [0.1, 0.2, 0.3, 0.4] } : {}),
      });
      const result = imported(document);
      const track = ((result.project as Json).timeline.tracks as Json[]).find((entry) => entry.id === "V1")!;
      const frame = (track.clips[0].keyframes as Json[])[0]!;
      expect(typeof frame.easing, name).toBe("string");
      // The CSS keywords are kept as the other editor's legacy aliases; every other name is camelCase.
      if (!["ease-in", "ease-out", "ease-in-out"].includes(name)) expect(frame.easing, name).not.toMatch(/-/);
      expect(frame.property).toBe("opacity");
      expect(frame.value).toBe(0.2);
    }
  });

  test("the input document is not changed and the result is plain JSON", () => {
    let document: EditorDocument = { ...defaultEditorDocument(NOW), assets: [asset("a")] };
    document = run(document, { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 4 });
    document = run(document, { type: "add_title", text: "T", start: 0, duration: 1 });
    const before = JSON.stringify(document);
    const result = imported(document);
    expect(JSON.stringify(document)).toBe(before);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});
