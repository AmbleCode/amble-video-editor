import { describe, expect, it } from "vitest";
import type { EditorDocument, VideoAsset, VideoClip } from "../../shared/editor";
import { BLEND_MODES, DEFAULT_MASK, type BlendMode } from "../../shared/features/composite";
import { DEFAULT_TRANSFORM, type ClipTransform } from "../../shared/features/transform";
import type { DomCanvas, DomCanvasContext, DomImage } from "../dom";
import { blendToComposite, compositeStage, supportsComposite } from "./composite";
import { colorStage } from "./color";
import { overlayFinishStage, runEffects } from "./draw";
import { filtersStage } from "./filters";
import {
  boundsOf,
  layoutMedia,
  mapPoint,
  placeRect,
  snapAngle,
  snapBox,
  transformedCorners,
} from "./clip-geometry";
import { CLIP_STAGES, createFrameState, runClipStages } from "./index";
import {
  blendColors,
  blendOnto,
  chromaKeyAlpha,
  chromaKeyPixels,
  grainPixels,
  maskCoverage,
  maskPixels,
  noiseAt,
  planChromaKey,
  sharpenPixels,
  vignetteEffect,
} from "./pixels";
import { animatedTransform, transformStage } from "./transform";
import type { RenderStageInput } from "./types";

interface Call {
  name: string;
  args: unknown[];
}

/** A recording context with real property storage and a byte buffer for get/putImageData. */
function fakeContext(options: { composite?: "all" | "none"; canvas?: DomCanvas } = {}) {
  const calls: Call[] = [];
  const props: Record<string, unknown> = {
    globalAlpha: 1,
    filter: "none",
    globalCompositeOperation: "source-over",
    canvas: options.canvas,
  };
  const images: { width: number; height: number; data: Uint8ClampedArray }[] = [];
  const ctx = new Proxy(
    {},
    {
      get(_target, key: string) {
        if (key in props) return props[key];
        if (key === "measureText") return (text: string) => ({ width: text.length * 10 });
        if (key === "getImageData") {
          return (_x: number, _y: number, width: number, height: number) => {
            calls.push({ name: key, args: [width, height] });
            const image = {
              width,
              height,
              data: new Uint8ClampedArray(width * height * 4).fill(100),
            };
            images.push(image);
            return image;
          };
        }
        if (key === "createRadialGradient") {
          return (...args: unknown[]) => {
            calls.push({ name: key, args });
            return {
              addColorStop: (offset: number, color: string) =>
                calls.push({ name: "stop", args: [offset, color] }),
            };
          };
        }
        return (...args: unknown[]) => {
          calls.push({ name: key, args });
        };
      },
      set(_target, key: string, value) {
        if (
          key === "globalCompositeOperation" &&
          options.composite === "none" &&
          value === "color-dodge"
        ) {
          calls.push({ name: "rejected", args: [value] });
          return true; // an engine that ignores the operation
        }
        props[key] = value;
        if (key === "globalCompositeOperation" || key === "filter")
          calls.push({ name: `set ${key}`, args: [value] });
        return true;
      },
    },
  ) as DomCanvasContext;
  return { ctx, calls, props, images };
}

const documentStub = {
  width: 1280,
  height: 720,
  fps: 30,
  background: "#000",
  assets: [],
  tracks: [],
  clips: [],
} as unknown as EditorDocument;

function mediaAsset(): VideoAsset {
  return {
    id: "a1",
    kind: "image",
    name: "a",
    mime: "image/png",
    bytes: 1,
    duration: null,
    width: 640,
    height: 480,
    missing: false,
    source: { kind: "store", key: "k" },
  };
}
function mediaClip(extra: Record<string, unknown> = {}): VideoClip {
  return {
    id: "c1",
    kind: "media",
    trackId: "V1",
    assetId: "a1",
    start: 0,
    duration: 5,
    inPoint: 0,
    opacity: 1,
    volume: 1,
    muted: false,
    ...extra,
  } as VideoClip;
}
function titleClip(extra: Record<string, unknown> = {}): VideoClip {
  return {
    id: "t1",
    kind: "title",
    trackId: "T1",
    start: 0,
    duration: 5,
    inPoint: 0,
    opacity: 1,
    volume: 0,
    muted: true,
    title: {
      text: "Hi",
      fontSize: 40,
      color: "#ffffff",
      background: "#000000",
      position: "middle",
    },
    ...extra,
  } as VideoClip;
}

