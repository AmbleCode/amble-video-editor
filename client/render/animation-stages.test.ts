import { describe, expect, it } from "vitest";
import type { EditorDocument, VideoAsset, VideoClip } from "../../shared/editor";
import type { TransitionSpec } from "../../shared/features/transition";
import type { DomCanvas, DomCanvasContext, DomImage, DomVideo } from "../dom";
import { CLIP_STAGES, animated, createFrameState, runClipStages } from "./index";
import { keyframesStage } from "./keyframes";
import { speedStage } from "./speed";
import { transitionStage } from "./transition";
import type { RenderStageInput } from "./types";

interface Call {
  name: string;
  args: unknown[];
  alpha: number;
  composite: string;
}

function fakeContext(): { ctx: DomCanvasContext; calls: Call[] } {
  const calls: Call[] = [];
  const props: Record<string, unknown> = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
  };
  const ctx = new Proxy(
    {},
    {
      get(_target, key: string) {
        if (key === "measureText") return (text: string) => ({ width: text.length * 10 });
        if (key in props) return props[key];
        return (...args: unknown[]) => {
          calls.push({
            name: key,
            args,
            alpha: props.globalAlpha as number,
            composite: props.globalCompositeOperation as string,
          });
        };
      },
      set(_target, key: string, value) {
        props[key] = value;
        return true;
      },
    },
  ) as DomCanvasContext;
  return { ctx, calls };
}

function asset(kind: VideoAsset["kind"] = "video", duration: number | null = 10): VideoAsset {
  return {
    id: "a1",
    kind,
    name: "a",
    mime: "x/y",
    bytes: 1,
    duration,
    width: 640,
    height: 480,
    missing: false,
    source: { kind: "store", key: "k" },
  };
}

function mediaClip(overrides: Record<string, unknown> = {}): VideoClip {
  return {
    id: "c1",
    kind: "media",
    trackId: "t1",
    assetId: "a1",
    start: 2,
    duration: 5,
    inPoint: 1,
    opacity: 1,
    volume: 1,
    muted: false,
    ...overrides,
  } as VideoClip;
}

function documentWith(clips: VideoClip[]): EditorDocument {
  return {
    width: 1280,
    height: 720,
    background: "#000000",
    assets: [asset()],
    tracks: [],
    clips,
  } as unknown as EditorDocument;
}

function build(options: {
  clip: VideoClip;
  frameTime: number;
  document?: EditorDocument;
  asset?: VideoAsset | null;
  playing?: boolean;
  tail?: { spec: TransitionSpec; duration: number };
  scratchCalls?: Call[];
}) {
  const { ctx, calls } = fakeContext();
  const scratch = fakeContext();
  const seeks: number[] = [];
  const element = {} as DomVideo | DomImage;
  const resolved = options.asset === undefined ? asset() : options.asset;
  const input: RenderStageInput = {
    ctx,
    clip: options.clip,
    document: options.document ?? documentWith([options.clip]),
    frameTime: options.frameTime,
    element,
    asset: resolved,
    sourceWidth: 640,
    sourceHeight: 480,
    canvasWidth: 1280,
    canvasHeight: 720,
    playing: options.playing ?? false,
    ...(options.tail ? { tail: options.tail } : {}),
    state: createFrameState({
      clip: options.clip,
      frameTime: options.frameTime,
      canvasWidth: 1280,
      canvasHeight: 720,
      sourceWidth: 640,
      sourceHeight: 480,
    }),
    seek: async (time) => {
      seeks.push(time);
      return true;
    },
    scratch: () =>
      ({
        width: 4096,
        height: 4096,
        getContext: () => scratch.ctx,
      }) as unknown as DomCanvas,
  };
  return { input, calls, seeks, scratch };
}

