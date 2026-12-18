import { describe, expect, test } from "vitest";
import type { EditorDocument, VideoClip } from "../../shared/editor";
import type { ShapeStyle } from "../../shared/features/shapes";
import { shapeStyleSchema } from "../../shared/features/shapes";
import type { DomCanvasContext, DomImage } from "../dom";
import { starPoints, polygonPoints, roundedRectPath } from "./overlay-geometry";
import { createFrameState } from "./pipeline";
import { drawShape } from "./shapes";
import { subtitlesStage } from "./subtitles";
import { textStage } from "./text";
import { layoutText, wrapLines } from "./text-layout";
import { resolveTextStyle } from "../../shared/features/text";
import type { RenderStageInput } from "./types";

interface Call {
  name: string;
  args: unknown[];
  props: Record<string, unknown>;
}

/** Records every call with a snapshot of the context properties at that moment. */
function fakeContext(options: { nativeSpacing?: boolean } = {}) {
  const calls: Call[] = [];
  const props: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    font: "10px sans-serif",
    shadowBlur: 0,
    shadowColor: "rgba(0, 0, 0, 0)",
    filter: "none",
  };
  if (options.nativeSpacing) props.letterSpacing = "0px";
  const ctx = new Proxy(
    {},
    {
      get(_target, key: string) {
        if (key === "measureText")
          return (text: string) => ({ width: Array.from(text).length * 10 });
        if (key in props) return props[key];
        return (...args: unknown[]) => {
          calls.push({ name: key, args, props: { ...props } });
        };
      },
      set(_target, key: string, value) {
        props[key] = value;
        return true;
      },
      has(_target, key: string) {
        return key in props;
      },
    },
  ) as DomCanvasContext;
  return { ctx, calls, props };
}

const documentStub = (overrides: Partial<EditorDocument> = {}) =>
  ({
    width: 1280,
    height: 720,
    background: "#000000",
    assets: [],
    tracks: [],
    clips: [],
    ...overrides,
  }) as unknown as EditorDocument;

function titleClip(
  title: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): VideoClip {
  return {
    id: "t1",
    kind: "title",
    trackId: "T1",
    start: 0,
    duration: 4,
    inPoint: 0,
    opacity: 1,
    volume: 0,
    muted: true,
    title: {
      text: "Hello world",
      fontSize: 64,
      color: "#ffffff",
      background: "#000000",
      position: "bottom",
      ...title,
    },
    ...overrides,
  } as VideoClip;
}

function runTitle(
  title: Record<string, unknown>,
  options: { clipTime?: number; nativeSpacing?: boolean; document?: EditorDocument } = {},
) {
  const { ctx, calls, props } = fakeContext({ nativeSpacing: options.nativeSpacing });
  const clip = titleClip(title);
  const frameTime = options.clipTime ?? 1;
  const input = {
    ctx,
    clip,
    document: options.document ?? documentStub(),
    frameTime,
    element: null,
    asset: null,
    sourceWidth: 0,
    sourceHeight: 0,
    canvasWidth: 1280,
    canvasHeight: 720,
    playing: false,
    state: createFrameState({
      clip,
      frameTime,
      canvasWidth: 1280,
      canvasHeight: 720,
      sourceWidth: 0,
      sourceHeight: 0,
    }),
    seek: async () => true,
    scratch: () => {
      throw new Error("no scratch");
    },
  } as unknown as RenderStageInput;
  textStage.run(input);
  return { calls, props, names: calls.map((call) => call.name) };
}

const of = (calls: Call[], name: string) => calls.filter((call) => call.name === name);