function build(
  clip: VideoClip,
  options: { composite?: "all" | "none"; scratchCanvas?: DomCanvas; mainCanvas?: DomCanvas } = {},
) {
  const fake = fakeContext({ composite: options.composite, canvas: options.mainCanvas });
  const isMedia = clip.kind === "media";
  const element = isMedia ? ({} as DomImage) : null;
  const input: RenderStageInput = {
    ctx: fake.ctx,
    clip,
    document: documentStub,
    frameTime: 1,
    element,
    asset: isMedia ? mediaAsset() : null,
    sourceWidth: isMedia ? 640 : 0,
    sourceHeight: isMedia ? 480 : 0,
    canvasWidth: 1280,
    canvasHeight: 720,
    playing: false,
    state: createFrameState({
      clip,
      frameTime: 1,
      canvasWidth: 1280,
      canvasHeight: 720,
      sourceWidth: isMedia ? 640 : 0,
      sourceHeight: isMedia ? 480 : 0,
    }),
    seek: async () => true,
    scratch: () => {
      if (!options.scratchCanvas) throw new Error("scratch not expected");
      return options.scratchCanvas;
    },
  };
  return { input, ...fake };
}

describe("layoutMedia", () => {
  const base = { canvasWidth: 1280, canvasHeight: 720, sourceWidth: 640, sourceHeight: 480 };
  const noCrop = { l: 0, t: 0, r: 0, b: 0 };
  it("contain letterboxes a 4:3 source on 16:9", () => {
    const layout = layoutMedia({ ...base, crop: noCrop, fit: "contain" });
    expect(layout.src).toEqual({ x: 0, y: 0, w: 640, h: 480 });
    expect(layout.base).toEqual({ x: 160, y: 0, w: 960, h: 720 });
  });
  it("cover fills the canvas by trimming the source", () => {
    const layout = layoutMedia({ ...base, crop: noCrop, fit: "cover" });
    expect(layout.base).toEqual({ x: 0, y: 0, w: 1280, h: 720 });
    expect(layout.src.w).toBe(640);
    expect(layout.src.h).toBeCloseTo(360, 6);
    expect(layout.src.y).toBeCloseTo(60, 6);
  });
  it("stretch maps the whole source onto the canvas", () => {
    const layout = layoutMedia({ ...base, crop: noCrop, fit: "stretch" });
    expect(layout.base).toEqual({ x: 0, y: 0, w: 1280, h: 720 });
    expect(layout.src).toEqual({ x: 0, y: 0, w: 640, h: 480 });
  });
  it("crop shrinks the source before fitting", () => {
    const layout = layoutMedia({ ...base, crop: { l: 0.25, t: 0, r: 0.25, b: 0 }, fit: "contain" });
    expect(layout.src).toEqual({ x: 160, y: 0, w: 320, h: 480 });
    expect(layout.base.w / layout.base.h).toBeCloseTo(320 / 480, 6);
    expect(layout.base.h).toBe(720);
  });
  it("an unknown source size falls back to the canvas", () => {
    const layout = layoutMedia({
      ...base,
      sourceWidth: 0,
      sourceHeight: 0,
      crop: noCrop,
      fit: "contain",
    });
    expect(layout.base).toEqual({ x: 0, y: 0, w: 1280, h: 720 });
  });
});

describe("placement maths", () => {
  const canvas = { x: 0, y: 0, w: 1280, h: 720 };
  const move = (patch: Partial<ClipTransform>): ClipTransform => ({
    ...DEFAULT_TRANSFORM,
    ...patch,
  });

  it("scale about the centre keeps the centre and an offset moves by canvas fractions", () => {
    const placed = placeRect(canvas, canvas, move({ scale: 0.5, x: 0.25, y: -0.1 }), 1280, 720);
    expect(placed.dest).toEqual({ x: 320 + 320, y: 180 - 72, w: 640, h: 360 });
    expect(placed.anchor).toEqual({ x: 640 + 320, y: 360 - 72 });
  });

  it("scale about a corner anchor keeps that corner fixed", () => {
    const placed = placeRect(
      canvas,
      canvas,
      move({ scale: 0.5, anchorX: 0, anchorY: 0 }),
      1280,
      720,
    );
    expect(placed.dest).toEqual({ x: 0, y: 0, w: 640, h: 360 });
  });

  it("transformed corners agree with the drawn rect when there is no rotation", () => {
    const transform = move({ scale: 0.4, x: -0.2, y: 0.3 });
    const placed = placeRect(canvas, canvas, transform, 1280, 720);
    const corners = transformedCorners(canvas, canvas, transform, 1280, 720);
    expect(corners[0].x).toBeCloseTo(placed.dest.x, 6);
    expect(corners[0].y).toBeCloseTo(placed.dest.y, 6);
    expect(corners[2].x).toBeCloseTo(placed.dest.x + placed.dest.w, 6);
    expect(corners[2].y).toBeCloseTo(placed.dest.y + placed.dest.h, 6);
  });

  it("rotation turns the corners about the anchor and a flip mirrors them", () => {
    const rotated = mapPoint({ x: 1280, y: 360 }, canvas, move({ rotation: 90 }), 1280, 720);
    expect(rotated.x).toBeCloseTo(640, 6);
    expect(rotated.y).toBeCloseTo(360 + 640, 6);
    const mirrored = mapPoint({ x: 1280, y: 0 }, canvas, move({ flipH: true }), 1280, 720);
    expect(mirrored).toEqual({ x: 0, y: 0 });
    const bounds = boundsOf(transformedCorners(canvas, canvas, move({ rotation: 90 }), 1280, 720));
    expect(bounds.w).toBeCloseTo(720, 6);
    expect(bounds.h).toBeCloseTo(1280, 6);
  });

  it("snaps a box to the canvas centre and edges, and angles to 45 degrees", () => {
    const centred = snapBox({ x: 300, y: 100, w: 680, h: 100 }, 1280, 720, 8);
    expect(centred.dx).toBe(0); // 300 + 340 = 640 is already the centre
    expect(centred.vertical).toBe(640);
    const near = snapBox({ x: 304, y: 3, w: 680, h: 100 }, 1280, 720, 8);
    expect(near.dx).toBe(-4);
    expect(near.dy).toBe(-3);
    expect(near.horizontal).toBe(0);
    const far = snapBox({ x: 100, y: 100, w: 100, h: 100 }, 1280, 720, 8);
    expect(far).toEqual({ dx: 0, dy: 0, vertical: null, horizontal: null });
    expect(snapAngle(44)).toBe(45);
    expect(snapAngle(40)).toBe(40);
    expect(snapAngle(-88, 45, 3)).toBe(-90);
  });
});