describe("keyframes stage", () => {
  it("evaluates every track at the clip time and publishes the values", async () => {
    const clip = mediaClip({
      keyframes: {
        "transform.x": [
          { t: 0, value: 0, easing: "linear" },
          { t: 4, value: 1, easing: "linear" },
        ],
        "filters.blur": [{ t: 0, value: 12, easing: "linear" }],
      },
    });
    const { input } = build({ clip, frameTime: 4 }); // clipTime 2
    await keyframesStage.run(input);
    expect(animated(input.state, "transform.x", 99)).toBeCloseTo(0.5, 9);
    expect(animated(input.state, "filters.blur", 0)).toBe(12);
    expect(animated(input.state, "transform.y", 0.25)).toBe(0.25); // not animated: static fallback
  });

  it("folds animated opacity into alpha and clamps wild values", async () => {
    const clip = mediaClip({
      opacity: 1,
      keyframes: {
        opacity: [
          { t: 0, value: 0, easing: "linear" },
          { t: 2, value: 1, easing: "linear" },
        ],
        "transform.scale": [{ t: 0, value: 9999, easing: "linear" }],
      },
    });
    const { input } = build({ clip, frameTime: 2.5 }); // clipTime 0.5
    await keyframesStage.run(input);
    expect(input.state.alpha).toBeCloseTo(0.25, 9);
    expect(animated(input.state, "transform.scale", 1)).toBe(20); // range max
  });

  it("holds the last value past the clip end (transition tails)", async () => {
    const clip = mediaClip({
      keyframes: {
        opacity: [
          { t: 0, value: 0.2, easing: "linear" },
          { t: 1, value: 0.8, easing: "linear" },
        ],
      },
    });
    const { input } = build({ clip, frameTime: 9 });
    await keyframesStage.run(input);
    expect(input.state.alpha).toBe(0.8);
  });

  it("does nothing for clips without keyframes", async () => {
    const { input } = build({ clip: mediaClip(), frameTime: 3 });
    await keyframesStage.run(input);
    expect(input.state.animated).toEqual({});
    expect(input.state.alpha).toBe(1);
  });
});

describe("speed stage", () => {
  it("maps timeline to source time at the clip speed and seeks while paused", async () => {
    const { input, seeks } = build({ clip: mediaClip({ speed: 2, duration: 2.5 }), frameTime: 3 }); // clipTime 1
    await speedStage.run(input);
    expect(input.state.sourceTime).toBe(3); // 1 + 1 * 2
    expect(seeks).toEqual([3]);
  });

  it("does not seek during forward playback", async () => {
    const { input, seeks } = build({
      clip: mediaClip({ speed: 0.5 }),
      frameTime: 4,
      playing: true,
    });
    await speedStage.run(input);
    expect(input.state.sourceTime).toBe(2); // 1 + 2 * 0.5
    expect(seeks).toEqual([]);
  });

  it("plays reversed clips backwards and seeks every frame, even while playing", async () => {
    const clip = mediaClip({ reverse: true, duration: 4, inPoint: 2 });
    const first = build({ clip, frameTime: 2, playing: true });
    await speedStage.run(first.input);
    expect(first.input.state.sourceTime).toBe(6); // end of the range
    expect(first.seeks).toEqual([6]);
    const later = build({ clip, frameTime: 3.5, playing: true });
    await speedStage.run(later.input);
    expect(later.input.state.sourceTime).toBe(4.5);
    const sped = build({
      clip: mediaClip({ reverse: true, speed: 2, duration: 3, inPoint: 1 }),
      frameTime: 3,
    });
    await speedStage.run(sped.input);
    expect(sped.input.state.sourceTime).toBe(5); // 1 + 6 - 1 * 2
  });

  it("clamps past the end of the asset so a transition tail freezes instead of failing", async () => {
    const { input } = build({ clip: mediaClip({ inPoint: 4, duration: 5 }), frameTime: 12 });
    await speedStage.run(input);
    expect(input.state.sourceTime).toBeLessThan(10);
    expect(input.state.sourceTime).toBeGreaterThan(9.9);
  });

  it("skips the frame when the seek fails and ignores images and overlays", async () => {
    const failing = build({ clip: mediaClip(), frameTime: 3 });
    failing.input.seek = async () => false;
    await speedStage.run(failing.input);
    expect(failing.input.state.skip).toBe(true);
    const image = build({
      clip: mediaClip({ speed: 2 }),
      frameTime: 3,
      asset: asset("image", null),
    });
    await speedStage.run(image.input);
    expect(image.seeks).toEqual([]);
    expect(image.input.state.sourceTime).toBe(3);
  });
});

