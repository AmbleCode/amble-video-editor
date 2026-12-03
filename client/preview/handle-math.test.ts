import { describe, expect, it } from "vitest";
import { defaultEditorDocument, type EditorDocument, type VideoClip } from "../../shared/editor";
import { DEFAULT_TRANSFORM } from "../../shared/features/transform";
import { LOOKS } from "../../shared/looks";
import { EFFECT_ITEMS, LIBRARY_FILTERS, lookSwatch, searchLibrary } from "../tools/effects-library";
import {
  centre,
  corners,
  handleModel,
  moveBy,
  nudge,
  pivot,
  rotateTo,
  scaleTo,
  withTransform,
} from "./handle-math";

const NOW = "2026-11-02T00:00:00.000Z";

function documentWith(clip: Record<string, unknown>): {
  document: EditorDocument;
  clip: VideoClip;
} {
  const document: EditorDocument = {
    ...defaultEditorDocument(NOW),
    assets: [
      {
        id: "a",
        kind: "video",
        name: "a.mp4",
        mime: "video/mp4",
        bytes: 1,
        duration: 10,
        width: 1280,
        height: 720,
        missing: false,
        source: { kind: "store", key: "k" },
      },
    ],
  };
  const full = {
    id: "c1",
    kind: "media",
    trackId: "V1",
    assetId: "a",
    start: 0,
    duration: 5,
    inPoint: 0,
    opacity: 1,
    volume: 1,
    muted: false,
    ...clip,
  } as VideoClip;
  return { document: { ...document, clips: [full] }, clip: full };
}

