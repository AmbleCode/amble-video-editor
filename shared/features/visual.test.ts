import { describe, expect, test } from "vitest";
import { buildVideoCapabilities } from "../capabilities";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
  type EditorOperation,
  type VideoClip,
} from "../editor";
import { importCube } from "../color-math";
import { LOOKS } from "../looks";
import { BLEND_MODES } from "./composite";
import { resolveColor } from "./color";
import { resolveFilters } from "./filters";
import {
  PIP_POSITIONS,
  pipTransform,
  resolveCrop,
  resolveFit,
  resolveTransform,
} from "./transform";

const NOW = "2026-11-02T00:00:00.000Z";
const context = (ids: string[] = []) => {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => ids[index++] ?? `id${index}` };
};

function documentWithClips(): EditorDocument {
  let document: EditorDocument = {
    ...defaultEditorDocument(NOW),
    assets: [
      {
        id: "a",
        kind: "video",
        name: "a.mp4",
        mime: "video/mp4",
        bytes: 1,
        duration: 20,
        width: 1920,
        height: 1080,
        missing: false,
        source: { kind: "store", key: "k" },
      },
    ],
  };
  document = applyEditorOperation(
    document,
    { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 10 },
    context(["c1"]),
  ).document;
  document = applyEditorOperation(
    document,
    { type: "add_title", text: "Hello", start: 0, duration: 3 },
    context(["t1"]),
  ).document;
  const adjustment: VideoClip = {
    id: "adj",
    kind: "adjustment",
    trackId: "V1",
    start: 12,
    duration: 3,
    inPoint: 0,
    opacity: 1,
    volume: 0,
    muted: true,
  };
  return { ...document, clips: [...document.clips, adjustment] };
}

