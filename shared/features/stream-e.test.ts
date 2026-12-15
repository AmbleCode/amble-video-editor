import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
  type EditorOperation,
} from "../editor";
import { buildVideoCapabilities } from "../capabilities";
import { EDITOR_FEATURES } from "./index";
import { STICKERS, shapeStyleSchema } from "./shapes";
import {
  CAPTION_PRESETS,
  activeCues,
  exportSubtitles,
  resolveCaptionStyle,
  splitTextAt,
} from "./subtitles";
import {
  DEFAULT_TEXT_STYLE,
  TEXT_FONTS,
  TITLE_PRESETS,
  applyTitleStylePatch,
  resolveTextStyle,
} from "./text";

const NOW = "2026-11-02T00:00:00.000Z";
// One counter for the whole file so ids stay unique across separate operations, as in the service.
let nextId = 0;
function makeContext() {
  return { now: NOW, actor: "agent" as const, id: () => `id${++nextId}` };
}
function apply(document: EditorDocument, operation: unknown, context = makeContext()) {
  return applyEditorOperation(
    document,
    editorOperationSchema.parse(operation) as EditorOperation,
    context,
  );
}
/** `"invalid"` means the wire schema (zod) rejects it before any operation runs. */
function expectCode(run: () => unknown, code: string) {
  if (code === "invalid") expect(run).toThrow();
  else expect(run).toThrow(code);
}

const base = defaultEditorDocument(NOW);

function withoutShapeSvg(document: EditorDocument): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((clip) =>
      clip.kind === "shape"
        ? Object.assign({}, clip, {
            shape: Object.assign({}, clip.shape, { svg: undefined }),
          })
        : clip,
    ),
  } as EditorDocument;
}