describe("transform stage", () => {
  it("is the old contain fit with no transform", async () => {
    const { input } = build(mediaClip());
    await transformStage.run(input);
    expect(input.state.dest).toEqual({ x: 160, y: 0, w: 960, h: 720 });
    expect(input.state.rotation).toBe(0);
  });

  it("applies crop, cover fit, scale, offset, rotation and flips for media", async () => {
    const clip = mediaClip({
      crop: { l: 0.1, t: 0, r: 0.1, b: 0 },
      fit: "cover",
      transform: { ...DEFAULT_TRANSFORM, scale: 0.5, x: 0.1, rotation: 30, flipH: true },
    });
    const { input } = build(clip);
    await transformStage.run(input);
    expect(input.state.dest).toEqual({ x: 320 + 128, y: 180, w: 640, h: 360 });
    expect(input.state.anchor).toEqual({ x: 640 + 128, y: 360 });
    expect(input.state.rotation).toBe(30);
    expect(input.state.flipH).toBe(true);
    expect(input.state.src.x).toBeCloseTo(64, 6);
  });

  it("maps the whole canvas layer for titles and leaves adjustment layers alone", async () => {
    const title = build(titleClip({ transform: { ...DEFAULT_TRANSFORM, scale: 0.5, y: 0.25 } }));
    await transformStage.run(title.input);
    expect(title.input.state.dest).toEqual({ x: 320, y: 180 + 180, w: 640, h: 360 });
    const adjustment = build({ ...titleClip(), kind: "adjustment" } as unknown as VideoClip);
    const before = { ...adjustment.input.state.dest };
    await transformStage.run(adjustment.input);
    expect(adjustment.input.state.dest).toEqual(before);
  });

  it("reads keyframed values from state.animated", () => {
    const { input } = build(mediaClip());
    input.state.animated["transform.x"] = 0.5;
    input.state.animated["transform.scale"] = 0;
    const transform = animatedTransform(input.state, DEFAULT_TRANSFORM);
    expect(transform.x).toBe(0.5);
    expect(transform.scale).toBe(0.01);
  });
});

describe("filters stage", () => {
  it("adds nothing for an unfiltered clip", async () => {
    const { input } = build(mediaClip());
    await filtersStage.run(input);
    expect(input.state.filters).toEqual([]);
    expect(input.state.effects).toEqual([]);
  });

  it("maps fields to CSS fragments, scales blur to the canvas and queues pixel effects", async () => {
    const filters = {
      brightness: 0.2,
      contrast: -0.5,
      saturation: 0.5,
      hue: 30,
      blur: 10,
      grayscale: 0.25,
      sepia: 0.5,
      invert: 1,
      vignette: 0.5,
      grain: 0.2,
      sharpen: 0.4,
      preset: null,
    };
    const { input } = build(mediaClip({ filters }));
    input.canvasHeight = 360; // half the project height
    await filtersStage.run(input);
    expect(input.state.filters).toEqual([
      "brightness(1.2)",
      "contrast(0.5)",
      "saturate(1.5)",
      "hue-rotate(30deg)",
      "blur(5px)",
      "grayscale(0.25)",
      "sepia(0.5)",
      "invert(1)",
    ]);
    expect(input.state.effects.map((effect) => effect.id)).toEqual([
      "vignette",
      "sharpen",
      "grain",
    ]);
  });

  it("uses keyframed values over the stored one", async () => {
    const { input } = build(mediaClip());
    input.state.animated["filters.blur"] = 8;
    input.state.animated["filters.brightness"] = -0.5;
    await filtersStage.run(input);
    expect(input.state.filters).toEqual(["brightness(0.5)", "blur(8px)"]);
  });
});