function run(document: EditorDocument, operation: unknown): EditorDocument {
  const parsed = editorOperationSchema.parse(operation) as EditorOperation;
  return applyEditorOperation(document, parsed, context()).document;
}
function attempt(document: EditorDocument, operation: unknown): string {
  try {
    run(document, operation);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}
const clipOf = (document: EditorDocument, id: string) =>
  document.clips.find((clip) => clip.id === id)!;

describe("transform operations", () => {
  test("a partial patch changes only the named fields and stores only non-defaults", () => {
    const base = documentWithClips();
    const moved = run(base, {
      type: "set_clip_transform",
      clipId: "c1",
      transform: { x: 0.25, scale: 2 },
    });
    expect(clipOf(moved, "c1").transform).toEqual({
      x: 0.25,
      y: 0,
      scale: 2,
      rotation: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      flipH: false,
      flipV: false,
    });
    expect(moved.revision).toBe(base.revision + 1);
    const rotated = run(moved, {
      type: "set_clip_transform",
      clipId: "c1",
      transform: { rotation: 90 },
    });
    expect(resolveTransform(clipOf(rotated, "c1"))).toMatchObject({
      x: 0.25,
      scale: 2,
      rotation: 90,
    });
    const back = run(rotated, {
      type: "set_clip_transform",
      clipId: "c1",
      transform: { x: 0, scale: 1, rotation: 0 },
    });
    expect(clipOf(back, "c1").transform).toBeUndefined();
  });

  test("a no-op patch keeps the revision and an empty patch is rejected", () => {
    const base = documentWithClips();
    const same = applyEditorOperation(
      base,
      { type: "set_clip_transform", clipId: "c1", transform: { x: 0 } },
      context(),
    );
    expect(same.changed).toBe(false);
    expect(attempt(base, { type: "set_clip_transform", clipId: "c1", transform: {} })).toBe(
      "VIDEO_EDITOR_VISUAL_EMPTY",
    );
  });

  test("out of range values are refused by the schema", () => {
    const parsed = editorOperationSchema.safeParse({
      type: "set_clip_transform",
      clipId: "c1",
      transform: { scale: 99 },
    });
    expect(parsed.success).toBe(false);
  });

  test("titles take a transform, adjustment layers do not, unknown clips are reported", () => {
    const base = documentWithClips();
    const title = run(base, { type: "set_clip_transform", clipId: "t1", transform: { y: -0.2 } });
    expect(resolveTransform(clipOf(title, "t1")).y).toBe(-0.2);
    expect(
      attempt(base, { type: "set_clip_transform", clipId: "adj", transform: { x: 0.1 } }),
    ).toBe("VIDEO_EDITOR_CLIP_KIND");
    expect(
      attempt(base, { type: "set_clip_transform", clipId: "nope", transform: { x: 0.1 } }),
    ).toBe("VIDEO_EDITOR_CLIP_NOT_FOUND");
  });

  test("crop and fit are media only and crop pairs are bounded", () => {
    const base = documentWithClips();
    const cropped = run(base, { type: "set_clip_crop", clipId: "c1", crop: { l: 0.1, b: 0.2 } });
    expect(resolveCrop(clipOf(cropped, "c1") as never)).toEqual({ l: 0.1, t: 0, r: 0, b: 0.2 });
    expect(attempt(base, { type: "set_clip_crop", clipId: "t1", crop: { l: 0.1 } })).toBe(
      "VIDEO_EDITOR_CLIP_KIND",
    );
    expect(
      attempt(cropped, { type: "set_clip_crop", clipId: "c1", crop: { l: 0.5, r: 0.5 } }),
    ).toBe("VIDEO_EDITOR_CROP_RANGE");
    const cover = run(base, { type: "set_clip_fit", clipId: "c1", fit: "cover" });
    expect(resolveFit(clipOf(cover, "c1") as never)).toBe("cover");
    const contain = run(cover, { type: "set_clip_fit", clipId: "c1", fit: "contain" });
    expect(clipOf(contain, "c1")).not.toHaveProperty("fit");
    expect(attempt(base, { type: "set_clip_fit", clipId: "t1", fit: "cover" })).toBe(
      "VIDEO_EDITOR_CLIP_KIND",
    );
  });

  test("flip toggles and a second flip returns to the default", () => {
    const base = documentWithClips();
    const once = run(base, { type: "flip_clip", clipId: "c1", axis: "horizontal" });
    expect(resolveTransform(clipOf(once, "c1")).flipH).toBe(true);
    const twice = run(once, { type: "flip_clip", clipId: "c1", axis: "horizontal" });
    expect(clipOf(twice, "c1").transform).toBeUndefined();
    const vertical = run(once, { type: "flip_clip", clipId: "c1", axis: "vertical" });
    expect(resolveTransform(clipOf(vertical, "c1"))).toMatchObject({ flipH: true, flipV: true });
  });

  test("picture-in-picture presets land in the named corner and reset clears them", () => {
    const base = documentWithClips();
    const pip = run(base, {
      type: "apply_pip_preset",
      clipId: "c1",
      position: "bottom-right",
      scale: 0.25,
    });
    const transform = resolveTransform(clipOf(pip, "c1"));
    expect(transform.scale).toBe(0.25);
    expect(transform.x).toBeCloseTo(0.5 - 0.125 - 0.03, 4);
    expect(transform.y).toBeCloseTo(0.5 - 0.125 - 0.03, 4);
    expect(pipTransform("top-left", 0.25).x).toBeLessThan(0);
    expect(pipTransform("center").x).toBe(0);
    for (const position of PIP_POSITIONS) {
      const placed = pipTransform(position);
      expect(Math.abs(placed.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(placed.y)).toBeLessThanOrEqual(0.5);
    }
    const withCrop = run(pip, { type: "set_clip_crop", clipId: "c1", crop: { l: 0.1 } });
    const reset = run(withCrop, { type: "reset_clip_transform", clipId: "c1" });
    expect(clipOf(reset, "c1")).not.toHaveProperty("transform");
    expect(clipOf(reset, "c1")).not.toHaveProperty("crop");
  });
});

describe("filter and look operations", () => {
  test("set_clip_filters merges, clears a look label and prunes neutral values", () => {
    const base = documentWithClips();
    const filtered = run(base, {
      type: "set_clip_filters",
      clipId: "c1",
      filters: { blur: 4, contrast: 0.2 },
    });
    expect(resolveFilters(clipOf(filtered, "c1"))).toMatchObject({
      blur: 4,
      contrast: 0.2,
      preset: null,
    });
    const neutral = run(filtered, {
      type: "set_clip_filters",
      clipId: "c1",
      filters: { blur: 0, contrast: 0 },
    });
    expect(clipOf(neutral, "c1").filters).toBeUndefined();
    const adjustment = run(base, {
      type: "set_clip_filters",
      clipId: "adj",
      filters: { sepia: 0.5 },
    });
    expect(resolveFilters(clipOf(adjustment, "adj")).sepia).toBe(0.5);
    expect(attempt(base, { type: "set_clip_filters", clipId: "c1", filters: {} })).toBe(
      "VIDEO_EDITOR_VISUAL_EMPTY",
    );
  });

  test("there are about thirty looks, each of which applies and stays inside the ranges", () => {
    expect(LOOKS.length).toBeGreaterThanOrEqual(30);
    expect(new Set(LOOKS.map((look) => look.id)).size).toBe(LOOKS.length);
    let document = documentWithClips();
    for (const look of LOOKS) {
      document = run(document, { type: "apply_clip_look", clipId: "c1", look: look.id });
      expect(resolveFilters(clipOf(document, "c1")).preset).toBe(look.id);
      validateEditorDocument(document);
    }
  });

  test("a look at half intensity sits halfway to neutral and an unknown look is refused", () => {
    const base = documentWithClips();
    const full = resolveFilters(
      clipOf(run(base, { type: "apply_clip_look", clipId: "c1", look: "vivid-pop" }), "c1"),
    );
    const half = resolveFilters(
      clipOf(
        run(base, { type: "apply_clip_look", clipId: "c1", look: "vivid-pop", intensity: 0.5 }),
        "c1",
      ),
    );
    expect(half.saturation).toBeCloseTo(full.saturation / 2, 3);
    expect(attempt(base, { type: "apply_clip_look", clipId: "c1", look: "nope" })).toBe(
      "VIDEO_EDITOR_LOOK_UNKNOWN",
    );
    const withLut = run(base, { type: "apply_clip_look", clipId: "c1", look: "noir" });
    expect(resolveColor(clipOf(withLut, "c1")).lut?.id).toBe("noir");
    const reset = run(withLut, { type: "reset_clip_filters", clipId: "c1" });
    expect(clipOf(reset, "c1")).not.toHaveProperty("filters");
    expect(clipOf(reset, "c1")).toHaveProperty("color");
  });
});

describe("colour operations", () => {
  test("scalar, wheel, curve and hsl patches merge into the stored grade", () => {
    const base = documentWithClips();
    const graded = run(base, {
      type: "set_clip_color",
      clipId: "c1",
      color: {
        temperature: 0.3,
        lift: { r: 0.1 },
        curves: {
          master: [
            { x: 0, y: 0.1 },
            { x: 1, y: 1 },
          ],
        },
        hsl: [
          { band: "red", hue: 0.2 },
          { band: "blue", hue: 0 },
        ],
      },
    });
    const color = resolveColor(clipOf(graded, "c1"));
    expect(color.temperature).toBe(0.3);
    expect(color.lift).toEqual({ r: 0.1, g: 0, b: 0 });
    expect(color.curves?.master).toHaveLength(2);
    expect(color.hsl).toEqual([{ band: "red", hue: 0.2, saturation: 0, luminance: 0 }]);
    const more = run(graded, { type: "set_clip_color", clipId: "c1", color: { lift: { g: 0.2 } } });
    expect(resolveColor(clipOf(more, "c1")).lift).toEqual({ r: 0.1, g: 0.2, b: 0 });
    expect(resolveColor(clipOf(more, "c1")).temperature).toBe(0.3);
  });

  test("clearing everything stores nothing; an identity curve is dropped", () => {
    const base = documentWithClips();
    const graded = run(base, { type: "set_clip_color", clipId: "c1", color: { exposure: 1 } });
    const ident = run(graded, {
      type: "set_clip_color",
      clipId: "c1",
      color: {
        exposure: 0,
        curves: {
          r: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
      },
    });
    expect(clipOf(ident, "c1").color).toBeUndefined();
    expect(attempt(base, { type: "set_clip_color", clipId: "c1", color: {} })).toBe(
      "VIDEO_EDITOR_VISUAL_EMPTY",
    );
    expect(
      clipOf(run(graded, { type: "reset_clip_color", clipId: "c1" }), "c1").color,
    ).toBeUndefined();
  });

  test("built-in and imported LUTs validate; a damaged table is rejected", () => {
    const base = documentWithClips();
    const builtin = run(base, {
      type: "set_clip_color",
      clipId: "c1",
      color: { lut: { id: "noir", intensity: 0.5 } },
    });
    expect(resolveColor(clipOf(builtin, "c1")).lut).toEqual({ id: "noir", intensity: 0.5 });
    expect(
      attempt(base, {
        type: "set_clip_color",
        clipId: "c1",
        color: { lut: { id: "unknown-lut" } },
      }),
    ).toBe("VIDEO_EDITOR_LUT_INVALID");
    const cube = [
      "LUT_3D_SIZE 2",
      "0 0 0",
      "1 0 0",
      "0 1 0",
      "1 1 0",
      "0 0 1",
      "1 0 1",
      "0 1 1",
      "1 1 1",
    ].join("\n");
    const imported = importCube(cube);
    const withData = run(base, {
      type: "set_clip_color",
      clipId: "c1",
      color: {
        lut: {
          id: "imported",
          intensity: 1,
          name: "Test",
          size: imported.size,
          data: imported.data,
        },
      },
    });
    expect(resolveColor(clipOf(withData, "c1")).lut?.size).toBe(2);
    expect(
      attempt(base, {
        type: "set_clip_color",
        clipId: "c1",
        color: { lut: { id: "imported", size: 2, data: "AAAA" } },
      }),
    ).toBe("VIDEO_EDITOR_LUT_INVALID");
    expect(
      attempt(base, {
        type: "set_clip_color",
        clipId: "c1",
        color: { lut: { id: "imported", size: 2 } },
      }),
    ).toBe("VIDEO_EDITOR_LUT_INVALID");
  });
});

describe("composite operations", () => {
  test("every blend mode is accepted and normal is stored as nothing", () => {
    let document = documentWithClips();
    for (const mode of BLEND_MODES) {
      document = run(document, { type: "set_clip_blend", clipId: "t1", blendMode: mode });
      expect(clipOf(document, "t1").blendMode).toBe(mode === "normal" ? undefined : mode);
    }
  });

  test("mask patches fill from the defaults, null removes, and a hard full frame is not stored", () => {
    const base = documentWithClips();
    const masked = run(base, {
      type: "set_clip_mask",
      clipId: "c1",
      mask: { shape: "ellipse", feather: 0.2 },
    });
    expect(clipOf(masked, "c1").mask).toEqual({
      shape: "ellipse",
      x: 0.5,
      y: 0.5,
      width: 1,
      height: 1,
      rotation: 0,
      feather: 0.2,
      cornerRadius: 0,
      invert: false,
    });
    const moved = run(masked, {
      type: "set_clip_mask",
      clipId: "c1",
      mask: { x: 0.3, invert: true },
    });
    expect(clipOf(moved, "c1").mask).toMatchObject({
      shape: "ellipse",
      x: 0.3,
      invert: true,
      feather: 0.2,
    });
    expect(
      clipOf(run(moved, { type: "set_clip_mask", clipId: "c1", mask: null }), "c1").mask,
    ).toBeUndefined();
    expect(attempt(base, { type: "set_clip_mask", clipId: "c1", mask: {} })).toBe(
      "VIDEO_EDITOR_VISUAL_EMPTY",
    );
  });

  test("chroma key is media only, defaults to green and can be removed", () => {
    const base = documentWithClips();
    const keyed = run(base, {
      type: "set_clip_chroma_key",
      clipId: "c1",
      chromaKey: { similarity: 0.5 },
    });
    expect(clipOf(keyed, "c1")).toMatchObject({
      chromaKey: { enabled: true, color: "#00ff00", similarity: 0.5, smoothness: 0.1, spill: 0 },
    });
    const off = run(keyed, {
      type: "set_clip_chroma_key",
      clipId: "c1",
      chromaKey: { enabled: false },
    });
    expect(clipOf(off, "c1")).toMatchObject({ chromaKey: { enabled: false, similarity: 0.5 } });
    expect(
      clipOf(run(off, { type: "set_clip_chroma_key", clipId: "c1", chromaKey: null }), "c1"),
    ).not.toHaveProperty("chromaKey");
    expect(attempt(base, { type: "set_clip_chroma_key", clipId: "t1", chromaKey: {} })).toBe(
      "VIDEO_EDITOR_CLIP_KIND",
    );
  });

  test("adjustment layers take filters, colour, blend and mask", () => {
    let document = documentWithClips();
    document = run(document, { type: "set_clip_blend", clipId: "adj", blendMode: "multiply" });
    document = run(document, {
      type: "set_clip_mask",
      clipId: "adj",
      mask: { shape: "rounded", width: 0.5 },
    });
    document = run(document, {
      type: "set_clip_color",
      clipId: "adj",
      color: { temperature: -0.2 },
    });
    expect(clipOf(document, "adj")).toMatchObject({ blendMode: "multiply" });
    validateEditorDocument(document);
  });
});

describe("capabilities and agent notes", () => {
  test("publish the operations, ranges and enums, with every status flag true", () => {
    const capabilities = buildVideoCapabilities();
    for (const type of [
      "set_clip_transform",
      "set_clip_crop",
      "set_clip_fit",
      "flip_clip",
      "apply_pip_preset",
      "reset_clip_transform",
      "set_clip_filters",
      "apply_clip_look",
      "reset_clip_filters",
      "set_clip_color",
      "reset_clip_color",
      "set_clip_blend",
      "set_clip_mask",
      "set_clip_chroma_key",
    ]) {
      expect(capabilities.operations).toContain(type);
    }
    expect(capabilities.enums.blendModes).toEqual([...BLEND_MODES]);
    expect(capabilities.enums.blendModesCanvas).toHaveLength(17);
    expect(capabilities.enums.pipPositions).toHaveLength(9);
    expect(capabilities.enums.lookIds).toHaveLength(LOOKS.length);
    expect(capabilities.ranges["filters.blur"]).toEqual([0, 200]);
    expect(capabilities.ranges["pip.scale"]).toEqual([0.05, 1]);
    for (const id of ["transform", "filters", "color", "composite"]) {
      expect(capabilities.features.find((feature) => feature.id === id)!.status).toEqual({
        schema: true,
        operations: true,
        render: true,
        ui: true,
      });
    }
  });
});