describe("transition stage", () => {
  const spec = (type: string, duration = 1, easing = "linear") =>
    ({ type, duration, easing }) as TransitionSpec;

  it("crossfade multiplies alpha by progress inside the window and is idle outside", async () => {
    const clip = mediaClip({ transition: { in: spec("fade") } });
    const mid = build({ clip, frameTime: 2.25 });
    await transitionStage.run(mid.input);
    expect(mid.input.state.alpha).toBeCloseTo(0.25, 9);
    const after = build({ clip, frameTime: 3.5 });
    await transitionStage.run(after.input);
    expect(after.input.state.alpha).toBe(1);
    expect(after.input.state.effects).toEqual([]);
  });

  it("skips drawing entirely at progress zero", async () => {
    const clip = mediaClip({ transition: { in: spec("fade") } });
    const { input } = build({ clip, frameTime: 2 });
    await transitionStage.run(input);
    expect(input.state.skip).toBe(true);
  });

  it("out transitions run over the end of the clip", async () => {
    const clip = mediaClip({ transition: { out: spec("fade", 2) } });
    const { input } = build({ clip, frameTime: 6 }); // clipTime 4 of 5, one second into the last two
    await transitionStage.run(input);
    expect(input.state.alpha).toBeCloseTo(0.5, 9);
  });

  it("slides move the placed rectangle and its anchor", async () => {
    const clip = mediaClip({ transition: { in: spec("slide-left") } });
    const { input } = build({ clip, frameTime: 2.5 });
    const before = {
      ...createFrameState({
        clip,
        frameTime: 2.5,
        canvasWidth: 1280,
        canvasHeight: 720,
        sourceWidth: 640,
        sourceHeight: 480,
      }).dest,
    };
    await CLIP_STAGES[2]!.run(input); // transform stage places the clip
    const placed = { ...input.state.dest };
    await transitionStage.run(input);
    expect(input.state.dest.x).toBeCloseTo(placed.x + 0.5 * 1280, 6);
    expect(input.state.dest.y).toBe(placed.y);
    expect(input.state.dest.w).toBe(placed.w);
    expect(input.state.anchor.x).toBeCloseTo(placed.x + placed.w / 2 + 640, 6);
    expect(before.w).toBe(1280);
  });

  it("zoom scales the destination about its centre", async () => {
    const clip = mediaClip({ transition: { in: spec("zoom-in") } });
    const { input } = build({ clip, frameTime: 2.5 });
    await CLIP_STAGES[2]!.run(input);
    const placed = { ...input.state.dest };
    await transitionStage.run(input);
    expect(input.state.dest.w).toBeCloseTo(placed.w * 0.65, 6);
    expect(input.state.dest.x + input.state.dest.w / 2).toBeCloseTo(placed.x + placed.w / 2, 6);
    expect(input.state.alpha).toBeCloseTo(0.5, 9);
  });

  it("wipes and iris become pixel effects that mask with destination-in", async () => {
    for (const type of ["wipe-right", "iris"]) {
      const clip = mediaClip({ transition: { in: spec(type) } });
      const { input, scratch } = build({ clip, frameTime: 2.5 });
      await transitionStage.run(input);
      expect(input.state.effects).toHaveLength(1);
      input.state.effects[0]!.apply(scratch.ctx, 200, 100);
      const ops = scratch.calls.map((call) => call.name);
      expect(ops).toContain(type === "iris" ? "arc" : "fillRect");
      const masked = scratch.calls.find(
        (call) => call.name === (type === "iris" ? "fill" : "fillRect"),
      );
      expect(masked!.composite).toBe("destination-in");
      if (type === "wipe-right") expect(masked!.args).toEqual([0, 0, 100, 100]); // visible 0..0.5
    }
  });

  it("dissolve punches fixed holes whose count shrinks as progress grows", async () => {
    const holes = async (frameTime: number) => {
      const clip = mediaClip({ transition: { in: spec("dissolve") } });
      const { input, scratch } = build({ clip, frameTime });
      await transitionStage.run(input);
      input.state.effects[0]!.apply(scratch.ctx, 320, 180);
      return scratch.calls.filter(
        (call) => call.name === "fillRect" && call.composite === "destination-out",
      ).length;
    };
    const early = await holes(2.2);
    const late = await holes(2.8);
    expect(early).toBeGreaterThan(late);
    expect(late).toBeGreaterThan(0);
    expect(await holes(2.2)).toBe(early); // deterministic
  });

  it("dip tints the clip with source-atop", async () => {
    const clip = mediaClip({ transition: { in: spec("dip-white") } });
    const { input, scratch } = build({ clip, frameTime: 2.25 });
    await transitionStage.run(input); // edge mode: alpha = p, tint = 1 - p
    expect(input.state.alpha).toBeCloseTo(0.25, 9);
    input.state.effects[0]!.apply(scratch.ctx, 10, 10);
    const fill = scratch.calls.find((call) => call.name === "fillRect")!;
    expect(fill.composite).toBe("source-atop");
    expect(fill.alpha).toBeCloseTo(0.75, 9);
  });

  it("the outgoing tail of a cut leaves with push, tints with dip and ignores crossfade", async () => {
    const outgoing = mediaClip({ id: "c0", start: 0, duration: 2 });
    const tail = (type: string) => ({ spec: spec(type, 1), duration: 1 });
    const fade = build({ clip: outgoing, frameTime: 2.5, tail: tail("fade") });
    await transitionStage.run(fade.input);
    expect(fade.input.state.alpha).toBe(1);
    expect(fade.input.state.skip).toBe(false);
    const push = build({ clip: outgoing, frameTime: 2.5, tail: tail("push-left") });
    await CLIP_STAGES[2]!.run(push.input);
    const placed = push.input.state.dest.x;
    await transitionStage.run(push.input);
    expect(push.input.state.dest.x).toBeCloseTo(placed - 0.5 * 1280, 6);
    const dip = build({ clip: outgoing, frameTime: 2.25, tail: tail("dip-black") });
    await transitionStage.run(dip.input);
    expect(dip.input.state.effects).toHaveLength(1);
  });

  it("an incoming dip hides the clip for the first half when a clip precedes it", async () => {
    const outgoing = mediaClip({ id: "c0", start: 0, duration: 2, inPoint: 0 });
    const incoming = mediaClip({
      id: "c1",
      start: 2,
      duration: 4,
      inPoint: 5,
      transition: { in: spec("dip-black", 1) },
    });
    const document = documentWith([outgoing, incoming]);
    const early = build({ clip: incoming, frameTime: 2.25, document });
    await transitionStage.run(early.input);
    expect(early.input.state.skip).toBe(true);
    const late = build({ clip: incoming, frameTime: 2.75, document });
    await transitionStage.run(late.input);
    expect(late.input.state.skip).toBe(false);
    expect(late.input.state.effects).toHaveLength(1);
  });

  it("titles only take the opacity part of a transition", async () => {
    const title = {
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
        text: "Hi",
        fontSize: 40,
        color: "#ffffff",
        background: "#000000",
        position: "bottom",
      },
      transition: { in: spec("wipe-left", 1) },
    } as unknown as VideoClip;
    const { input } = build({ clip: title, frameTime: 0.5, asset: null });
    await transitionStage.run(input);
    expect(input.state.alpha).toBeCloseTo(0.5, 9);
    expect(input.state.effects).toEqual([]);
  });
});