describe("colour stage", () => {
  const graded = (color: unknown) => build(mediaClip({ color }));
  it("pushes nothing for a neutral grade and one pixel effect for a real one", async () => {
    const neutral = build(mediaClip());
    await colorStage.run(neutral.input);
    expect(neutral.input.state.effects).toEqual([]);
    const real = graded({
      temperature: 0.4,
      tint: 0,
      exposure: 0,
      highlights: 0,
      shadows: 0,
      lift: { r: 0, g: 0, b: 0 },
      gamma: { r: 1, g: 1, b: 1 },
      gain: { r: 1, g: 1, b: 1 },
    });
    await colorStage.run(real.input);
    expect(real.input.state.effects.map((effect) => effect.id)).toEqual(["grade"]);
    const data = new Uint8ClampedArray([100, 100, 100, 255]);
    real.input.state.effects[0]!.pixels!(data, 1, 1);
    expect(data[0]).toBeGreaterThan(100);
    expect(data[2]).toBeLessThan(100);
    expect(data[3]).toBe(255);
  });

  it("follows a keyframed exposure", async () => {
    const { input } = graded({
      temperature: 0,
      tint: 0,
      exposure: 0,
      highlights: 0,
      shadows: 0,
      lift: { r: 0, g: 0, b: 0 },
      gamma: { r: 1, g: 1, b: 1 },
      gain: { r: 1, g: 1, b: 1 },
    });
    input.state.animated["color.exposure"] = 1;
    await colorStage.run(input);
    const data = new Uint8ClampedArray([50, 50, 50, 255]);
    input.state.effects[0]!.pixels!(data, 1, 1);
    expect(data[0]).toBe(100);
  });
});

describe("composite stage", () => {
  it("lists every blend mode with a canvas operation", () => {
    expect(BLEND_MODES).toHaveLength(17);
    expect(blendToComposite("normal")).toBe("source-over");
    expect(blendToComposite("add")).toBe("lighter");
    for (const mode of BLEND_MODES.filter((name) => name !== "normal" && name !== "add")) {
      expect(blendToComposite(mode)).toBe(mode);
    }
  });

  it("sets the compositing operation, and falls back per pixel when the canvas ignores it", async () => {
    const supported = build(mediaClip({ blendMode: "multiply" }));
    await compositeStage.run(supported.input);
    expect(supported.input.state.composite).toBe("multiply");
    expect(supported.input.state.blendFallback).toBeUndefined();
    const rejected = build(mediaClip({ blendMode: "color-dodge" }), { composite: "none" });
    await compositeStage.run(rejected.input);
    expect(rejected.input.state.composite).toBe("source-over");
    expect(rejected.input.state.blendFallback).toBe("color-dodge");
    expect(supportsComposite(rejected.ctx, "color-dodge")).toBe(false);
    expect(supportsComposite(rejected.ctx, "screen")).toBe(true);
  });

  it("queues chroma key first and the mask last", async () => {
    const clip = mediaClip({
      chromaKey: { enabled: true, color: "#00ff00", similarity: 0.4, smoothness: 0.1, spill: 0 },
      mask: DEFAULT_MASK,
    });
    const { input } = build(clip);
    input.state.effects.push({ id: "grade", apply: () => undefined });
    await compositeStage.run(input);
    expect(input.state.effects.map((effect) => effect.id)).toEqual(["chroma-key", "grade", "mask"]);
    const disabled = build(
      mediaClip({
        chromaKey: { enabled: false, color: "#00ff00", similarity: 0.4, smoothness: 0.1, spill: 0 },
      }),
    );
    await compositeStage.run(disabled.input);
    expect(disabled.input.state.effects).toEqual([]);
    // Chroma key applies to media clips only.
    const title = build(titleClip({ chromaKey: { enabled: true } }));
    await compositeStage.run(title.input);
    expect(title.input.state.effects).toEqual([]);
  });
});