describe("text stage", () => {
  test("an unstyled title draws exactly as before: 72% box, centred, bottom", () => {
    const { calls } = runTitle({});
    const [box] = of(calls, "fillRect");
    // 11 chars * 10 = 110 wide, padding = max(8, 64 * 0.25) = 16, line height 76.8.
    const height = 76.8 + 32;
    expect(box!.args).toEqual([(1280 - 110 - 32) / 2, 720 * 0.88 - height, 110 + 32, height]);
    expect(box!.props.globalAlpha).toBeCloseTo(0.72, 6);
    expect(box!.props.fillStyle).toBe("#000000");
    const [text] = of(calls, "fillText");
    expect(text!.args[0]).toBe("Hello world");
    expect(text!.props.fillStyle).toBe("#ffffff");
    expect(text!.props.font).toBe(
      '600 64px system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    );
    expect(text!.props.textAlign).toBe("left");
    expect(text!.args[1]).toBeCloseTo((1280 - 110) / 2, 6);
    expect(of(calls, "strokeText")).toHaveLength(0);
  });

  test("top and middle positions", () => {
    const top = of(runTitle({ position: "top" }).calls, "fillRect")[0]!;
    expect(top.args[1]).toBeCloseTo(720 * 0.12, 6);
    const middle = of(runTitle({ position: "middle" }).calls, "fillRect")[0]!;
    expect((middle.args[1] as number) + (middle.args[3] as number) / 2).toBeCloseTo(360, 6);
  });

  test("honours font, weight, italic, uppercase and scales with canvas height", () => {
    const { calls } = runTitle({ font: "serif", weight: 800, italic: true, uppercase: true });
    const text = of(calls, "fillText")[0]!;
    expect(text.args[0]).toBe("HELLO WORLD");
    expect(text.props.font).toBe('italic 800 64px Georgia, "Times New Roman", "Noto Serif", serif');
    const small = fakeContext();
    const clip = titleClip({});
    textStage.run({
      ctx: small.ctx,
      clip,
      document: documentStub({ height: 1440 }),
      frameTime: 1,
      element: null,
      asset: null,
      sourceWidth: 0,
      sourceHeight: 0,
      canvasWidth: 1280,
      canvasHeight: 720,
      playing: false,
      state: createFrameState({
        clip,
        frameTime: 1,
        canvasWidth: 1280,
        canvasHeight: 720,
        sourceWidth: 0,
        sourceHeight: 0,
      }),
      seek: async () => true,
      scratch: () => {
        throw new Error("x");
      },
    } as unknown as RenderStageInput);
    expect(of(small.calls, "fillText")[0]!.props.font).toContain("32px");
  });

  test("an unknown stored font falls back to the sans stack (never injected)", () => {
    const text = of(runTitle({ font: 'x"; background: url(evil)' }).calls, "fillText")[0]!;
    expect(String(text.props.font)).toContain("system-ui");
    expect(String(text.props.font)).not.toContain("evil");
  });

  test("alignment moves the block to the safe-area edges", () => {
    const left = of(runTitle({ align: "left" }).calls, "fillRect")[0]!;
    expect(left.args[0]).toBeCloseTo(1280 * 0.07, 6);
    const right = of(runTitle({ align: "right" }).calls, "fillRect")[0]!;
    expect((right.args[0] as number) + (right.args[2] as number)).toBeCloseTo(1280 * 0.93, 6);
  });

  test("box opacity, padding and radius", () => {
    expect(of(runTitle({ boxOpacity: 0 }).calls, "fillRect")).toHaveLength(0);
    const faint = of(runTitle({ boxOpacity: 0.25 }).calls, "fillRect")[0]!;
    expect(faint.props.globalAlpha).toBeCloseTo(0.25, 6);
    const rounded = runTitle({ boxRadius: 0.3 });
    expect(of(rounded.calls, "fillRect")).toHaveLength(0);
    expect(of(rounded.calls, "arc").length).toBe(4);
    expect(of(rounded.calls, "fill")).toHaveLength(1);
    const padded = of(runTitle({ boxPadding: 1 }).calls, "fillRect")[0]!;
    expect(padded.args[2]).toBe(110 + 128);
  });

  test("outline strokes under the fill with a round join, shadow applies to the text", () => {
    const { calls } = runTitle({
      outline: { color: "#ff0000", width: 4 },
      shadow: { color: "#000000", blur: 10, x: 2, y: 3, opacity: 0.5 },
      boxOpacity: 0,
    });
    const names = calls.map((call) => call.name);
    expect(names.indexOf("strokeText")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("strokeText")).toBeLessThan(names.indexOf("fillText"));
    const stroke = of(calls, "strokeText")[0]!;
    expect(stroke.props.strokeStyle).toBe("#ff0000");
    expect(stroke.props.lineWidth).toBe(8);
    expect(stroke.props.lineJoin).toBe("round");
    expect(stroke.props.shadowBlur).toBe(10);
    expect(stroke.props.shadowOffsetY).toBe(3);
    expect(stroke.props.shadowColor).toBe("rgba(0, 0, 0, 0.5)");
    // The fill pass has no second shadow.
    expect(of(calls, "fillText")[0]!.props.shadowBlur).toBe(0);
  });

  test("a shadow without an outline lands on the fill", () => {
    const fill = of(
      runTitle({ shadow: { color: "#102030", blur: 6, x: 0, y: 2, opacity: 1 }, boxOpacity: 0 })
        .calls,
      "fillText",
    )[0]!;
    expect(fill.props.shadowBlur).toBe(6);
    expect(fill.props.shadowColor).toBe("rgba(16, 32, 48, 1)");
  });

  test("letter spacing uses the native property when present, else positions characters", () => {
    const native = runTitle({ letterSpacing: 0.1, boxOpacity: 0 }, { nativeSpacing: true });
    expect(of(native.calls, "fillText")).toHaveLength(1);
    expect(of(native.calls, "fillText")[0]!.props.letterSpacing).toBe("6.4px");
    const manual = runTitle({ letterSpacing: 0.1, boxOpacity: 0 });
    const chars = of(manual.calls, "fillText");
    expect(chars).toHaveLength(11);
    expect((chars[1]!.args[1] as number) - (chars[0]!.args[1] as number)).toBeCloseTo(10 + 6.4, 6);
  });

  test("wraps long text at maxWidth and keeps explicit line breaks", () => {
    const long = runTitle({
      text: Array.from({ length: 40 }, (_, i) => `word${i}`).join(" "),
      fontSize: 100,
    });
    const lines = of(long.calls, "fillText");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines)
      expect(String(line.args[0]).length * 10).toBeLessThanOrEqual(1280 * 0.86);
    const broken = runTitle({ text: "one\ntwo\n\nfour" });
    expect(of(broken.calls, "fillText").map((call) => call.args[0])).toEqual([
      "one",
      "two",
      "four",
    ]);
    const narrow = runTitle({ text: "one two three four", maxWidth: 0.1 });
    expect(of(narrow.calls, "fillText").map((call) => call.args[0])).toEqual([
      "one two",
      "three four",
    ]);
  });

  test("a word wider than the line is broken by characters", () => {
    const lines = wrapLines("abcdefghij", 40, (value) => value.length * 10);
    expect(lines.map((line) => line.text)).toEqual(["abcd", "efgh", "ij"]);
    expect(lines.map((line) => [line.start, line.end])).toEqual([
      [0, 4],
      [4, 8],
      [8, 10],
    ]);
  });

  test("layout reports index ranges so reveal animations slice the display text", () => {
    const { ctx } = fakeContext();
    const layout = layoutText(ctx, "hello brave world", resolveTextStyle({}), 20, 60);
    expect(layout.lines.map((line) => line.text)).toEqual(["hello", "brave", "world"]);
    expect(layout.lines.map((line) => line.start)).toEqual([0, 6, 12]);
  });

  test("auto-fit shrinks text that is too tall and leaves small text alone", () => {
    const text = Array.from({ length: 40 }, () => "word").join(" ");
    const big = runTitle({ text, fontSize: 200, autoFit: false });
    const fitted = runTitle({ text, fontSize: 200, autoFit: true });
    const px = (calls: Call[]) =>
      Number(/(\d+(?:\.\d+)?)px/.exec(String(of(calls, "fillText")[0]!.props.font))![1]);
    expect(px(fitted.calls)).toBeLessThan(px(big.calls));
    expect(px(runTitle({ fontSize: 40, autoFit: true }).calls)).toBe(40);
  });

  test("animations: fade scales alpha, typewriter reveals a prefix, slide offsets, wipe clips, none is untouched", () => {
    const fade = runTitle(
      { boxOpacity: 0, animation: { preset: "fade", duration: 2 } },
      { clipTime: 1 },
    );
    expect(of(fade.calls, "fillText")[0]!.props.globalAlpha).toBeCloseTo(0.5, 6);
    const typed = runTitle(
      { boxOpacity: 0, animation: { preset: "typewriter", duration: 2 } },
      { clipTime: 1 },
    );
    expect(of(typed.calls, "fillText")[0]!.args[0]).toBe("Hello");
    const none = runTitle({ boxOpacity: 0 }, { clipTime: 1 });
    expect(of(none.calls, "translate")).toHaveLength(0);
    const slide = runTitle(
      { boxOpacity: 0, animation: { preset: "slide-up", duration: 2 } },
      { clipTime: 0.5 },
    );
    expect(of(slide.calls, "translate").length).toBe(2);
    const wipe = runTitle(
      { boxOpacity: 0, animation: { preset: "wipe", duration: 2 } },
      { clipTime: 1 },
    );
    expect(of(wipe.calls, "clip")).toHaveLength(1);
    const pop = runTitle(
      { boxOpacity: 0, animation: { preset: "pop", duration: 2 } },
      { clipTime: 0.5 },
    );
    expect(of(pop.calls, "scale").length).toBe(1);
    const blur = runTitle(
      { boxOpacity: 0, animation: { preset: "blur-in", duration: 2 } },
      { clipTime: 0.5 },
    );
    expect(String(of(blur.calls, "fillText")[0]!.props.filter)).toMatch(/^blur\(/);
  });

  test("an out animation fades the end of the clip; nothing draws at zero alpha", () => {
    const out = runTitle(
      { boxOpacity: 0, animation: { preset: "none", duration: 1, out: "fade" } },
      { clipTime: 3.5 },
    );
    expect(of(out.calls, "fillText")[0]!.props.globalAlpha).toBeCloseTo(0.5, 6);
    const gone = runTitle(
      { boxOpacity: 0, animation: { preset: "fade", duration: 1 } },
      { clipTime: 0 },
    );
    expect(of(gone.calls, "fillText")).toHaveLength(0);
  });

  test("clip alpha multiplies, whitespace-only text draws nothing, other clip kinds are ignored", () => {
    const { ctx, calls } = fakeContext();
    const clip = titleClip({});
    const state = createFrameState({
      clip,
      frameTime: 1,
      canvasWidth: 1280,
      canvasHeight: 720,
      sourceWidth: 0,
      sourceHeight: 0,
    });
    state.alpha = 0.4;
    textStage.run({
      ctx,
      clip,
      document: documentStub(),
      frameTime: 1,
      element: null,
      asset: null,
      sourceWidth: 0,
      sourceHeight: 0,
      canvasWidth: 1280,
      canvasHeight: 720,
      playing: false,
      state,
      seek: async () => true,
      scratch: () => {
        throw new Error("x");
      },
    } as unknown as RenderStageInput);
    expect(of(calls, "fillText")[0]!.props.globalAlpha).toBeCloseTo(0.4, 6);
    expect(of(runTitle({ text: "   " }).calls, "fillText")).toHaveLength(0);
    const shapeClip = { ...clip, kind: "shape" } as unknown as VideoClip;
    const other = fakeContext();
    textStage.run({
      ctx: other.ctx,
      clip: shapeClip,
      document: documentStub(),
      frameTime: 1,
      element: null,
      asset: null,
      sourceWidth: 0,
      sourceHeight: 0,
      canvasWidth: 1280,
      canvasHeight: 720,
      playing: false,
      state,
      seek: async () => true,
      scratch: () => {
        throw new Error("x");
      },
    } as unknown as RenderStageInput);
    expect(other.calls).toHaveLength(0);
  });
});

describe("geometry helpers", () => {
  test("polygon and star vertices start at the top and fill the box", () => {
    const box = { x: 0, y: 0, w: 100, h: 100 };
    const hex = polygonPoints(box, 6);
    expect(hex).toHaveLength(6);
    expect(hex[0]!.x).toBeCloseTo(50, 6);
    expect(hex[0]!.y).toBeCloseTo(0, 6);
    const star = starPoints(box, 5, 0.5);
    expect(star).toHaveLength(10);
    expect(star[0]).toEqual({ x: 50, y: 0 });
    expect(Math.hypot(star[1]!.x - 50, star[1]!.y - 50)).toBeCloseTo(25, 6);
    expect(polygonPoints(box, 1)).toHaveLength(3);
  });

  test("a rounded rectangle clamps its radius and falls back to rect for zero", () => {
    const { ctx, calls } = fakeContext();
    roundedRectPath(ctx, 0, 0, 40, 10, 100);
    expect(calls.filter((call) => call.name === "arc").map((call) => call.args[2])).toEqual([
      5, 5, 5, 5,
    ]);
    const plain = fakeContext();
    roundedRectPath(plain.ctx, 0, 0, 40, 10, 0);
    expect(plain.calls.map((call) => call.name)).toEqual(["rect"]);
  });
});

function shape(overrides: Record<string, unknown>): ShapeStyle {
  return shapeStyleSchema.parse({
    type: "rectangle",
    x: 0.1,
    y: 0.2,
    width: 0.5,
    height: 0.25,
    fill: "#ff0000",
    ...overrides,
  });
}
const paint = { canvasWidth: 1000, canvasHeight: 500, scale: 0.5, alpha: 0.8 };

describe("shape drawing", () => {
  test("a rectangle fills its box with the clip alpha and strokes with a scaled width", async () => {
    const { ctx, calls } = fakeContext();
    await drawShape(ctx, shape({ stroke: "#00ff00", strokeWidth: 10 }), paint);
    const fill = of(calls, "fill")[0]!;
    expect(fill.props.fillStyle).toBe("#ff0000");
    expect(fill.props.globalAlpha).toBeCloseTo(0.8, 6);
    expect(of(calls, "rect")[0]!.args).toEqual([100, 100, 500, 125]);
    const stroke = of(calls, "stroke")[0]!;
    expect(stroke.props.strokeStyle).toBe("#00ff00");
    expect(stroke.props.lineWidth).toBe(5);
    expect(calls[0]!.name).toBe("save");
    expect(calls[calls.length - 1]!.name).toBe("restore");
  });

  test("fill opacity 0 gives an outline only; a zero stroke width draws no stroke", async () => {
    const outline = fakeContext();
    await drawShape(outline.ctx, shape({ fillOpacity: 0, strokeWidth: 6 }), paint);
    expect(of(outline.calls, "fill")).toHaveLength(0);
    expect(of(outline.calls, "stroke")).toHaveLength(1);
    const half = fakeContext();
    await drawShape(half.ctx, shape({ fillOpacity: 0.5 }), paint);
    expect(of(half.calls, "fill")[0]!.props.globalAlpha).toBeCloseTo(0.4, 6);
    expect(of(half.calls, "stroke")).toHaveLength(0);
  });

  test("rounded corners use arcs, ellipse uses ellipse, polygon and star use their vertex counts", async () => {
    const rounded = fakeContext();
    await drawShape(rounded.ctx, shape({ cornerRadius: 0.5 }), paint);
    expect(of(rounded.calls, "arc")).toHaveLength(4);
    const ellipse = fakeContext();
    await drawShape(ellipse.ctx, shape({ type: "ellipse" }), paint);
    expect(of(ellipse.calls, "ellipse")[0]!.args.slice(0, 4)).toEqual([350, 162.5, 250, 62.5]);
    const polygon = fakeContext();
    await drawShape(polygon.ctx, shape({ type: "polygon", sides: 8 }), paint);
    expect(of(polygon.calls, "moveTo").length + of(polygon.calls, "lineTo").length).toBe(8);
    const star = fakeContext();
    await drawShape(star.ctx, shape({ type: "star", sides: 5 }), paint);
    expect(of(star.calls, "moveTo").length + of(star.calls, "lineTo").length).toBe(10);
    const triangle = fakeContext();
    await drawShape(triangle.ctx, shape({ type: "triangle" }), paint);
    expect(of(triangle.calls, "lineTo")).toHaveLength(2);
  });

  test("a speech bubble is one closed outline with a tail below the body", async () => {
    const { ctx, calls } = fakeContext();
    await drawShape(ctx, shape({ type: "speech-bubble", cornerRadius: 0.2 }), paint);
    expect(of(calls, "closePath")).toHaveLength(1);
    expect(of(calls, "fill")).toHaveLength(1);
    const ys = [...of(calls, "lineTo"), ...of(calls, "moveTo")].map(
      (call) => call.args[1] as number,
    );
    expect(Math.max(...ys)).toBeCloseTo(225, 6); // the tail tip reaches the box bottom (y 100 + height 125)
  });

  test("lines and arrows are strokes along the box diagonal; arrows add a filled head", async () => {
    const line = fakeContext();
    await drawShape(line.ctx, shape({ type: "line", strokeWidth: 8, stroke: "#ffffff" }), paint);
    expect(of(line.calls, "moveTo")[0]!.args).toEqual([100, 100]);
    expect(of(line.calls, "lineTo")[0]!.args).toEqual([600, 225]);
    expect(of(line.calls, "stroke")[0]!.props.lineWidth).toBe(4);
    expect(of(line.calls, "fill")).toHaveLength(0);
    const arrow = fakeContext();
    await drawShape(arrow.ctx, shape({ type: "arrow", strokeWidth: 8, stroke: "#ffffff" }), paint);
    expect(of(arrow.calls, "fill")).toHaveLength(1);
    expect(of(arrow.calls, "moveTo")[1]!.args).toEqual([600, 225]);
    // With no stroke width a line still shows (in the fill colour).
    const bare = fakeContext();
    await drawShape(bare.ctx, shape({ type: "line", strokeWidth: 0 }), paint);
    expect(of(bare.calls, "stroke")[0]!.props.strokeStyle).toBe("#ff0000");
  });

  test("flips mirror about the box centre and shadows are set", async () => {
    const { ctx, calls } = fakeContext();
    await drawShape(
      ctx,
      shape({ flipX: true, shadow: { color: "#000000", blur: 10, x: 4, y: 6, opacity: 1 } }),
      paint,
    );
    expect(of(calls, "scale")[0]!.args).toEqual([-1, 1]);
    expect(of(calls, "translate")[0]!.args).toEqual([350, 162.5]);
    const filled = of(calls, "fill")[0]!;
    expect(filled.props.shadowBlur).toBe(5);
    expect(filled.props.shadowOffsetX).toBe(2);
  });

  test("a sticker draws its emoji as text at the box centre", async () => {
    const { ctx, calls } = fakeContext();
    await drawShape(ctx, shape({ type: "sticker", emoji: "🔥", width: 0.2, height: 0.4 }), paint);
    const text = of(calls, "fillText")[0]!;
    expect(text.args[0]).toBe("🔥");
    expect(text.args[1]).toBe(200);
    expect(text.props.textAlign).toBe("center");
    expect(String(text.props.font)).toMatch(/^\d+(\.\d+)?px .*Emoji/);
    expect(text.props.globalAlpha).toBeCloseTo(0.8, 6);
  });

  test("an SVG shape draws the loaded image into its box, and nothing when it cannot load", async () => {
    const image = {} as DomImage;
    const loaded: string[] = [];
    const ok = fakeContext();
    await drawShape(ok.ctx, shape({ type: "svg", svg: "<svg/>" }), paint, async (svg) => {
      loaded.push(svg);
      return image;
    });
    expect(loaded).toEqual(["<svg/>"]);
    expect(of(ok.calls, "drawImage")[0]!.args).toEqual([image, 100, 100, 500, 125]);
    const failed = fakeContext();
    await drawShape(failed.ctx, shape({ type: "svg", svg: "<svg/>" }), paint, async () => null);
    expect(failed.calls).toHaveLength(0);
  });

  test("zero alpha draws nothing", async () => {
    const { ctx, calls } = fakeContext();
    await drawShape(ctx, shape({}), { ...paint, alpha: 0 });
    expect(calls).toHaveLength(0);
  });
});

describe("subtitles frame stage", () => {
  const frame = (document: EditorDocument, frameTime: number) => {
    const { ctx, calls } = fakeContext();
    subtitlesStage.run({ ctx, document, frameTime, canvasWidth: 1280, canvasHeight: 720 });
    return calls;
  };
  const cue = (
    id: string,
    start: number,
    end: number,
    text: string,
    style?: Record<string, unknown>,
  ) => ({ id, start, end, text, ...(style ? { style } : {}) });

  test("draws only the cues showing at the frame time (end exclusive)", () => {
    const document = documentStub({
      subtitles: [cue("a", 1, 2, "first"), cue("b", 2, 3, "second")],
    });
    expect(of(frame(document, 0.5), "fillText")).toHaveLength(0);
    expect(of(frame(document, 1), "fillText").map((call) => call.args[0])).toEqual(["first"]);
    expect(of(frame(document, 2), "fillText").map((call) => call.args[0])).toEqual(["second"]);
    expect(of(frame(document, 3), "fillText")).toHaveLength(0);
    expect(of(frame(documentStub(), 1), "fillText")).toHaveLength(0);
  });

  test("default look is a boxed white line near the bottom; document and cue styles layer on top", () => {
    const plain = frame(documentStub({ subtitles: [cue("a", 0, 5, "Hello")] }), 1);
    const text = of(plain, "fillText")[0]!;
    expect(text.props.fillStyle).toBe("#ffffff");
    expect(String(text.props.font)).toContain("44px");
    expect(of(plain, "fill")[0]!.props.globalAlpha).toBeCloseTo(0.6, 6);
    const styled = frame(
      documentStub({
        subtitleStyle: { color: "#ffee00", fontSize: 60 },
        subtitles: [
          cue("a", 0, 5, "Hello"),
          cue("b", 0, 5, "Top", { position: "top", color: "#00ff00" }),
        ],
      }),
      1,
    );
    const texts = of(styled, "fillText");
    expect(texts[0]!.props.fillStyle).toBe("#ffee00");
    expect(String(texts[0]!.props.font)).toContain("60px");
    expect(texts[1]!.props.fillStyle).toBe("#00ff00");
    expect(texts[1]!.args[2] as number).toBeLessThan(texts[0]!.args[2] as number);
  });

  test("overlapping cues at the same position are stacked instead of drawn on top of each other", () => {
    const calls = frame(
      documentStub({ subtitles: [cue("a", 0, 5, "one"), cue("b", 1, 5, "two")] }),
      2,
    );
    const [first, second] = of(calls, "fillText");
    expect(second!.args[2] as number).toBeLessThan(first!.args[2] as number);
    // Each box starts with a moveTo at its top edge; the second box sits wholly above the first.
    const tops = of(calls, "moveTo").map((call) => call.args[1] as number);
    expect(tops).toHaveLength(2);
    expect(tops[1]! + 44 * 1.2 + 2 * 0.3 * 44).toBeLessThanOrEqual(tops[0]! + 0.001);
  });

  test("cue animations run relative to the cue start", () => {
    const style = { boxOpacity: 0, animation: { preset: "fade", duration: 2 } };
    const document = documentStub({ subtitles: [cue("a", 10, 20, "Fade", style)] });
    expect(of(frame(document, 11), "fillText")[0]!.props.globalAlpha).toBeCloseTo(0.5, 6);
    expect(of(frame(document, 15), "fillText")[0]!.props.globalAlpha).toBe(1);
  });

  test("multi-line cues draw each line and uppercase style applies", () => {
    const calls = frame(
      documentStub({
        subtitleStyle: { uppercase: true },
        subtitles: [cue("a", 0, 5, "line one\nline two")],
      }),
      1,
    );
    expect(of(calls, "fillText").map((call) => call.args[0])).toEqual(["LINE ONE", "LINE TWO"]);
  });
});
