import { describe, expect, test } from "vitest";
import {
  VIDEO_EDITOR_SCHEMA_VERSION,
  defaultEditorDocument,
  editorDocumentSchema,
  videoClipSchema,
} from "./editor";
import { migrateDocument, migrateStoredProject } from "./migrations";

const V1_DOCUMENT = {
  schemaVersion: 1,
  revision: 2,
  title: "Old project",
  width: 1280,
  height: 720,
  fps: 24,
  background: "#101010",
  updatedAt: "2026-10-01T00:00:00.000Z",
  assets: [],
  tracks: [{ id: "T1", kind: "title", name: "Titles", muted: false, hidden: false }],
  clips: [
    {
      id: "t",
      kind: "title",
      trackId: "T1",
      title: { text: "Hi", fontSize: 48, color: "#ffffff", background: "#000000", position: "top" },
      start: 0,
      duration: 2,
      inPoint: 0,
      opacity: 1,
      volume: 0,
      muted: true,
    },
  ],
};

describe("document migration", () => {
  test("v1 is rejected by the v2 schema until it is migrated", () => {
    expect(editorDocumentSchema.safeParse(V1_DOCUMENT).success).toBe(false);
    const parsed = editorDocumentSchema.parse(migrateDocument(V1_DOCUMENT));
    expect(parsed.schemaVersion).toBe(VIDEO_EDITOR_SCHEMA_VERSION);
    expect(parsed.clips[0]).toMatchObject({ id: "t", kind: "title" });
  });

  test("migration is idempotent and does not mutate its input", () => {
    const snapshot = JSON.stringify(V1_DOCUMENT);
    const once = migrateDocument(V1_DOCUMENT);
    expect(migrateDocument(once)).toEqual(once);
    expect(JSON.stringify(V1_DOCUMENT)).toBe(snapshot);
  });

  test("unknown and non-object input pass through for the schema to reject", () => {
    expect(migrateDocument(null)).toBeNull();
    expect(migrateDocument({ schemaVersion: 99 })).toEqual({ schemaVersion: 99 });
    expect(migrateStoredProject("x")).toBe("x");
    expect(migrateStoredProject({ schemaVersion: 2, document: V1_DOCUMENT })).toEqual({
      schemaVersion: 2,
      document: V1_DOCUMENT,
    });
  });

  test("the default document is current and carries none of the optional fields", () => {
    const document = defaultEditorDocument("2026-11-02T00:00:00.000Z");
    expect(document.schemaVersion).toBe(VIDEO_EDITOR_SCHEMA_VERSION);
    expect(Object.keys(document).sort()).toEqual([
      "assets",
      "background",
      "clips",
      "fps",
      "height",
      "revision",
      "schemaVersion",
      "title",
      "tracks",
      "updatedAt",
      "width",
    ]);
    expect(editorDocumentSchema.safeParse(document).success).toBe(true);
  });
});