describe("blend maths", () => {
  const half: [number, number, number] = [0.5, 0.5, 0.5];
  it("known values for the separable modes", () => {
    const backdrop: [number, number, number] = [0.8, 0.4, 0.2];
    const source: [number, number, number] = [0.5, 0.5, 0.5];
    expect(blendColors("normal", backdrop, source)).toEqual(source);
    expect(blendColors("multiply", backdrop, source)).toEqual([0.4, 0.2, 0.1]);
    expect(blendColors("screen", backdrop, source)[0]).toBeCloseTo(0.9, 6);
    expect(blendColors("darken", backdrop, source)).toEqual([0.5, 0.4, 0.2]);
    expect(blendColors("lighten", backdrop, source)).toEqual([0.8, 0.5, 0.5]);
    expect(blendColors("difference", backdrop, source)[0]).toBeCloseTo(0.3, 6);
    expect(blendColors("exclusion", backdrop, source)[0]).toBeCloseTo(0.5, 6);
    expect(blendColors("add", [0.7, 0.2, 0], [0.5, 0.5, 0.5])).toEqual([1, 0.7, 0.5]);
    expect(blendColors("overlay", [0.25, 0.5, 0.75], [0.5, 0.5, 0.5])[0]).toBeCloseTo(0.25, 6);
    expect(blendColors("hard-light", [0.4, 0.4, 0.4], [1, 0, 0.5])).toEqual([
      0.4 + 1 - 0.4,
      0,
      0.4,
    ]);
    expect(blendColors("color-dodge", [0.25, 0, 1], [0.5, 0.5, 0.5])[0]).toBeCloseTo(0.5, 6);
    expect(blendColors("color-dodge", [0, 0.5, 0.5], [1, 1, 1])).toEqual([0, 1, 1]);
    expect(blendColors("color-burn", [0.75, 1, 0.5], [0.5, 0.5, 0])[0]).toBeCloseTo(0.5, 6);
    expect(blendColors("color-burn", [0.75, 1, 0.5], [0.5, 0.5, 0])[2]).toBe(0);
    expect(blendColors("soft-light", half, half)[0]).toBeCloseTo(0.5, 6);
    expect(blendColors("soft-light", [0.5, 0.5, 0.5], [1, 1, 1])[0]).toBeGreaterThan(0.5);
  });

  it("non-separable modes keep the right component", () => {
    const backdrop: [number, number, number] = [0.9, 0.2, 0.2];
    const source: [number, number, number] = [0.1, 0.8, 0.1];
    const lum = (c: number[]) => 0.3 * c[0]! + 0.59 * c[1]! + 0.11 * c[2]!;
    const luminosity = blendColors("luminosity", backdrop, source);
    expect(lum(luminosity)).toBeCloseTo(lum(source), 5);
    const color = blendColors("color", backdrop, source);
    expect(lum(color)).toBeCloseTo(lum(backdrop), 5);
    const hue = blendColors("hue", backdrop, source);
    expect(lum(hue)).toBeCloseTo(lum(backdrop), 5);
    const saturation = blendColors("saturation", backdrop, [0.5, 0.5, 0.5]);
    expect(Math.max(...saturation) - Math.min(...saturation)).toBeCloseTo(0, 5);
    // A grey source in colour mode produces a grey of the backdrop's luminance.
    const grey = blendColors("color", backdrop, [0.5, 0.5, 0.5]);
    expect(grey[0]).toBeCloseTo(grey[1]!, 5);
  });

  it("every mode returns finite, clamped channels", () => {
    for (const mode of BLEND_MODES as readonly BlendMode[]) {
      for (const backdrop of [
        [0, 0, 0],
        [1, 1, 1],
        [0.3, 0.6, 0.9],
      ] as const) {
        for (const source of [
          [0, 0, 0],
          [1, 1, 1],
          [0.9, 0.1, 0.5],
        ] as const) {
          const out = blendColors(mode, [...backdrop], [...source]);
          for (const channel of out) {
            expect(Number.isFinite(channel)).toBe(true);
            expect(channel).toBeGreaterThanOrEqual(-1e-9);
            expect(channel).toBeLessThanOrEqual(1 + 1e-9);
          }
        }
      }
    }
  });

  it("blendOnto mixes by alpha over an opaque backdrop and skips transparent pixels", () => {
    const backdrop = new Uint8ClampedArray([200, 100, 50, 255, 10, 20, 30, 255]);
    const layer = new Uint8ClampedArray([100, 100, 100, 255, 255, 255, 255, 0]);
    blendOnto(backdrop, layer, "multiply", 1);
    expect(Array.from(backdrop)).toEqual([78, 39, 20, 255, 10, 20, 30, 255]);
    const faded = new Uint8ClampedArray([200, 0, 0, 255]);
    blendOnto(faded, new Uint8ClampedArray([0, 0, 0, 255]), "normal", 0.5);
    expect(faded[0]).toBe(100);
  });
});