describe("text: add_styled_title and set_title_style", () => {
  test("every preset creates a valid titled clip and the registry parses it", () => {
    for (const preset of TITLE_PRESETS) {
      const result = apply(base, {
        type: "add_styled_title",
        text: preset.sample,
        start: 0,
        duration: 3,
        preset: preset.id,
      });
      const clip = result.document.clips[0]!;
      expect(clip.kind).toBe("title");
      expect(() => validateEditorDocument(result.document)).not.toThrow();
      expect(result.label).toContain("Add title");
    }
  });

  test("applies the preset then the patch, and stores only non-default fields", () => {
    const result = apply(base, {
      type: "add_styled_title",
      text: "Hi",
      start: 1,
      duration: 2,
      preset: "lower-third",
      style: { font: "serif", weight: 600, color: "#ff00aa", animation: { preset: "fade" } },
    });
    const title = (result.document.clips[0] as { title: Record<string, unknown> }).title;
    expect(title.font).toBe("serif");
    expect(title.weight).toBeUndefined(); // equals the default, so not stored
    expect(title.color).toBe("#ff00aa");
    expect(title.align).toBe("left");
    expect(title.animation).toEqual({ preset: "fade", duration: 0.5 });
    expect(title.background).toBe("#1d4ed8");
  });

  test("rejects unknown presets and fonts and overlapping titles with stable codes", () => {
    expectCode(
      () =>
        apply(base, { type: "add_styled_title", text: "x", start: 0, duration: 1, preset: "nope" }),
      "VIDEO_EDITOR_PRESET_UNKNOWN",
    );
    expectCode(
      () =>
        apply(base, {
          type: "add_styled_title",
          text: "x",
          start: 0,
          duration: 1,
          style: { font: "Comic Sans" },
        }),
      "VIDEO_EDITOR_FONT_UNKNOWN",
    );
    const first = apply(base, { type: "add_styled_title", text: "a", start: 0, duration: 3 });
    expectCode(
      () => apply(first.document, { type: "add_styled_title", text: "b", start: 1, duration: 3 }),
      "VIDEO_EDITOR_OVERLAP",
    );
    expectCode(
      () =>
        apply(base, { type: "add_styled_title", text: "b", start: 0, duration: 3, trackId: "V1" }),
      "VIDEO_EDITOR_TRACK_KIND",
    );
    expectCode(
      () =>
        apply(base, { type: "add_styled_title", text: "b", start: 0, duration: 3, trackId: "zzz" }),
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
  });

  test("set_title_style restyles, resets with null, replaces with a preset and keeps the words", () => {
    let document = apply(base, {
      type: "add_title",
      text: "Words",
      start: 0,
      duration: 3,
    }).document;
    const id = document.clips[0]!.id;
    document = apply(document, {
      type: "set_title_style",
      clipId: id,
      style: { weight: 900, italic: true, outline: { color: "#000000", width: 4 }, shadow: {} },
    }).document;
    let title = (document.clips[0] as { title: Record<string, unknown> }).title;
    expect(title).toMatchObject({
      weight: 900,
      italic: true,
      outline: { color: "#000000", width: 4 },
      shadow: { blur: 4, y: 2, opacity: 0.6 },
    });
    document = apply(document, {
      type: "set_title_style",
      clipId: id,
      style: { italic: null, outline: null, shadow: null },
    }).document;
    title = (document.clips[0] as { title: Record<string, unknown> }).title;
    expect(title.italic).toBeUndefined();
    expect(title.outline).toBeUndefined();
    expect(title.weight).toBe(900);
    document = apply(document, { type: "set_title_style", clipId: id, preset: "hero" }).document;
    title = (document.clips[0] as { title: Record<string, unknown> }).title;
    expect(title.text).toBe("Words");
    expect(title.font).toBe("display");
    expect(title.uppercase).toBe(true);
  });

  test("a no-op restyle does not advance the revision, wrong clip kinds are rejected", () => {
    const document = apply(base, {
      type: "add_title",
      text: "Words",
      start: 0,
      duration: 3,
    }).document;
    const id = document.clips[0]!.id;
    const same = apply(document, {
      type: "set_title_style",
      clipId: id,
      style: { weight: 600, align: "center" },
    });
    expect(same.changed).toBe(false);
    expect(same.document).toBe(document);
    const withShape = apply(document, {
      type: "add_shape",
      start: 5,
      duration: 1,
      shape: { type: "rectangle" },
    }).document;
    const shapeId = withShape.clips.find((clip) => clip.kind === "shape")!.id;
    expectCode(
      () => apply(withShape, { type: "set_title_style", clipId: shapeId, style: { weight: 700 } }),
      "VIDEO_EDITOR_CLIP_KIND",
    );
    expectCode(
      () => apply(withShape, { type: "set_title_style", clipId: "nope", style: { weight: 700 } }),
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
  });

  test("core set_title keeps the style fields it does not own", () => {
    let document = apply(base, {
      type: "add_styled_title",
      text: "Words",
      start: 0,
      duration: 3,
      preset: "outline",
    }).document;
    const id = document.clips[0]!.id;
    const before = (document.clips[0] as { title: Record<string, unknown> }).title;
    document = apply(document, {
      type: "set_title",
      clipId: id,
      text: "New words",
      fontSize: 90,
    }).document;
    const after = (document.clips[0] as { title: Record<string, unknown> }).title;
    expect(after.text).toBe("New words");
    expect(after.fontSize).toBe(90);
    expect(after.outline).toEqual(before.outline);
    expect(after.animation).toEqual(before.animation);
  });

  test("resolveTextStyle returns the old look for an unstyled title and honours stored fields", () => {
    expect(resolveTextStyle(undefined)).toEqual({
      ...DEFAULT_TEXT_STYLE,
      animation: { preset: "none", duration: 0.5, out: undefined },
    });
    const resolved = resolveTextStyle({
      font: "mono",
      outline: { color: "#ffffff", width: 0 },
      shadow: { color: "#000000", blur: 1, x: 0, y: 0, opacity: 0 },
    });
    expect(resolved.font).toBe("mono");
    expect(resolved.outline).toBeNull();
    expect(resolved.shadow).toBeNull();
  });

  test("the font list has unique ids and every stack ends in a generic family", () => {
    expect(new Set(TEXT_FONTS.map((font) => font.id)).size).toBe(TEXT_FONTS.length);
    for (const font of TEXT_FONTS)
      expect(font.stack).toMatch(/(sans-serif|serif|monospace|cursive)$/);
  });

  test("patch helper rejects an unknown font directly", () => {
    const title = {
      text: "x",
      fontSize: 64,
      color: "#ffffff",
      background: "#000000",
      position: "bottom" as const,
    };
    expectCode(() => applyTitleStylePatch(title, { font: "Papyrus" }), "VIDEO_EDITOR_FONT_UNKNOWN");
  });
});

describe("shapes: add_shape, add_svg, update_shape", () => {
  test("creates each shape type with sensible defaults and valid documents", () => {
    for (const type of [
      "rectangle",
      "ellipse",
      "triangle",
      "line",
      "arrow",
      "star",
      "polygon",
      "speech-bubble",
    ] as const) {
      const result = apply(base, { type: "add_shape", start: 0, duration: 2, shape: { type } });
      const shape = (
        result.document.clips[0] as { shape: ReturnType<typeof shapeStyleSchema.parse> }
      ).shape;
      expect(shape.type).toBe(type);
      expect(shape.width).toBeGreaterThan(0);
      expect(() => validateEditorDocument(result.document)).not.toThrow();
    }
    const arrow = (
      apply(base, { type: "add_shape", start: 0, duration: 2, shape: { type: "arrow" } }).document
        .clips[0] as { shape: { strokeWidth: number } }
    ).shape;
    expect(arrow.strokeWidth).toBeGreaterThan(0);
  });

  test("a default ellipse is square in pixels on a 16:9 canvas", () => {
    const shape = (
      apply(base, { type: "add_shape", start: 0, duration: 2, shape: { type: "ellipse" } }).document
        .clips[0] as { shape: { width: number; height: number } }
    ).shape;
    expect((shape.width * 1920) / (shape.height * 1080)).toBeCloseTo(1, 5);
  });

  test("stickers resolve a stickerId to an emoji, accept raw emoji and reject unknown ids", () => {
    const byId = apply(base, {
      type: "add_shape",
      start: 0,
      duration: 2,
      shape: { type: "sticker", stickerId: "fire" },
    });
    expect((byId.document.clips[0] as { shape: { emoji: string } }).shape.emoji).toBe("🔥");
    const raw = apply(base, {
      type: "add_shape",
      start: 0,
      duration: 2,
      shape: { type: "sticker", emoji: "🦄" },
    });
    expect((raw.document.clips[0] as { shape: { emoji: string } }).shape.emoji).toBe("🦄");
    expectCode(
      () =>
        apply(base, {
          type: "add_shape",
          start: 0,
          duration: 2,
          shape: { type: "sticker", stickerId: "nope" },
        }),
      "VIDEO_EDITOR_STICKER_UNKNOWN",
    );
    expectCode(
      () => apply(base, { type: "add_shape", start: 0, duration: 2, shape: { type: "sticker" } }),
      "VIDEO_EDITOR_SHAPE_INVALID",
    );
    expect(new Set(STICKERS.map((sticker) => sticker.id)).size).toBe(STICKERS.length);
  });

  test("update_shape patches fields, null clears optional ones, and a no-op keeps the revision", () => {
    let document = apply(base, {
      type: "add_shape",
      start: 0,
      duration: 2,
      shape: { type: "star", sides: 6, shadow: {} },
    }).document;
    const id = document.clips[0]!.id;
    document = apply(document, {
      type: "update_shape",
      clipId: id,
      shape: { fill: "#ff0000", strokeWidth: 4, sides: null, shadow: null, flipX: true },
    }).document;
    const shape = (document.clips[0] as { shape: Record<string, unknown> }).shape;
    expect(shape).toMatchObject({ fill: "#ff0000", strokeWidth: 4, flipX: true });
    expect(shape.sides).toBeUndefined();
    expect(shape.shadow).toBeUndefined();
    const same = apply(document, { type: "update_shape", clipId: id, shape: { fill: "#ff0000" } });
    expect(same.changed).toBe(false);
    expectCode(
      () => apply(document, { type: "update_shape", clipId: id, shape: { type: "svg" } }),
      "VIDEO_EDITOR_SHAPE_INVALID",
    );
    expectCode(
      () => apply(document, { type: "update_shape", clipId: id, shape: { x: 9 } }),
      "invalid",
    );
  });

  test("shape operations reject placement problems like titles do", () => {
    const first = apply(base, {
      type: "add_shape",
      start: 0,
      duration: 3,
      shape: { type: "rectangle" },
    });
    expectCode(
      () =>
        apply(first.document, {
          type: "add_shape",
          start: 1,
          duration: 1,
          shape: { type: "ellipse" },
        }),
      "VIDEO_EDITOR_OVERLAP",
    );
    expectCode(
      () =>
        apply(base, {
          type: "add_shape",
          start: 0,
          duration: 1,
          trackId: "A1",
          shape: { type: "ellipse" },
        }),
      "VIDEO_EDITOR_TRACK_KIND",
    );
    const title = apply(base, { type: "add_title", text: "t", start: 5, duration: 1 }).document;
    expectCode(
      () =>
        apply(title, {
          type: "update_shape",
          clipId: title.clips[0]!.id,
          shape: { fill: "#000000" },
        }),
      "VIDEO_EDITOR_CLIP_KIND",
    );
  });

  const SVG = '<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="#00ff00"/></svg>';

  test("add_svg stores sanitised markup sized to its aspect ratio", () => {
    const result = apply(base, { type: "add_svg", svg: SVG, start: 0, duration: 2, width: 0.4 });
    const shape = (
      result.document.clips[0] as {
        shape: { svg: string; width: number; height: number; type: string };
      }
    ).shape;
    expect(shape.type).toBe("svg");
    expect(shape.svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100" height="50"><rect width="100" height="50" fill="#00ff00"/></svg>',
    );
    expect((shape.width * 1920) / (shape.height * 1080)).toBeCloseTo(2, 5);
    expect(() => validateEditorDocument(result.document)).not.toThrow();
  });

  test("add_svg and add_shape/update_shape reject hostile markup with the sanitiser code", () => {
    const evil = '<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>';
    expectCode(
      () => apply(base, { type: "add_svg", svg: evil, start: 0, duration: 2 }),
      "VIDEO_EDITOR_SVG_UNSAFE",
    );
    expectCode(
      () =>
        apply(base, {
          type: "add_shape",
          start: 0,
          duration: 2,
          shape: { type: "svg", svg: evil },
        }),
      "VIDEO_EDITOR_SVG_UNSAFE",
    );
    expectCode(
      () => apply(base, { type: "add_svg", svg: "not svg", start: 0, duration: 2 }),
      "VIDEO_EDITOR_SVG_INVALID",
    );
    expectCode(
      () =>
        apply(base, {
          type: "add_svg",
          svg: `<svg viewBox="0 0 1 1">${" ".repeat(300_000)}</svg>`,
          start: 0,
          duration: 2,
        }),
      "invalid",
    );
    const document = apply(base, { type: "add_svg", svg: SVG, start: 0, duration: 2 }).document;
    expectCode(
      () =>
        apply(document, {
          type: "update_shape",
          clipId: document.clips[0]!.id,
          shape: { svg: evil },
        }),
      "VIDEO_EDITOR_SVG_UNSAFE",
    );
  });

  test("the document validator rejects hostile or unsanitised SVG written by any other route", () => {
    const document = apply(base, { type: "add_svg", svg: SVG, start: 0, duration: 2 }).document;
    const forge = (svg: string) =>
      ({
        ...document,
        clips: document.clips.map((clip) =>
          clip.kind === "shape" ? { ...clip, shape: { ...clip.shape, svg } } : clip,
        ),
      }) as EditorDocument;
    expectCode(
      () =>
        validateEditorDocument(
          forge(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" width="1" height="1"><script/></svg>',
          ),
        ),
      "VIDEO_EDITOR_SVG_UNSAFE",
    );
    expectCode(() => validateEditorDocument(forge(SVG)), "VIDEO_EDITOR_SVG_UNSAFE");
    expectCode(
      () => validateEditorDocument(withoutShapeSvg(document)),
      "VIDEO_EDITOR_SHAPE_INVALID",
    );
  });
});

describe("subtitles operations", () => {
  const cue = (start: number, end: number, text: string) => ({ start, end, text });
  const withCues = (): EditorDocument =>
    apply(base, {
      type: "add_subtitle",
      cues: [cue(4, 6, "Third one"), cue(0, 2, "First"), cue(2, 4, "Second part here")],
    }).document;

  test("add_subtitle sorts by start, trims text, batches many cues and rejects bad ones", () => {
    const document = withCues();
    expect(document.subtitles!.map((entry) => entry.text)).toEqual([
      "First",
      "Second part here",
      "Third one",
    ]);
    const trimmed = apply(base, {
      type: "add_subtitle",
      cues: [cue(0, 1, "  padded \r\n\r\n second  ")],
    }).document;
    expect(trimmed.subtitles![0]!.text).toBe("padded\nsecond");
    expectCode(
      () => apply(base, { type: "add_subtitle", cues: [cue(2, 2, "zero")] }),
      "VIDEO_EDITOR_SUBTITLE_RANGE",
    );
    expectCode(
      () => apply(base, { type: "add_subtitle", cues: [cue(3, 2, "backwards")] }),
      "VIDEO_EDITOR_SUBTITLE_RANGE",
    );
    expectCode(
      () => apply(base, { type: "add_subtitle", cues: [cue(0, 1, " \n ")] }),
      "VIDEO_EDITOR_SUBTITLE_TEXT",
    );
    const many = Array.from({ length: 200 }, (_, i) => cue(i, i + 0.5, `cue ${i}`));
    expect(apply(base, { type: "add_subtitle", cues: many }).document.subtitles).toHaveLength(200);
    expectCode(() => apply(base, { type: "add_subtitle", cues: [] }), "invalid");
    let big = base;
    for (let batch = 0; batch < 10; batch += 1) {
      big = apply(big, {
        type: "add_subtitle",
        cues: Array.from({ length: 200 }, (_, i) =>
          cue(batch * 200 + i, batch * 200 + i + 0.5, "x"),
        ),
      }).document;
    }
    expect(big.subtitles).toHaveLength(2000);
    expectCode(
      () => apply(big, { type: "add_subtitle", cues: [cue(0, 1, "one too many")] }),
      "VIDEO_EDITOR_SUBTITLE_LIMIT",
    );
  });

  test("overlapping cues are allowed", () => {
    const document = apply(base, {
      type: "add_subtitle",
      cues: [cue(0, 3, "a"), cue(1, 4, "b")],
    }).document;
    expect(activeCues(document.subtitles, 2).map((entry) => entry.text)).toEqual(["a", "b"]);
    expect(activeCues(document.subtitles, 3).map((entry) => entry.text)).toEqual(["b"]);
    expect(activeCues(document.subtitles, 4)).toEqual([]);
    expect(activeCues(undefined, 1)).toEqual([]);
  });

  test("update_subtitle edits text, timing and style, re-sorts and validates", () => {
    let document = withCues();
    const [first, , third] = document.subtitles!;
    document = apply(document, {
      type: "update_subtitle",
      cueId: third!.id,
      start: 0.5,
      end: 1.5,
      text: "Moved",
    }).document;
    expect(document.subtitles!.map((entry) => entry.text)).toEqual([
      "First",
      "Moved",
      "Second part here",
    ]);
    document = apply(document, {
      type: "update_subtitle",
      cueId: first!.id,
      style: { color: "#ffff00", position: "top" },
    }).document;
    expect(document.subtitles!.find((entry) => entry.id === first!.id)!.style).toEqual({
      color: "#ffff00",
      position: "top",
    });
    document = apply(document, { type: "update_subtitle", cueId: first!.id, style: null }).document;
    expect(document.subtitles!.find((entry) => entry.id === first!.id)!.style).toBeUndefined();
    expect(
      apply(document, { type: "update_subtitle", cueId: first!.id, text: "First" }).changed,
    ).toBe(false);
    expectCode(
      () => apply(document, { type: "update_subtitle", cueId: first!.id, end: 0 }),
      "VIDEO_EDITOR_SUBTITLE_RANGE",
    );
    expectCode(
      () => apply(document, { type: "update_subtitle", cueId: "nope", text: "x" }),
      "VIDEO_EDITOR_SUBTITLE_NOT_FOUND",
    );
  });

  test("remove_subtitle removes some or all and rejects unknown ids", () => {
    const document = withCues();
    const ids = document.subtitles!.map((entry) => entry.id);
    const some = apply(document, { type: "remove_subtitle", cueIds: [ids[0]!, ids[2]!] }).document;
    expect(some.subtitles!.map((entry) => entry.id)).toEqual([ids[1]]);
    const none = apply(document, { type: "remove_subtitle", all: true }).document;
    expect(none.subtitles).toBeUndefined();
    expectCode(
      () => apply(document, { type: "remove_subtitle", cueIds: ["ghost"] }),
      "VIDEO_EDITOR_SUBTITLE_NOT_FOUND",
    );
    expectCode(
      () => apply(document, { type: "remove_subtitle" }),
      "VIDEO_EDITOR_SUBTITLE_NOT_FOUND",
    );
    expect(apply(base, { type: "remove_subtitle", all: true }).changed).toBe(false);
  });

  test("set_subtitle_style sets, resets and replaces with presets for the document or for chosen cues", () => {
    let document = withCues();
    document = apply(document, {
      type: "set_subtitle_style",
      style: { fontSize: 60, color: "#ffee00", weight: 800 },
    }).document;
    expect(document.subtitleStyle).toEqual({ fontSize: 60, color: "#ffee00", weight: 800 });
    document = apply(document, {
      type: "set_subtitle_style",
      style: { fontSize: null, color: null, weight: null },
    }).document;
    expect(document.subtitleStyle).toBeUndefined();
    document = apply(document, { type: "set_subtitle_style", preset: "yellow" }).document;
    expect(document.subtitleStyle).toMatchObject({ color: "#ffe14d", boxOpacity: 0 });
    const target = document.subtitles![0]!.id;
    document = apply(document, {
      type: "set_subtitle_style",
      preset: "outline",
      cueIds: [target],
    }).document;
    expect(document.subtitles![0]!.style).toMatchObject({ boxOpacity: 0, weight: 700 });
    expect(document.subtitles![1]!.style).toBeUndefined();
    expectCode(
      () => apply(document, { type: "set_subtitle_style", preset: "nope" }),
      "VIDEO_EDITOR_PRESET_UNKNOWN",
    );
    expectCode(
      () => apply(document, { type: "set_subtitle_style", style: { font: "Papyrus" } }),
      "VIDEO_EDITOR_FONT_UNKNOWN",
    );
    expectCode(
      () => apply(document, { type: "set_subtitle_style", style: { color: "red" } }),
      "invalid",
    );
    for (const preset of CAPTION_PRESETS) {
      expect(() =>
        validateEditorDocument(
          apply(document, { type: "set_subtitle_style", preset: preset.id }).document,
        ),
      ).not.toThrow();
    }
  });

  test("resolveCaptionStyle layers cue over document over defaults", () => {
    const plain = resolveCaptionStyle(undefined, undefined);
    expect(plain).toMatchObject({ fontSize: 44, color: "#ffffff", position: "bottom" });
    expect(plain.text.boxOpacity).toBe(0.6);
    const layered = resolveCaptionStyle(
      { color: "#ff0000", boxOpacity: 0.2 },
      { position: "top", boxOpacity: 0.9 },
    );
    expect(layered).toMatchObject({ color: "#ff0000", position: "top" });
    expect(layered.text.boxOpacity).toBe(0.9);
  });

  test("import_srt appends or replaces, applies offsets, accepts VTT and rejects empty files", () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,000\nOne\n\n2\n00:00:03,000 --> 00:00:04,500\nTwo\n";
    let document = apply(base, { type: "import_srt", text: srt }).document;
    expect(document.subtitles!.map((entry) => [entry.start, entry.end, entry.text])).toEqual([
      [1, 2, "One"],
      [3, 4.5, "Two"],
    ]);
    document = apply(document, { type: "import_srt", text: srt, offset: 10 }).document;
    expect(document.subtitles).toHaveLength(4);
    expect(document.subtitles![3]!.start).toBe(13);
    document = apply(document, {
      type: "import_srt",
      text: "WEBVTT\n\n00:00:00.500 --> 00:00:01.000\nVtt cue\n",
      mode: "replace",
    }).document;
    expect(document.subtitles!.map((entry) => entry.text)).toEqual(["Vtt cue"]);
    const shifted = apply(base, { type: "import_srt", text: srt, offset: -2 }).document;
    expect(shifted.subtitles!.map((entry) => [entry.start, entry.end])).toEqual([[1, 2.5]]);
    expectCode(
      () => apply(base, { type: "import_srt", text: "no cues in here" }),
      "VIDEO_EDITOR_SUBTITLE_IMPORT_EMPTY",
    );
    expectCode(
      () => apply(base, { type: "import_srt", text: srt, offset: -100 }),
      "VIDEO_EDITOR_SUBTITLE_IMPORT_EMPTY",
    );
  });

  test("export writes SRT and VTT from the document and round-trips through import_srt", () => {
    const document = withCues();
    const srt = exportSubtitles(document, "srt");
    expect(srt.startsWith("1\n00:00:00,000 --> 00:00:02,000\nFirst\n")).toBe(true);
    expect(exportSubtitles(document, "vtt").startsWith("WEBVTT\n\n1\n00:00:00.000")).toBe(true);
    const back = apply(base, { type: "import_srt", text: srt }).document;
    expect(back.subtitles!.map((entry) => [entry.start, entry.end, entry.text])).toEqual(
      document.subtitles!.map((entry) => [entry.start, entry.end, entry.text]),
    );
  });

  test("split_subtitle cuts time and text at the nearest space, or at an explicit index", () => {
    let document = apply(base, {
      type: "add_subtitle",
      cues: [cue(0, 4, "alpha beta gamma delta")],
    }).document;
    const id = document.subtitles![0]!.id;
    const result = apply(document, { type: "split_subtitle", cueId: id, at: 2 }).document;
    expect(result.subtitles!.map((entry) => [entry.start, entry.end, entry.text])).toEqual([
      [0, 2, "alpha beta"],
      [2, 4, "gamma delta"],
    ]);
    const explicit = apply(document, {
      type: "split_subtitle",
      cueId: id,
      at: 1,
      textIndex: 5,
    }).document;
    expect(explicit.subtitles!.map((entry) => entry.text)).toEqual(["alpha", "beta gamma delta"]);
    expectCode(
      () => apply(document, { type: "split_subtitle", cueId: id, at: 0 }),
      "VIDEO_EDITOR_SUBTITLE_RANGE",
    );
    expectCode(
      () => apply(document, { type: "split_subtitle", cueId: id, at: 4 }),
      "VIDEO_EDITOR_SUBTITLE_RANGE",
    );
    expectCode(
      () => apply(document, { type: "split_subtitle", cueId: id, at: 1, textIndex: 500 }),
      "VIDEO_EDITOR_SUBTITLE_TEXT",
    );
    document = apply(base, { type: "add_subtitle", cues: [cue(0, 4, "x")] }).document;
    expectCode(
      () => apply(document, { type: "split_subtitle", cueId: document.subtitles![0]!.id, at: 2 }),
      "VIDEO_EDITOR_SUBTITLE_TEXT",
    );
    expect(splitTextAt("onewordonly", 0.5)).toEqual(["onewor", "donly"]);
  });

  test("merge_subtitles spans all cues, joins text, keeps the earliest cue's id and style", () => {
    const document = withCues();
    const ids = document.subtitles!.map((entry) => entry.id);
    const merged = apply(document, {
      type: "merge_subtitles",
      cueIds: [ids[2]!, ids[0]!],
    }).document;
    expect(
      merged.subtitles!.map((entry) => [entry.id, entry.start, entry.end, entry.text]),
    ).toEqual([
      [ids[0], 0, 6, "First\nThird one"],
      [ids[1], 2, 4, "Second part here"],
    ]);
    expectCode(
      () => apply(document, { type: "merge_subtitles", cueIds: [ids[0]!, ids[0]!] }),
      "VIDEO_EDITOR_SUBTITLE_NOT_FOUND",
    );
    expectCode(
      () => apply(document, { type: "merge_subtitles", cueIds: [ids[0]!, "ghost"] }),
      "VIDEO_EDITOR_SUBTITLE_NOT_FOUND",
    );
    expectCode(() => apply(document, { type: "merge_subtitles", cueIds: [ids[0]!] }), "invalid");
  });

  test("shift_subtitles nudges all or chosen cues and refuses to go negative", () => {
    const document = withCues();
    const ids = document.subtitles!.map((entry) => entry.id);
    const later = apply(document, { type: "shift_subtitles", delta: 1.5 }).document;
    expect(later.subtitles!.map((entry) => entry.start)).toEqual([1.5, 3.5, 5.5]);
    const one = apply(document, {
      type: "shift_subtitles",
      delta: 0.25,
      cueIds: [ids[1]!],
    }).document;
    expect(one.subtitles!.map((entry) => entry.start)).toEqual([0, 2.25, 4]);
    expectCode(
      () => apply(document, { type: "shift_subtitles", delta: -1 }),
      "VIDEO_EDITOR_SUBTITLE_RANGE",
    );
    expect(apply(document, { type: "shift_subtitles", delta: 0 }).changed).toBe(false);
  });

  test("the validator still rejects forged bad cues", () => {
    const document = withCues();
    expectCode(
      () =>
        validateEditorDocument({
          ...document,
          subtitles: [...document.subtitles!, { ...document.subtitles![0]! }],
        }),
      "VIDEO_EDITOR_DUPLICATE_SUBTITLE",
    );
  });
});

describe("registry and capabilities", () => {
  test("the three features report operations, render and ui as shipped with agent notes", () => {
    for (const id of ["text", "shapes", "subtitles"]) {
      const feature = EDITOR_FEATURES.find((entry) => entry.id === id)!;
      expect(feature.status).toEqual({ schema: true, operations: true, render: true, ui: true });
      expect(feature.agentNotes.length).toBeGreaterThan(0);
    }
  });

  test("capabilities list fonts, animation presets, shape types, stickers and caption presets", () => {
    const capabilities = buildVideoCapabilities();
    expect(capabilities.enums.textFonts).toEqual(TEXT_FONTS.map((font) => font.id));
    expect(capabilities.enums.textAnimations).toContain("word-by-word");
    expect(capabilities.enums.shapeTypes).toEqual(
      expect.arrayContaining(["rectangle", "speech-bubble", "svg", "sticker"]),
    );
    expect(capabilities.enums.stickers).toContain("fire");
    expect(capabilities.enums.titlePresets).toContain("lower-third");
    expect(capabilities.enums.captionPresets).toContain("bold-pop");
    expect(capabilities.enums.subtitleFormats).toEqual(["srt", "vtt"]);
    expect(capabilities.operations).toEqual(
      expect.arrayContaining([
        "add_styled_title",
        "set_title_style",
        "add_shape",
        "add_svg",
        "update_shape",
        "add_subtitle",
        "update_subtitle",
        "remove_subtitle",
        "set_subtitle_style",
        "import_srt",
        "split_subtitle",
        "merge_subtitles",
        "shift_subtitles",
      ]),
    );
    expect(capabilities.ranges["text.weight"]).toEqual([100, 900]);
    expect(capabilities.ranges["shape.sides"]).toEqual([3, 12]);
  });

  test("a v1-shaped document with a plain title still validates and keeps its look", () => {
    const document = apply(base, {
      type: "add_title",
      text: "Plain",
      start: 0,
      duration: 3,
    }).document;
    expect(() => validateEditorDocument(document)).not.toThrow();
    expect((document.clips[0] as { title: Record<string, unknown> }).title).toEqual({
      text: "Plain",
      fontSize: 64,
      color: "#ffffff",
      background: "#000000",
      position: "bottom",
    });
  });
});