describe("the whole stage list with animation", () => {
  it("draws a keyframed, sped-up media clip with the animated alpha and the mapped source time", async () => {
    const clip = mediaClip({
      speed: 2,
      duration: 2.5,
      opacity: 1,
      keyframes: {
        opacity: [
          { t: 0, value: 0, easing: "linear" },
          { t: 2, value: 1, easing: "linear" },
        ],
      },
    });
    const { input, calls, seeks } = build({ clip, frameTime: 3 }); // clipTime 1
    await runClipStages(CLIP_STAGES, input);
    expect(seeks).toEqual([3]);
    const draw = calls.find((call) => call.name === "drawImage")!;
    expect(draw.alpha).toBeCloseTo(0.5, 9);
  });

  it("runs the mask effect through the draw stage's scratch path", async () => {
    const clip = mediaClip({
      transition: { in: { type: "wipe-left", duration: 1, easing: "linear" } },
    });
    const { input, calls, scratch } = build({ clip, frameTime: 2.5 });
    await runClipStages(CLIP_STAGES, input);
    expect(scratch.calls.some((call) => call.name === "drawImage")).toBe(true);
    expect(
      scratch.calls.some((call) => call.name === "fillRect" && call.composite === "destination-in"),
    ).toBe(true);
    expect(calls.filter((call) => call.name === "drawImage")).toHaveLength(1);
  });
});