describe("chroma key maths", () => {
  const key = { enabled: true, color: "#00ff00", similarity: 0.4, smoothness: 0.1, spill: 0 };
  it("removes the key colour, keeps unrelated colours and softens the edge", () => {
    const plan = planChromaKey(key);
    expect(chromaKeyAlpha(plan, 0, 1, 0)).toBe(0);
    expect(chromaKeyAlpha(plan, 1, 0, 0)).toBe(1);
    expect(chromaKeyAlpha(plan, 0.8, 0.2, 0.6)).toBe(1);
    const edge = chromaKeyAlpha(plan, 0.1, 0.9, 0.1);
    expect(edge).toBeGreaterThanOrEqual(0);
    expect(edge).toBeLessThan(1);
  });

  it("similarity widens the keyed range and smoothness widens the ramp", () => {
    const tight = planChromaKey({ ...key, similarity: 0.1 });
    const wide = planChromaKey({ ...key, similarity: 0.8 });
    expect(chromaKeyAlpha(tight, 0.3, 0.8, 0.3)).toBeGreaterThan(
      chromaKeyAlpha(wide, 0.3, 0.8, 0.3),
    );
    const soft = planChromaKey({ ...key, smoothness: 1 });
    const hard = planChromaKey({ ...key, smoothness: 0 });
    const sample: [number, number, number] = [0.35, 0.65, 0.35];
    const hardAlpha = chromaKeyAlpha(hard, ...sample);
    const softAlpha = chromaKeyAlpha(soft, ...sample);
    expect(softAlpha).toBeLessThan(1);
    expect(hardAlpha).toBeGreaterThanOrEqual(softAlpha);
  });

  it("keys a pixel buffer and suppresses green spill on kept pixels", () => {
    const data = new Uint8ClampedArray([0, 255, 0, 255, 255, 0, 0, 255, 120, 200, 120, 255]);
    chromaKeyPixels(data, key);
    expect(data[3]).toBe(0);
    expect(data[7]).toBe(255);
    const spilled = new Uint8ClampedArray([90, 160, 90, 255]);
    chromaKeyPixels(spilled, { ...key, similarity: 0, smoothness: 0, spill: 1 });
    expect(spilled[1]).toBeLessThan(160);
    expect(spilled[3]).toBe(255);
  });
});

describe("mask maths", () => {
  const frame = 100;
  it("a centred ellipse covers its middle and not the corners; invert flips it", () => {
    const mask = { ...DEFAULT_MASK, shape: "ellipse" as const };
    expect(maskCoverage(mask, frame, frame, 50, 50)).toBe(1);
    expect(maskCoverage(mask, frame, frame, 2, 2)).toBe(0);
    expect(maskCoverage({ ...mask, invert: true }, frame, frame, 50, 50)).toBe(0);
    expect(maskCoverage({ ...mask, invert: true }, frame, frame, 2, 2)).toBe(1);
  });

  it("rectangle size and position, rounded corners and rotation", () => {
    const rect = { ...DEFAULT_MASK, width: 0.5, height: 0.5, x: 0.25, y: 0.25 };
    expect(maskCoverage(rect, frame, frame, 25, 25)).toBe(1);
    expect(maskCoverage(rect, frame, frame, 75, 75)).toBe(0);
    const rounded = { ...DEFAULT_MASK, shape: "rounded" as const, cornerRadius: 1 };
    expect(maskCoverage(rounded, frame, frame, 1, 1)).toBe(0);
    expect(maskCoverage(rounded, frame, frame, 50, 50)).toBe(1);
    const tall = { ...DEFAULT_MASK, width: 0.2, height: 1 };
    expect(maskCoverage(tall, frame, frame, 50, 5)).toBe(1);
    expect(maskCoverage({ ...tall, rotation: 90 }, frame, frame, 50, 5)).toBe(0);
    expect(maskCoverage({ ...tall, rotation: 90 }, frame, frame, 5, 50)).toBe(1);
  });

  it("feather gives partial coverage across the edge and is monotone", () => {
    const mask = { ...DEFAULT_MASK, width: 0.5, height: 0.5, feather: 0.5 };
    const values = [20, 30, 40, 50].map((x) => maskCoverage(mask, frame, frame, x, 50));
    for (let index = 1; index < values.length; index += 1)
      expect(values[index]!).toBeGreaterThanOrEqual(values[index - 1]!);
    expect(values[0]!).toBeGreaterThan(0);
    expect(values[0]!).toBeLessThan(1);
    expect(maskCoverage(mask, frame, frame, 25, 50)).toBeCloseTo(0.5, 1);
  });

  it("maskPixels scales alpha and leaves transparent pixels transparent", () => {
    const data = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    data[3] = 0;
    maskPixels(data, 4, 4, { ...DEFAULT_MASK, width: 0.5, height: 0.5 });
    expect(data[3]).toBe(0);
    expect(data[(1 * 4 + 1) * 4 + 3]).toBe(255);
    expect(data[(0 * 4 + 3) * 4 + 3]).toBe(0);
  });
});