describe("v2 optional fields", () => {
  const base = {
    id: "m",
    kind: "media",
    trackId: "V1",
    assetId: "a",
    start: 0,
    duration: 5,
    inPoint: 0,
    opacity: 1,
    volume: 1,
    muted: false,
  };

  test("fill neutral defaults inside a partial object and keep bounds strict", () => {
    const clip = videoClipSchema.parse({ ...base, transform: { scale: 2 }, crop: { l: 0.1 } });
    expect(clip.kind === "media" && clip.transform).toMatchObject({
      x: 0,
      y: 0,
      scale: 2,
      rotation: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      flipH: false,
      flipV: false,
    });
    for (const bad of [
      { transform: { scale: 0 } },
      { transform: { rotation: 400 } },
      { crop: { l: 0.99 } },
      { filters: { brightness: 2 } },
      { filters: { blur: -1 } },
      { color: { gamma: { r: 0 } } },
      { blendMode: "plus" },
      { fit: "tile" },
      { speed: 0 },
      { speed: 11 },
      { fadeIn: 61 },
      { audio: { pan: 2 } },
      { chromaKey: { color: "green" } },
      { keyframes: { "transform.x": [{ t: -1, value: 0 }] } },
      { keyframes: { "bad key!": [{ t: 0, value: 0 }] } },
      { unknownField: 1 },
    ]) {
      expect(videoClipSchema.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });

  test("accepts every planned optional field together", () => {
    const parsed = videoClipSchema.parse({
      ...base,
      transform: {
        x: 0.1,
        y: -0.1,
        scale: 1.5,
        rotation: 15,
        anchorX: 0,
        anchorY: 1,
        flipH: true,
        flipV: false,
      },
      crop: { l: 0.1, t: 0.1, r: 0.1, b: 0.1 },
      fit: "cover",
      filters: {
        brightness: 0.2,
        contrast: -0.1,
        saturation: 0.3,
        hue: 20,
        blur: 3,
        grayscale: 0.1,
        sepia: 0,
        invert: 0,
        vignette: 0.2,
        grain: 0.1,
        sharpen: 0.4,
        preset: "warm",
      },
      color: {
        temperature: 0.2,
        tint: 0,
        exposure: 0.5,
        highlights: -0.2,
        shadows: 0.1,
        lift: { r: 0.1 },
        gamma: { g: 1.2 },
        gain: { b: 1.1 },
        curves: {
          master: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
        hsl: [{ band: "red", hue: 0.1 }],
        lut: { id: "film-1" },
      },
      blendMode: "multiply",
      mask: { shape: "ellipse", feather: 0.2 },
      chromaKey: { color: "#00ff00" },
      speed: 2,
      reverse: true,
      fadeIn: 1,
      fadeOut: 2,
      keyframes: {
        opacity: [
          { t: 0, value: 0 },
          { t: 1, value: 1, easing: "ease-out" },
        ],
      },
      transition: { in: { type: "fade" }, out: { type: "wipe-left", duration: 1 } },
      audio: {
        pan: -0.5,
        eq: { low: 3 },
        compressor: {},
        reverb: { mix: 0.2 },
        delay: { mix: 0.1 },
        duck: { enabled: true },
      },
    });
    expect(parsed.kind === "media" && parsed.mask).toMatchObject({
      shape: "ellipse",
      x: 0.5,
      invert: false,
    });
    expect(parsed.kind === "media" && parsed.transition?.in).toMatchObject({
      duration: 0.5,
      easing: "ease-in-out",
    });
  });

  test("shape and adjustment clips and styled titles are valid", () => {
    const overlay = {
      trackId: "T1",
      start: 0,
      duration: 2,
      inPoint: 0,
      opacity: 1,
      volume: 0,
      muted: true,
    };
    expect(
      videoClipSchema.safeParse({
        ...overlay,
        id: "s",
        kind: "shape",
        shape: { type: "star", sides: 5 },
      }).success,
    ).toBe(true);
    expect(
      videoClipSchema.safeParse({ ...overlay, id: "s", kind: "shape", shape: { type: "blob" } })
        .success,
    ).toBe(false);
    expect(
      videoClipSchema.safeParse({
        ...overlay,
        trackId: "V1",
        id: "adj",
        kind: "adjustment",
        filters: { sepia: 1 },
      }).success,
    ).toBe(true);
    expect(
      videoClipSchema.safeParse({
        ...overlay,
        id: "t",
        kind: "title",
        title: {
          text: "Hi",
          fontSize: 40,
          color: "#ffffff",
          background: "#000000",
          position: "middle",
          font: "Georgia",
          weight: 700,
          align: "left",
          outline: { width: 3 },
          shadow: {},
          animation: { preset: "pop" },
        },
      }).success,
    ).toBe(true);
  });

  test("document and track extensions are optional and bounded", () => {
    const document = defaultEditorDocument("2026-11-02T00:00:00.000Z");
    const next = {
      ...document,
      markers: [{ id: "m1", time: 3, label: "Beat" }],
      range: { in: 1, out: 5 },
      subtitles: [{ id: "c1", start: 0, end: 2, text: "Hello" }],
      tracks: document.tracks.map((track) =>
        Object.assign({}, track, { locked: false, solo: true }),
      ),
    };
    expect(editorDocumentSchema.safeParse(next).success).toBe(true);
    expect(editorDocumentSchema.safeParse({ ...next, range: null }).success).toBe(true);
    expect(editorDocumentSchema.safeParse({ ...next, range: { in: 1 } }).success).toBe(false);
    expect(
      editorDocumentSchema.safeParse({ ...next, subtitles: [{ id: "c1", start: 0, end: 2 }] })
        .success,
    ).toBe(false);
  });
});