describe("handle model", () => {
  it("a full-frame clip covers the canvas, scaled and moved clips follow", () => {
    const { document, clip } = documentWith({});
    const model = handleModel(clip, document)!;
    expect(model.base).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(centre(model)).toEqual({ x: 960, y: 540 });
    const scaled = withTransform(model, { ...DEFAULT_TRANSFORM, scale: 0.5, x: 0.25 });
    expect(centre(scaled)).toEqual({ x: 960 + 480, y: 540 });
    expect(corners(scaled)[0]).toEqual({ x: 960 + 480 - 480, y: 540 - 270 });
  });

  it("covers media, titles and shapes and ignores audio and adjustment clips", () => {
    const shape = documentWith({
      kind: "shape",
      assetId: undefined,
      shape: { type: "rectangle", x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    });
    expect(handleModel(shape.clip, shape.document)!.base).toEqual({
      x: 480,
      y: 270,
      w: 960,
      h: 540,
    });
    const title = documentWith({
      kind: "title",
      assetId: undefined,
      title: { text: "Hello", fontSize: 64, color: "#fff", background: "#000", position: "middle" },
    });
    const box = handleModel(title.clip, title.document)!;
    expect(box.base.w).toBeGreaterThan(100);
    expect(box.base.x + box.base.w / 2).toBeCloseTo(960, 6);
    expect(box.base.y + box.base.h / 2).toBeCloseTo(540, 6);
    const adjustment = documentWith({ kind: "adjustment", assetId: undefined });
    expect(handleModel(adjustment.clip, adjustment.document)).toBeNull();
    const audio = documentWith({});
    audio.document.assets[0]!.kind = "audio";
    expect(handleModel(audio.clip, audio.document)).toBeNull();
  });

  it("uses the crop and fit of a media clip", () => {
    const { document, clip } = documentWith({
      crop: { l: 0.25, t: 0, r: 0.25, b: 0 },
      fit: "contain",
    });
    const model = handleModel(clip, document)!;
    // 640x720 on 1920x1080 contained: 960 wide, centred.
    expect(model.base.w).toBeCloseTo(960, 6);
    expect(model.base.x).toBeCloseTo(480, 6);
  });
});

describe("drag maths", () => {
  const { document, clip } = documentWith({});
  const model = handleModel(clip, document)!;
  const small = withTransform(model, { ...DEFAULT_TRANSFORM, scale: 0.4 });

  it("moves by canvas pixels and snaps the box to the centre and edges", () => {
    const moved = moveBy(small, 100, -50, 0, false);
    expect(moved.x).toBeCloseTo(100 / 1920, 4);
    expect(moved.y).toBeCloseTo(-50 / 1080, 4);
    const snapped = moveBy(small, 4, -3, 8, true);
    expect(snapped.x).toBe(0);
    expect(snapped.y).toBe(0);
    expect(snapped.guideX).toBe(960);
    expect(snapped.guideY).toBe(540);
    // Dragging the box to the left edge snaps its edge to the canvas edge.
    const edge = moveBy(small, -(960 - 384) + 5, 0, 8, true);
    expect(edge.guideX).toBe(0);
    expect(edge.x).toBeCloseTo(-(960 - 384) / 1920, 4);
    const far = moveBy(small, 200, 200, 8, true);
    expect(far.guideX).toBeNull();
    expect(far.guideY).toBeNull();
  });

  it("scales by the ratio of pointer distances from the pivot and clamps", () => {
    const start = corners(small)[2];
    const centreX = pivot(small);
    const pointer = {
      x: centreX.x + (start.x - centreX.x) * 2,
      y: centreX.y + (start.y - centreX.y) * 2,
    };
    expect(scaleTo(small, start, pointer)).toBeCloseTo(0.8, 4);
    expect(scaleTo(small, start, { x: 960, y: 540 })).toBe(0.01);
    expect(scaleTo(small, { x: 960, y: 540 }, pointer)).toBe(0.4);
  });

  it("rotates by the angle swept about the pivot and snaps near 45 degrees", () => {
    const fixed = pivot(small);
    const start = { x: fixed.x + 100, y: fixed.y };
    expect(rotateTo(small, start, { x: fixed.x, y: fixed.y + 100 }, false)).toBe(90);
    expect(rotateTo(small, start, { x: fixed.x + 100, y: fixed.y + 98 }, true)).toBe(45);
    expect(rotateTo(small, start, { x: fixed.x + 100, y: fixed.y + 80 }, true)).toBeCloseTo(
      38.66,
      1,
    );
    const turned = withTransform(small, { ...small.transform, rotation: 170 });
    expect(rotateTo(turned, start, { x: fixed.x, y: fixed.y + 100 }, false)).toBe(-100);
  });

  it("nudges one pixel, ten with shift, and ignores other keys", () => {
    expect(nudge(model, "ArrowRight", false)).toEqual({ x: 0.0005, y: 0 });
    expect(nudge(model, "ArrowUp", true)!.y).toBeCloseTo(-10 / 1080, 4);
    expect(nudge(model, "a", false)).toBeNull();
  });
});

describe("effects library", () => {
  it("searches looks and effects by name, id and keywords", () => {
    const all = searchLibrary("", "all", null);
    expect(all.looks).toHaveLength(LOOKS.length);
    expect(all.effects.some((item) => item.mediaOnly)).toBe(false);
    expect(searchLibrary("noir", "all", null).looks.map((look) => look.id)).toContain("noir");
    expect(
      searchLibrary("green screen", "all", { kind: "media" } as VideoClip).effects.map(
        (item) => item.id,
      ),
    ).toEqual(["chroma-key"]);
    expect(searchLibrary("green screen", "all", { kind: "title" } as VideoClip).effects).toEqual(
      [],
    );
    expect(searchLibrary("grain", "effects", null).looks).toEqual([]);
    expect(searchLibrary("", "mono", null).looks.every((look) => look.category === "mono")).toBe(
      true,
    );
    expect(searchLibrary("", "mono", null).effects).toEqual([]);
    expect(searchLibrary("zzzz", "all", null)).toEqual({ looks: [], effects: [] });
    expect(LIBRARY_FILTERS.map((entry) => entry.id)).toEqual([
      "all",
      "cinematic",
      "vintage",
      "mono",
      "mood",
      "vivid",
      "effects",
    ]);
  });

  it("every effect item builds an operation for its clip", () => {
    for (const item of EFFECT_ITEMS) expect(item.operation("c9")).toMatchObject({ clipId: "c9" });
  });

  it("swatches show the look: black and white is neutral grey, warm looks lean red", () => {
    const bw = LOOKS.find((look) => look.id === "high-contrast-bw")!;
    for (const colour of lookSwatch(bw)) {
      const [r, g, b] = [1, 3, 5].map((index) =>
        Number.parseInt(colour.slice(index, index + 2), 16),
      );
      expect(Math.abs(r! - g!)).toBeLessThan(4);
      expect(Math.abs(g! - b!)).toBeLessThan(4);
    }
    const warm = lookSwatch(LOOKS.find((look) => look.id === "warm-drama")!);
    const blueOfSky = Number.parseInt(warm[1].slice(5, 7), 16);
    expect(blueOfSky).toBeLessThan(208);
    for (const look of LOOKS)
      for (const colour of lookSwatch(look)) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
  });
});