describe("grain, sharpen and vignette", () => {
  it("noise is deterministic per pixel and frame, bounded, and differs between frames", () => {
    expect(noiseAt(3, 4, 7)).toBe(noiseAt(3, 4, 7));
    expect(noiseAt(3, 4, 7)).not.toBe(noiseAt(3, 4, 8));
    for (let index = 0; index < 200; index += 1) {
      const value = noiseAt(index, index * 3, 1);
      expect(value).toBeGreaterThanOrEqual(-0.5);
      expect(value).toBeLessThanOrEqual(0.5);
    }
  });

  it("grain moves the mean little but spreads the values, and zero amount is a no-op", () => {
    const flat = () =>
      new Uint8ClampedArray(32 * 32 * 4)
        .fill(128)
        .map((value, index) => (index % 4 === 3 ? 255 : value));
    const none = flat();
    grainPixels(none, 32, 32, 0, 1);
    expect(Array.from(none)).toEqual(Array.from(flat()));
    const grainy = flat();
    grainPixels(grainy, 32, 32, 0.5, 1);
    const reds = Array.from({ length: 32 * 32 }, (_, index) => grainy[index * 4]!);
    const mean = reds.reduce((sum, value) => sum + value, 0) / reds.length;
    expect(Math.abs(mean - 128)).toBeLessThan(6);
    expect(Math.max(...reds) - Math.min(...reds)).toBeGreaterThan(20);
    expect(grainy[3]).toBe(255);
  });

  it("sharpen leaves flat areas and boosts an edge", () => {
    const width = 8;
    const data = new Uint8ClampedArray(width * width * 4);
    for (let y = 0; y < width; y += 1)
      for (let x = 0; x < width; x += 1) {
        const index = (y * width + x) * 4;
        const value = x < 4 ? 100 : 160;
        data.set([value, value, value, 255], index);
      }
    sharpenPixels(data, width, width, 1);
    expect(data[(3 * width + 1) * 4]).toBe(100);
    expect(data[(3 * width + 3) * 4]).toBeLessThan(100);
    expect(data[(3 * width + 4) * 4]).toBeGreaterThan(160);
  });

  it("vignette draws a source-atop radial gradient", () => {
    const { ctx, calls, props } = fakeContext();
    vignetteEffect(0.6).apply(ctx, 200, 100);
    expect(calls.find((call) => call.name === "createRadialGradient")).toBeDefined();
    const stops = calls.filter((call) => call.name === "stop").map((call) => call.args[0]);
    expect(stops).toEqual([0, 0.55, 1]);
    expect(
      calls.some(
        (call) => call.name === "set globalCompositeOperation" && call.args[0] === "source-atop",
      ),
    ).toBe(true);
    expect(calls.map((call) => call.name)).toContain("fillRect");
  });
});

