import { describe, expect, it } from "vitest";
import type { EditorDocument, VideoAsset, VideoClip } from "../../shared/editor";
import type { DomCanvas, DomCanvasContext, DomImage, DomVideo } from "../dom";
import { CLIP_STAGES, FRAME_STAGES, createFrameState, runClipStages } from "./index";
import type { RenderStage, RenderStageInput } from "./types";

interface Call {
  name: string;
  args: unknown[];
  alpha: number;
}

function fakeContext(): { ctx: DomCanvasContext; calls: Call[] } {
  const calls: Call[] = [];
  const props: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(
    {},
    {
      get(_target, key: string) {
        if (key === "measureText") return (text: string) => ({ width: text.length * 10 });
        if (key in props) return props[key];
        return (...args: unknown[]) => {
          calls.push({ name: key, args, alpha: props.globalAlpha as number });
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

const documentStub = {
  width: 1280,
  height: 720,
  background: "#000000",
  assets: [],
  tracks: [],
  clips: [],
} as unknown as EditorDocument;

function asset(kind: VideoAsset["kind"]): VideoAsset {
  return {
    id: "a1",
    kind,
    name: "a",
    mime: "x/y",
    bytes: 1,
    duration: 10,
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
    opacity: 0.5,
    volume: 1,
    muted: false,
    ...overrides,
  } as VideoClip;
}

function build(options: {
  clip: VideoClip;
  asset: VideoAsset | null;
  element: DomVideo | DomImage | null;
  playing?: boolean;
  seek?: (time: number) => Promise<boolean>;
  frameTime?: number;
}) {
  const { ctx, calls } = fakeContext();
  const seeks: number[] = [];
  const canvasWidth = 1280;
  const canvasHeight = 720;
  const frameTime = options.frameTime ?? 3;
  const input: RenderStageInput = {
    ctx,
    clip: options.clip,
    document: documentStub,
    frameTime,
    element: options.element,
    asset: options.asset,
    sourceWidth: options.element ? 640 : 0,
    sourceHeight: options.element ? 480 : 0,
    canvasWidth,
    canvasHeight,
    playing: options.playing ?? false,
    state: createFrameState({
      clip: options.clip,
      frameTime,
      canvasWidth,
      canvasHeight,
      sourceWidth: options.element ? 640 : 0,
      sourceHeight: options.element ? 480 : 0,
    }),
    seek: async (time) => {
      seeks.push(time);
      return options.seek ? options.seek(time) : true;
    },
    scratch: () => {
      throw new Error("scratch not expected");
    },
  };
  return { input, calls, seeks };
}

// The pre-pipeline implementation, kept here as the reference for the contain rect.
function oldContained(sw: number, sh: number, width: number, height: number) {
  const safeWidth = sw || width;
  const safeHeight = sh || height;
  const scale = Math.min(width / safeWidth, height / safeHeight);
  const dw = safeWidth * scale;
  const dh = safeHeight * scale;
  return [0, 0, safeWidth, safeHeight, (width - dw) / 2, (height - dh) / 2, dw, dh];
}

const video = {} as DomVideo;
const image = {} as DomImage;

describe("render stage registry", () => {
  it("lists clip stages in the documented order", () => {
    expect(CLIP_STAGES.map((stage) => stage.id)).toEqual([
      "speed",
      "keyframes",
      "transform",
      "filters",
      "color",
      "composite",
      "transition",
      "draw",
      "text",
      "shapes",
      "finish",
    ]);
    expect(FRAME_STAGES.map((stage) => stage.id)).toEqual(["subtitles"]);
  });
});

describe("runClipStages", () => {
  it("runs in order, awaits each, and stops once a stage sets skip", async () => {
    const order: string[] = [];
    const stages: RenderStage[] = [
      {
        id: "one",
        async run() {
          await Promise.resolve();
          order.push("one");
        },
      },
      {
        id: "two",
        run(input) {
          order.push("two");
          input.state.skip = true;
        },
      },
      { id: "three", run: () => void order.push("three") },
    ];
    const { input } = build({ clip: mediaClip(), asset: asset("video"), element: video });
    await runClipStages(stages, input);
    expect(order).toEqual(["one", "two"]);
  });
});

describe("clip drawing", () => {
  it("draws a 4:3 video contained on a 16:9 canvas with clip opacity", async () => {
    const { input, calls, seeks } = build({
      clip: mediaClip(),
      asset: asset("video"),
      element: video,
    });
    await runClipStages(CLIP_STAGES, input);
    const draws = calls.filter((call) => call.name === "drawImage");
    expect(draws).toHaveLength(1);
    expect(draws[0]!.args).toEqual([video, ...oldContained(640, 480, 1280, 720)]);
    expect(draws[0]!.args.slice(5)).toEqual([160, 0, 960, 720]);
    expect(draws[0]!.alpha).toBe(0.5);
    expect(seeks).toEqual([2]); // inPoint 1 + (frameTime 3 - start 2)
    expect(calls.map((call) => call.name)).toEqual(["save", "drawImage", "restore"]);
  });

  it("draws images without seeking", async () => {
    const { input, calls, seeks } = build({
      clip: mediaClip(),
      asset: { ...asset("image"), id: "a1" },
      element: image,
    });
    await runClipStages(CLIP_STAGES, input);
    expect(seeks).toEqual([]);
    expect(calls.filter((call) => call.name === "drawImage")).toHaveLength(1);
  });

  it("does not seek while playing", async () => {
    const { input, calls, seeks } = build({
      clip: mediaClip(),
      asset: asset("video"),
      element: video,
      playing: true,
    });
    await runClipStages(CLIP_STAGES, input);
    expect(seeks).toEqual([]);
    expect(calls.filter((call) => call.name === "drawImage")).toHaveLength(1);
  });

  it("skips the clip when the seek fails", async () => {
    const { input, calls } = build({
      clip: mediaClip(),
      asset: asset("video"),
      element: video,
      seek: async () => false,
    });
    await runClipStages(CLIP_STAGES, input);
    expect(input.state.skip).toBe(true);
    expect(calls).toEqual([]);
  });

  it("draws nothing for an audio asset", async () => {
    const { input, calls, seeks } = build({
      clip: mediaClip(),
      asset: asset("audio"),
      element: video,
    });
    await runClipStages(CLIP_STAGES, input);
    expect(calls).toEqual([]);
    expect(seeks).toEqual([]);
  });

  it("draws a title background box before its text", async () => {
    const clip = {
      id: "t",
      kind: "title",
      trackId: "t2",
      start: 0,
      duration: 4,
      inPoint: 0,
      opacity: 0.8,
      volume: 0,
      muted: true,
      title: {
        text: "Hello world",
        fontSize: 48,
        color: "#ffffff",
        background: "#000000",
        position: "bottom",
      },
    } as VideoClip;
    const { input, calls, seeks } = build({ clip, asset: null, element: null, frameTime: 1 });
    await runClipStages(CLIP_STAGES, input);
    const names = calls.map((call) => call.name);
    expect(names.indexOf("fillRect")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("fillText")).toBeGreaterThan(names.indexOf("fillRect"));
    expect(calls.find((call) => call.name === "fillRect")!.alpha).toBeCloseTo(0.8 * 0.72);
    expect(calls.find((call) => call.name === "fillText")!.alpha).toBe(0.8);
    expect(calls.some((call) => call.name === "drawImage")).toBe(false);
    expect(seeks).toEqual([]);
  });

  it("ignores shape and adjustment clips today", async () => {
    for (const kind of ["shape", "adjustment"]) {
      const clip = {
        id: "s",
        kind,
        trackId: "t2",
        start: 0,
        duration: 4,
        inPoint: 0,
        opacity: 1,
        volume: 0,
        muted: true,
      } as unknown as VideoClip;
      const { input, calls } = build({ clip, asset: null, element: null, frameTime: 1 });
      await runClipStages(CLIP_STAGES, input);
      expect(calls).toEqual([]);
    }
  });

  it("routes pixel effects through a scratch canvas", async () => {
    const scratchCalls = fakeContext();
    const scratchCanvas = {
      width: 0,
      height: 0,
      getContext: () => scratchCalls.ctx,
    } as unknown as DomCanvas;
    const { input, calls } = build({ clip: mediaClip(), asset: asset("image"), element: image });
    input.scratch = () => scratchCanvas;
    const applied: string[] = [];
    input.state.effects.push({ id: "probe", apply: () => void applied.push("probe") });
    await runClipStages(CLIP_STAGES, input);
    expect(applied).toEqual(["probe"]);
    expect(scratchCalls.calls.map((call) => call.name)).toEqual(["clearRect", "drawImage"]);
    expect(calls.filter((call) => call.name === "drawImage")[0]!.args[0]).toBe(scratchCanvas);
  });
});