describe("drawing", () => {
  function scratchWith() {
    const scratch = fakeContext();
    const canvas = { width: 0, height: 0, getContext: () => scratch.ctx } as unknown as DomCanvas;
    return { canvas, ...scratch };
  }

  it("runs consecutive byte effects with one read and one write", () => {
    const { ctx, calls } = fakeContext();
    const seen: string[] = [];
    runEffects(
      ctx,
      [
        { id: "a", apply: () => seen.push("apply-a"), pixels: () => void seen.push("a") },
        { id: "b", apply: () => seen.push("apply-b"), pixels: () => void seen.push("b") },
        { id: "gradient", apply: () => void seen.push("gradient") },
        { id: "c", apply: () => seen.push("apply-c"), pixels: () => void seen.push("c") },
      ],
      4,
      4,
    );
    expect(seen).toEqual(["a", "b", "gradient", "c"]);
    expect(calls.filter((call) => call.name === "getImageData")).toHaveLength(2);
    expect(calls.filter((call) => call.name === "putImageData")).toHaveLength(2);
  });

  it("draws a transformed media clip with orientation about its anchor", async () => {
    const clip = mediaClip({ transform: { ...DEFAULT_TRANSFORM, rotation: 90, scale: 0.5 } });
    const { input, calls } = build(clip);
    await runClipStages(CLIP_STAGES, input);
    const names = calls.map((call) => call.name);
    expect(names).toEqual(["save", "translate", "rotate", "translate", "drawImage", "restore"]);
    expect(calls[1]!.args).toEqual([640, 360]);
    expect(calls[2]!.args[0]).toBeCloseTo(Math.PI / 2, 6);
    expect(calls[4]!.args.slice(5)).toEqual([640 - 240, 360 - 180, 480, 360]);
  });

  it("applies CSS filters and blend on the final blit and effects on the scratch canvas", async () => {
    const scratch = scratchWith();
    const clip = mediaClip({
      filters: {
        brightness: 0.1,
        contrast: 0,
        saturation: 0,
        hue: 0,
        blur: 0,
        grayscale: 0,
        sepia: 0,
        invert: 0,
        vignette: 0.3,
        grain: 0,
        sharpen: 0,
        preset: null,
      },
      blendMode: "screen",
    });
    const { input, calls, props } = build(clip, { scratchCanvas: scratch.canvas });
    await runClipStages(CLIP_STAGES, input);
    expect(props.filter).toBe("brightness(1.1)");
    expect(
      calls.some(
        (call) => call.name === "set globalCompositeOperation" && call.args[0] === "screen",
      ),
    ).toBe(true);
    expect(scratch.calls.some((call) => call.name === "createRadialGradient")).toBe(true);
    const blit = calls.filter((call) => call.name === "drawImage").at(-1)!;
    expect(blit.args[0]).toBe(scratch.canvas);
  });

  it("keeps the scratch bitmap bounded when a clip is scaled up far", async () => {
    const scratch = scratchWith();
    const clip = mediaClip({
      transform: { ...DEFAULT_TRANSFORM, scale: 10 },
      filters: {
        brightness: 0,
        contrast: 0,
        saturation: 0,
        hue: 0,
        blur: 0,
        grayscale: 0,
        sepia: 0,
        invert: 0,
        vignette: 0.3,
        grain: 0,
        sharpen: 0,
        preset: null,
      },
    });
    let requested: [number, number] = [0, 0];
    const { input } = build(clip, { scratchCanvas: scratch.canvas });
    input.scratch = (w, h) => {
      requested = [w, h];
      return scratch.canvas;
    };
    await runClipStages(CLIP_STAGES, input);
    expect(requested[0]).toBeLessThanOrEqual(2560);
    expect(requested[1]).toBeLessThanOrEqual(1440);
  });

  it("blends per pixel when the canvas lacks the operation", async () => {
    const clip = mediaClip({ blendMode: "color-dodge" });
    const { input, calls } = build(clip, { composite: "none" });
    await runClipStages(CLIP_STAGES, input);
    const names = calls.map((call) => call.name);
    expect(names.filter((name) => name === "getImageData")).toHaveLength(2);
    expect(names).toContain("putImageData");
    expect(names).toContain("clearRect");
    expect(
      calls.some(
        (call) => call.name === "set globalCompositeOperation" && call.args[0] === "color-dodge",
      ),
    ).toBe(false);
  });

  it("title layers: untouched titles draw straight to the canvas", async () => {
    const { input, calls } = build(titleClip());
    await runClipStages(CLIP_STAGES, input);
    expect(calls.some((call) => call.name === "fillText")).toBe(true);
    expect(calls.some((call) => call.name === "drawImage")).toBe(false);
  });

  it("title layers: a transformed title is drawn to a layer and blitted with its transform", async () => {
    const scratch = scratchWith();
    const clip = titleClip({ transform: { ...DEFAULT_TRANSFORM, scale: 0.5, rotation: 10 } });
    const { input, calls } = build(clip, { scratchCanvas: scratch.canvas });
    const original = input.ctx;
    await runClipStages(CLIP_STAGES, input);
    // The text went to the layer, not the canvas.
    expect(scratch.calls.some((call) => call.name === "fillText")).toBe(true);
    expect(calls.some((call) => call.name === "fillText")).toBe(false);
    expect(input.ctx).toBe(original);
    const names = calls.map((call) => call.name);
    expect(names).toEqual(["save", "translate", "rotate", "translate", "drawImage", "restore"]);
    const draw = calls.find((call) => call.name === "drawImage")!;
    expect(draw.args).toEqual([scratch.canvas, 0, 0, 1280, 720, 320, 180, 640, 360]);
  });

  it("title layers: effects and blend apply to the whole layer; finish does nothing without a layer", async () => {
    const scratch = scratchWith();
    const clip = titleClip({ blendMode: "multiply", mask: { ...DEFAULT_MASK, shape: "ellipse" } });
    const { input, calls } = build(clip, { scratchCanvas: scratch.canvas });
    await runClipStages(CLIP_STAGES, input);
    expect(scratch.calls.some((call) => call.name === "getImageData")).toBe(true);
    expect(
      calls.some(
        (call) => call.name === "set globalCompositeOperation" && call.args[0] === "multiply",
      ),
    ).toBe(true);
    const idle = build(titleClip());
    await overlayFinishStage.run(idle.input);
    expect(idle.calls).toEqual([]);
  });

  it("adjustment layers filter what is already on the canvas and write it back", async () => {
    const scratch = scratchWith();
    const mainCanvas = { width: 1280, height: 720 } as unknown as DomCanvas;
    const clip = {
      ...titleClip(),
      kind: "adjustment",
      filters: {
        brightness: 0,
        contrast: 0.5,
        saturation: 0,
        hue: 0,
        blur: 0,
        grayscale: 0,
        sepia: 0,
        invert: 0,
        vignette: 0,
        grain: 0,
        sharpen: 0,
        preset: null,
      },
      opacity: 0.6,
    } as unknown as VideoClip;
    const { input, calls } = build(clip, { scratchCanvas: scratch.canvas, mainCanvas });
    await runClipStages(CLIP_STAGES, input);
    const snapshot = scratch.calls.find((call) => call.name === "drawImage")!;
    expect(snapshot.args[0]).toBe(mainCanvas);
    expect(scratch.props.filter).toBe("contrast(1.5)");
    const write = calls.find((call) => call.name === "drawImage")!;
    expect(write.args[0]).toBe(scratch.canvas);
    expect(write.args.slice(5)).toEqual([0, 0, 1280, 720]);
    expect(calls.some((call) => call.name === "save")).toBe(true);
  });

  it("an adjustment layer with nothing to apply draws nothing", async () => {
    const clip = { ...titleClip(), kind: "adjustment" } as unknown as VideoClip;
    const { input, calls } = build(clip);
    await runClipStages(CLIP_STAGES, input);
    expect(calls).toEqual([]);
  });
});
