import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  type EditorDocument,
  type EditorOperation,
  type MediaClip,
  type VideoAsset,
} from "../../shared/editor";
import type {
  BrowserWindow,
  DomAudioBuffer,
  DomAudioContext,
  DomAudioNode,
  DomAudioParam,
  DomVideo,
} from "../dom";
import { prepareExportAudio } from "./export-audio";
import { curveValueAt } from "./curve";
import { AUDIO_STAGES, buildAudioChain, planClipAudio, type AudioStage } from "./graph";
import {
  renderOfflineMix,
  selectMixClips,
  estimateMixBytes,
  OFFLINE_MEMORY_BUDGET,
} from "./offline";
import { PreviewAudio } from "./preview";
import { reverbMixGains } from "./reverb";

// ---- A recording fake of the Web Audio surface the stages use -----------------------------

class FakeParam implements DomAudioParam {
  value = 0;
  events: Array<[string, number, number]> = [];
  setValueAtTime(value: number, time: number) {
    this.events.push(["set", value, time]);
    return this;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push(["ramp", value, time]);
    return this;
  }
  cancelScheduledValues(time: number) {
    this.events.push(["cancel", 0, time]);
    return this;
  }
  setTargetAtTime() {
    return this;
  }
}

class FakeNode implements DomAudioNode {
  targets: FakeNode[] = [];
  props: Record<string, unknown> = {};
  params: Record<string, FakeParam> = {};
  disconnected = 0;
  constructor(
    public kind: string,
    params: string[] = [],
  ) {
    for (const name of params) this.params[name] = new FakeParam();
  }
  connect(target: DomAudioNode) {
    this.targets.push(target as FakeNode);
  }
  disconnect() {
    this.targets = [];
    this.disconnected += 1;
  }
  param(name: string) {
    return this.params[name]!;
  }
}

function nodeProxy(node: FakeNode): FakeNode & Record<string, unknown> {
  return new Proxy(node, {
    get(target, key: string) {
      if (key in target.params) return target.params[key];
      if (key in target) return (target as unknown as Record<string, unknown>)[key];
      return target.props[key];
    },
    set(target, key: string, value) {
      if (key in target) (target as unknown as Record<string, unknown>)[key] = value;
      else target.props[key] = value;
      return true;
    },
  }) as FakeNode & Record<string, unknown>;
}

class FakeContext {
  currentTime = 0;
  sampleRate = 48_000;
  state = "running";
  nodes: FakeNode[] = [];
  destination = new FakeNode("destination");
  sources: FakeNode[] = [];
  closed = false;
  make(kind: string, params: string[] = []) {
    const node = nodeProxy(new FakeNode(kind, params));
    this.nodes.push(node);
    return node;
  }
  createGain() {
    return this.make("gain", ["gain"]);
  }
  createBiquadFilter() {
    return this.make("biquad", ["frequency", "Q", "gain"]);
  }
  createDynamicsCompressor() {
    return this.make("compressor", ["threshold", "knee", "ratio", "attack", "release"]);
  }
  createStereoPanner() {
    return this.make("panner", ["pan"]);
  }
  createConvolver() {
    return this.make("convolver");
  }
  createDelay() {
    return this.make("delay", ["delayTime"]);
  }
  createAnalyser() {
    return this.make("analyser");
  }
  createMediaElementSource() {
    return this.make("element");
  }
  createMediaStreamDestination() {
    const node = this.make("streamDestination");
    (node as unknown as { stream: unknown }).stream = {
      tracks: [] as unknown[],
      getAudioTracks() {
        return [{ kind: "audio", stop() {} }];
      },
    };
    return node;
  }
  createBufferSource() {
    const node = this.make("bufferSource", ["playbackRate"]);
    node.props.starts = [] as number[][];
    node.props.stops = [] as number[];
    node.props.start = (...args: number[]) => (node.props.starts as number[][]).push(args);
    node.props.stop = (...args: number[]) => (node.props.stops as number[]).push(args[0]!);
    this.sources.push(node);
    return node;
  }
  createBuffer(channels: number, length: number, sampleRate: number): DomAudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (c: number) => data[c]!,
    };
  }
  async decodeAudioData(): Promise<DomAudioBuffer> {
    throw new Error("not in this fake");
  }
  async resume() {
    this.state = "running";
  }
  async close() {
    this.closed = true;
  }
}

const asContext = (context: FakeContext) => context as unknown as DomAudioContext;
const kinds = (context: FakeContext) => context.nodes.map((node) => node.kind);

// ---- Documents ----------------------------------------------------------------------------

const NOW = "2026-11-02T00:00:00.000Z";
let idCounter = 0;
const ctx = () => ({ now: NOW, actor: "manual" as const, id: () => `n${++idCounter}` });
function asset(id: string, kind: "video" | "audio" | "image", duration = 60): VideoAsset {
  return {
    id,
    kind,
    name: id,
    mime: kind === "audio" ? "audio/mpeg" : "video/mp4",
    bytes: 10,
    duration: kind === "image" ? null : duration,
    width: kind === "audio" ? null : 100,
    height: kind === "audio" ? null : 100,
    missing: false,
    source: { kind: "store", key: `assets/${id}` },
  };
}
function documentWith(ops: unknown[] = []): EditorDocument {
  let document: EditorDocument = {
    ...defaultEditorDocument(NOW),
    assets: [asset("voice", "video"), asset("music", "audio")],
  };
  idCounter = 0;
  const steps = [
    { type: "add_clip", trackId: "V1", assetId: "voice", start: 4, duration: 6 },
    { type: "add_clip", trackId: "A1", assetId: "music", start: 0, duration: 20 },
    ...ops,
  ];
  for (const step of steps)
    document = applyEditorOperation(document, step as EditorOperation, ctx()).document;
  return document;
}
const media = (document: EditorDocument, assetId: string) =>
  document.clips.find((clip) => clip.kind === "media" && clip.assetId === assetId) as MediaClip;
const _musicId = (document: EditorDocument) => media(document, "music").id;
const _voiceId = (document: EditorDocument) => media(document, "voice").id;

// ---- Tests --------------------------------------------------------------------------------

describe("audio stage list", () => {
  test("is ordered gain, fade, pan, eq, compressor, reverb, delay, duck", () => {
    expect(AUDIO_STAGES.map((stage) => stage.id)).toEqual([
      "gain",
      "fade",
      "pan",
      "eq",
      "compressor",
      "reverb",
      "delay",
      "duck",
    ]);
  });

  test("connects source straight to destination when no stage has anything to do", () => {
    const context = new FakeContext();
    const source = context.make("source");
    const document = documentWith();
    const tail = buildAudioChain({
      context: asContext(context),
      source,
      destination: context.destination,
      document,
      assetId: "music",
    });
    expect(tail).toBe(source);
    expect(source.targets).toEqual([context.destination]);
    expect(kinds(context)).toEqual(["source"]);
  });

  test("folds stages in order and connects the tail to the destination", () => {
    const context = new FakeContext();
    const source = context.make("source");
    const seen: string[] = [];
    const stage = (id: string, insert: boolean): AudioStage => ({
      id,
      build({ upstream }) {
        seen.push(id);
        if (!insert) return upstream;
        const node = context.make(id);
        upstream.connect(node);
        return node;
      },
    });
    const tail = buildAudioChain({
      context: asContext(context),
      source,
      destination: context.destination,
      document: documentWith(),
      assetId: "none",
      stages: [stage("first", true), stage("skipped", false), stage("second", true)],
    });
    expect(seen).toEqual(["first", "skipped", "second"]);
    expect((tail as FakeNode).kind).toBe("second");
    expect(source.targets[0]!.kind).toBe("first");
    expect((tail as FakeNode).targets).toEqual([context.destination]);
  });
});

describe("clip audio plan", () => {
  test("a neutral clip has an empty plan", () => {
    const document = documentWith();
    expect(planClipAudio(document, media(document, "music")).specs).toEqual({});
    expect(planClipAudio(document, undefined).specs).toEqual({});
  });

  test("volume above 1 is a real gain spec; muted clips and tracks plan silence", () => {
    let document = documentWith([{ type: "set_clip", clipId: "n2", volume: 1.75 }]);
    expect(planClipAudio(document, media(document, "music")).specs.gain).toEqual({
      stage: "gain",
      gain: 1.75,
    });
    document = applyEditorOperation(
      document,
      { type: "set_clip", clipId: "n2", muted: true },
      ctx(),
    ).document;
    expect(planClipAudio(document, media(document, "music")).specs.gain).toEqual({
      stage: "gain",
      gain: 0,
    });
    document = applyEditorOperation(
      document,
      { type: "set_clip", clipId: "n2", muted: false },
      ctx(),
    ).document;
    document = applyEditorOperation(
      document,
      { type: "set_track", trackId: "A1", muted: true },
      ctx(),
    ).document;
    expect(planClipAudio(document, media(document, "music")).specs.gain).toEqual({
      stage: "gain",
      gain: 0,
    });
  });

  test("solo: while one track is soloed the others plan silence", () => {
    let document = documentWith();
    document = {
      ...document,
      tracks: document.tracks.map((track) =>
        track.id === "V1" ? { ...track, solo: true } : track,
      ),
    };
    expect(planClipAudio(document, media(document, "voice")).specs.gain).toBeUndefined();
    expect(planClipAudio(document, media(document, "music")).specs.gain).toEqual({
      stage: "gain",
      gain: 0,
    });
    // Muted wins even when soloed.
    document = {
      ...document,
      tracks: document.tracks.map((track) =>
        track.id === "V1" ? { ...track, muted: true } : track,
      ),
    };
    expect(planClipAudio(document, media(document, "voice")).specs.gain).toEqual({
      stage: "gain",
      gain: 0,
    });
  });

  test("a full clip plans every stage with values from the document", () => {
    const document = documentWith([
      { type: "set_clip", clipId: "n2", volume: 2 },
      { type: "set_clip_fade", clipId: "n2", fadeIn: 1, fadeOut: 2 },
      {
        type: "set_clip_audio",
        clipId: "n2",
        pan: -0.5,
        eq: { low: 4, highMid: -3 },
        compressor: { ratio: 6, makeup: 6 },
        reverb: { mix: 0.4, decay: 2 },
        delay: { mix: 0.3, time: 0.4, feedback: 0.5 },
        duck: { enabled: true, amount: 0.5 },
      },
    ]);
    const plan = planClipAudio(document, media(document, "music"));
    expect(Object.keys(plan.specs)).toEqual([
      "gain",
      "fade",
      "pan",
      "eq",
      "compressor",
      "reverb",
      "delay",
      "duck",
    ]);
    expect(plan.specs.pan).toEqual({ stage: "pan", pan: -0.5 });
    expect(
      (plan.specs.eq as { bands: Array<{ id: string; type: string; gain: number }> }).bands.map(
        (b) => [b.id, b.type, b.gain],
      ),
    ).toEqual([
      ["low", "lowshelf", 4],
      ["highMid", "peaking", -3],
    ]);
    expect(plan.specs.compressor).toMatchObject({ ratio: 6, makeup: 6, threshold: -24 });
    expect(plan.specs.reverb).toEqual({ stage: "reverb", mix: 0.4, decay: 2 });
    expect(plan.specs.delay).toEqual({ stage: "delay", mix: 0.3, time: 0.4, feedback: 0.5 });
    expect(plan.key).toBe(planClipAudio(document, media(document, "music")).key);
  });

  test("captured mode (legacy export capture) leaves out gain, fade and duck", () => {
    const document = documentWith([
      { type: "set_clip", clipId: "n2", volume: 2 },
      { type: "set_clip_fade", clipId: "n2", fadeIn: 1 },
      { type: "set_clip_audio", clipId: "n2", pan: 0.3, duck: { enabled: true } },
    ]);
    const plan = planClipAudio(document, media(document, "music"), { captured: true });
    expect(Object.keys(plan.specs)).toEqual(["pan"]);
  });
});

describe("ducking plan from the timeline", () => {
  const withDuck = (ops: unknown[] = [], duck: Record<string, unknown> = {}) =>
    documentWith([
      {
        type: "set_clip_audio",
        clipId: "n2",
        duck: { enabled: true, amount: 0.5, attack: 0.5, release: 1, ...duck },
      },
      ...ops,
    ]);

  test("music dips for the voice clip's span and recovers, in timeline seconds", () => {
    const document = withDuck();
    const spec = planClipAudio(document, media(document, "music")).specs.duck as unknown as {
      curve: Array<{ time: number; value: number }>;
    };
    expect(spec.curve).toEqual([
      { time: 3.5, value: 1 },
      { time: 4, value: 0.5 },
      { time: 10, value: 0.5 },
      { time: 11, value: 1 },
    ]);
    expect(curveValueAt(spec.curve, 7)).toBe(0.5);
  });

  test("the voice only counts while its track is audible", () => {
    let document = withDuck([{ type: "set_track", trackId: "V1", muted: true }]);
    expect(planClipAudio(document, media(document, "music")).specs.duck).toBeUndefined();
    document = withDuck([{ type: "set_clip", clipId: "n1", muted: true }]);
    expect(planClipAudio(document, media(document, "music")).specs.duck).toBeUndefined();
  });

  test("sourceTrackId limits which track is the voice", () => {
    // A second clip on a different track plays 14-16; only V1 is the chosen voice.
    let document = documentWith([
      { type: "add_clip", trackId: "V1", assetId: "voice", start: 14, duration: 2, inPoint: 20 },
    ]);
    document = applyEditorOperation(
      document,
      {
        type: "set_clip_audio",
        clipId: "n2",
        duck: { enabled: true, sourceTrackId: "V1", attack: 0, release: 0 },
      },
      ctx(),
    ).document;
    const spec = planClipAudio(document, media(document, "music")).specs.duck as unknown as {
      curve: Array<{ time: number; value: number }>;
    };
    expect(spec.curve.filter((point) => point.value === 0.4).length).toBe(4);
    expect(spec.curve.map((p) => p.time).sort((a, b) => a - b)).toEqual([
      4, 4, 10, 10, 14, 14, 16, 16,
    ]);
    // A title track cannot be the voice.
    expect(() =>
      applyEditorOperation(
        document,
        { type: "set_clip_audio", clipId: "n2", duck: { sourceTrackId: "T1" } } as EditorOperation,
        ctx(),
      ),
    ).toThrow("VIDEO_EDITOR_AUDIO_DUCK_SOURCE");
  });

  test("voice clips outside the ducked clip's span are ignored and spans are clipped to it", () => {
    const document = withDuck([{ type: "trim_clip", clipId: "n2", inPoint: 0, duration: 7 }]);
    const spec = planClipAudio(document, media(document, "music")).specs.duck as unknown as {
      curve: Array<{ time: number; value: number }>;
    };
    // Music now ends at 7 s; the voice 4-10 is clipped to 4-7.
    expect(spec.curve.find((point) => point.value === 0.5 && point.time > 4)?.time).toBe(7);
  });

  test("clips that are themselves ducking do not duck each other", () => {
    let document = withDuck();
    document = applyEditorOperation(
      document,
      { type: "set_clip_audio", clipId: "n1", duck: { enabled: true } },
      ctx(),
    ).document;
    // The video clip now ducks too, so it is no longer an automatic voice for the music.
    expect(planClipAudio(document, media(document, "music")).specs.duck).toBeUndefined();
  });
});

describe("web audio wiring", () => {
  function fullDocument() {
    return documentWith([
      { type: "set_clip", clipId: "n2", volume: 2 },
      { type: "set_clip_fade", clipId: "n2", fadeIn: 1, fadeOut: 2 },
      {
        type: "set_clip_audio",
        clipId: "n2",
        pan: -0.5,
        eq: { low: 4, high: -3 },
        compressor: { ratio: 6, makeup: 6 },
        reverb: { mix: 0.4, decay: 2 },
        delay: { mix: 0.3, time: 0.4, feedback: 0.5 },
        duck: { enabled: true, amount: 0.5, attack: 0.5, release: 1 },
      },
    ]);
  }

  test("builds gain, fade, pan, EQ, compressor, reverb, delay and duck nodes in order", () => {
    const context = new FakeContext();
    const source = context.make("source");
    const created: DomAudioNode[] = [];
    const document = fullDocument();
    buildAudioChain({
      context: asContext(context),
      source,
      destination: context.destination,
      document,
      clip: media(document, "music"),
      created,
      anchor: { timeline: 0, context: 0 },
    });
    expect(kinds(context)).toEqual([
      "source",
      "gain", // clip gain
      "gain", // fade
      "panner",
      "biquad",
      "biquad", // low shelf, high shelf
      "compressor",
      "gain", // makeup
      "gain",
      "gain",
      "gain",
      "convolver", // reverb out, dry, wet, convolver
      "gain",
      "delay",
      "gain",
      "gain", // delay out, delay, feedback, wet
      "gain", // duck
    ]);
    expect(created).toHaveLength(context.nodes.length - 1);
    const [gain, fade] = [context.nodes[1]!, context.nodes[2]!];
    expect(gain.param("gain").value).toBe(2);
    expect(fade.param("gain").events).toEqual([
      ["cancel", 0, 0],
      ["set", 0, 0],
      ["ramp", 1, 1],
      ["ramp", 1, 18],
      ["ramp", 0, 20],
    ]);
    expect(context.nodes[3]!.param("pan").value).toBe(-0.5);
    const biquads = context.nodes.filter((node) => node.kind === "biquad");
    expect(
      biquads.map((node) => [
        node.props.type,
        node.param("frequency").value,
        node.param("gain").value,
      ]),
    ).toEqual([
      ["lowshelf", 100, 4],
      ["highshelf", 8000, -3],
    ]);
    const comp = context.nodes.find((node) => node.kind === "compressor")!;
    expect(comp.param("ratio").value).toBe(6);
    expect(comp.param("threshold").value).toBe(-24);
    const makeup = context.nodes[context.nodes.indexOf(comp) + 1]!;
    expect(makeup.param("gain").value).toBeCloseTo(Math.pow(10, 6 / 20), 6);
    const convolver = context.nodes.find((node) => node.kind === "convolver")!;
    expect((convolver.props.buffer as DomAudioBuffer).duration).toBeCloseTo(2, 3);
    const delay = context.nodes.find((node) => node.kind === "delay")!;
    expect(delay.param("delayTime").value).toBe(0.4);
    const duckGain = context.nodes.at(-1)!;
    expect(duckGain.param("gain").events.some((event) => event[0] === "ramp")).toBe(true);
    // The tail (duck gain) is the node connected to the destination.
    expect(duckGain.targets).toEqual([context.destination]);
  });

  test("automation is shifted by the anchor, so a mid-clip start fades from the right level", () => {
    const context = new FakeContext();
    const document = fullDocument();
    buildAudioChain({
      context: asContext(context),
      source: context.make("source"),
      destination: context.destination,
      document,
      clip: media(document, "music"),
      anchor: { timeline: 0.5, context: 200 },
    });
    expect(context.nodes[2]!.param("gain").events.slice(0, 3)).toEqual([
      ["cancel", 0, 200],
      ["set", 0.5, 200],
      ["ramp", 1, 200.5],
    ]);
  });

  test("equal-power reverb mix", () => {
    const { dry, wet } = reverbMixGains(0.5);
    expect(dry * dry + wet * wet).toBeCloseTo(1, 9);
    expect(reverbMixGains(0)).toEqual({ dry: 1, wet: 0 });
  });
});

// ---- Preview graph ------------------------------------------------------------------------

describe("preview audio", () => {
  function browserWith(context: FakeContext | null, throws = false): BrowserWindow {
    return {
      AudioContext:
        context || throws
          ? (function Ctor() {
              if (throws) throw new Error("blocked");
              return context;
            } as unknown as new () => DomAudioContext)
          : undefined,
    } as unknown as BrowserWindow;
  }
  const video = {} as DomVideo;

  test("scrubbing before any playback leaves audio to the element; playing builds the graph once", () => {
    const context = new FakeContext();
    const preview = new PreviewAudio(browserWith(context));
    const document = fullDocumentVolume();
    const clip = media(document, "music");
    expect(
      preview.activate({ assetId: "music", video, clip, document, time: 1, playing: false }),
    ).toBe(false);
    expect(preview.active).toBe(false);
    expect(
      preview.activate({ assetId: "music", video, clip, document, time: 1, playing: true }),
    ).toBe(true);
    const built = context.nodes.length;
    expect(kinds(context).slice(0, 2)).toEqual(["element", "gain"]);
    // Steady playback does not rebuild.
    context.currentTime = 0.5;
    preview.activate({ assetId: "music", video, clip, document, time: 1.5, playing: true });
    expect(context.nodes.length).toBe(built);
  });

  function fullDocumentVolume() {
    return documentWith([
      { type: "set_clip", clipId: "n2", volume: 1.5 },
      { type: "set_clip_fade", clipId: "n2", fadeIn: 2 },
    ]);
  }

  test("volume 1.5 reaches the gain node; a settings change or a seek rebuilds the chain and drops the old nodes", () => {
    const context = new FakeContext();
    const preview = new PreviewAudio(browserWith(context));
    let document = fullDocumentVolume();
    const clip = media(document, "music");
    preview.activate({ assetId: "music", video, clip, document, time: 0, playing: true });
    expect(context.nodes[1]!.param("gain").value).toBe(1.5);
    const first = context.nodes.slice(1);
    // A slider move changes the plan: rebuilt from the new document.
    document = applyEditorOperation(
      document,
      { type: "set_clip", clipId: "n2", volume: 0.5 },
      ctx(),
    ).document;
    preview.activate({
      assetId: "music",
      video,
      clip: media(document, "music"),
      document,
      time: 0.1,
      playing: true,
    });
    expect(first.every((node) => node.disconnected > 0)).toBe(true);
    const rebuilt = context.nodes.find((node) => node.kind === "gain" && node.disconnected === 0);
    expect(rebuilt!.param("gain").value).toBe(0.5);
    // A seek (playhead far from where the audio clock expects it) re-anchors.
    const count = context.nodes.length;
    context.currentTime = 0.2;
    preview.activate({
      assetId: "music",
      video,
      clip: media(document, "music"),
      document,
      time: 9,
      playing: true,
    });
    expect(context.nodes.length).toBeGreaterThan(count);
    // The fade-in is scheduled from the seek position: already past, so no ramp is written.
    const fade = context.nodes.filter(
      (node) => node.kind === "gain" && node.disconnected === 0,
    )[1]!;
    expect(fade.param("gain").events.every((event) => event[0] !== "ramp" || event[1] === 1)).toBe(
      true,
    );
  });

  test("pausing and resuming re-anchors; idle assets keep no schedule", () => {
    const context = new FakeContext();
    const preview = new PreviewAudio(browserWith(context));
    const document = fullDocumentVolume();
    const clip = media(document, "music");
    preview.activate({ assetId: "music", video, clip, document, time: 0, playing: true });
    preview.activate({ assetId: "music", video, clip, document, time: 0.05, playing: false });
    const before = context.nodes.length;
    preview.activate({ assetId: "music", video, clip, document, time: 0.05, playing: true });
    expect(context.nodes.length).toBeGreaterThan(before);
  });

  test("falls back to element volume when AudioContext is missing, blocked, or the graph throws", () => {
    const document = fullDocumentVolume();
    const clip = media(document, "music");
    expect(
      new PreviewAudio(browserWith(null)).activate({
        assetId: "m",
        video,
        clip,
        document,
        time: 0,
        playing: true,
      }),
    ).toBe(false);
    expect(
      new PreviewAudio(browserWith(null, true)).activate({
        assetId: "m",
        video,
        clip,
        document,
        time: 0,
        playing: true,
      }),
    ).toBe(false);
    const context = new FakeContext();
    context.createGain = () => {
      throw new Error("boom");
    };
    const preview = new PreviewAudio(browserWith(context));
    expect(preview.activate({ assetId: "m", video, clip, document, time: 0, playing: true })).toBe(
      false,
    );
    // Once broken it stays on the fallback, and the source is still audible.
    expect(
      preview.activate({ assetId: "m", video, clip, document, time: 0.1, playing: true }),
    ).toBe(false);
    expect(context.nodes[0]!.targets).toEqual([context.destination]);
  });

  test("the project limiter puts a hard-knee compressor at the ceiling in front of the destination", () => {
    const context = new FakeContext();
    const preview = new PreviewAudio(browserWith(context));
    const off = fullDocumentVolume();
    const on = applyEditorOperation(
      off,
      { type: "set_master_audio", limiter: { ceilingDb: -3 } },
      ctx(),
    ).document;
    preview.activate({
      assetId: "music",
      video,
      clip: media(off, "music"),
      document: off,
      time: 0,
      playing: true,
    });
    expect(kinds(context)).not.toContain("compressor");
    // Turning the limiter on rebuilds the chain even though the clip's own plan did not change.
    preview.activate({
      assetId: "music",
      video,
      clip: media(on, "music"),
      document: on,
      time: 0.1,
      playing: true,
    });
    const limiter = context.nodes.find((node) => node.kind === "compressor")!;
    expect(limiter.params.threshold!.value).toBe(-3);
    expect(limiter.params.ratio!.value).toBe(20);
    expect(limiter.params.knee!.value).toBe(0);
    expect(limiter.targets).toEqual([context.destination]);
    const tail = context.nodes.filter((node) => node.targets.includes(limiter));
    expect(tail.length).toBeGreaterThan(0);
    // And back off: new chains end at the destination again.
    preview.activate({
      assetId: "music",
      video,
      clip: media(off, "music"),
      document: off,
      time: 0.2,
      playing: true,
    });
    expect(
      context.nodes.filter(
        (node) => node.kind !== "compressor" && node.targets.includes(context.destination),
      ).length,
    ).toBeGreaterThan(0);
  });

  test("dispose closes the context", () => {
    const context = new FakeContext();
    const preview = new PreviewAudio(browserWith(context));
    const document = fullDocumentVolume();
    preview.activate({
      assetId: "music",
      video,
      clip: media(document, "music"),
      document,
      time: 0,
      playing: true,
    });
    preview.dispose();
    expect(context.closed).toBe(true);
  });
});

// ---- Offline mix --------------------------------------------------------------------------

describe("offline mix", () => {
  function buffer(
    seconds: number,
    sampleRate = 48_000,
    fill = (i: number) => i / (seconds * sampleRate),
  ): DomAudioBuffer {
    const data = new Float32Array(Math.round(seconds * sampleRate));
    for (let index = 0; index < data.length; index += 1) data[index] = fill(index);
    return {
      numberOfChannels: 1,
      length: data.length,
      sampleRate,
      duration: seconds,
      getChannelData: () => data,
    };
  }

  class FakeOffline extends FakeContext {
    static last: FakeOffline | null = null;
    static decode: () => Promise<DomAudioBuffer> = async () => buffer(30);
    constructor(
      public channels: number,
      public length: number,
      rate: number,
    ) {
      super();
      this.sampleRate = rate;
      if (length > 1) FakeOffline.last = this;
    }
    override async decodeAudioData(): Promise<DomAudioBuffer> {
      return FakeOffline.decode();
    }
    async startRendering() {
      return this.createBuffer(2, this.length, this.sampleRate);
    }
  }

  function browser(extra: Partial<BrowserWindow> = {}): BrowserWindow {
    return {
      OfflineAudioContext: FakeOffline as unknown as BrowserWindow["OfflineAudioContext"],
      fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
      ...extra,
    } as unknown as BrowserWindow;
  }
  // Fetched through the fake fetch. A blob: address is only ever read from the Blob that
  // createAssetUrls kept (the desktop app's content policy refuses fetching one).
  const resolveUrl = async (a: VideoAsset) => `https://media.test/${a.id}`;

  test("the project's loudness and limiter run on the rendered mix", async () => {
    const renders = FakeOffline.prototype.startRendering;
    FakeOffline.prototype.startRendering = async function (this: FakeOffline) {
      const out = this.createBuffer(2, this.length, this.sampleRate);
      for (let channel = 0; channel < 2; channel += 1) {
        const data = out.getChannelData(channel);
        for (let index = 0; index < data.length; index += 1)
          data[index] = 0.05 * Math.sin((2 * Math.PI * 997 * index) / this.sampleRate);
      }
      return out;
    };
    try {
      const plain = await renderOfflineMix({
        document: documentWith(),
        resolveUrl,
        browser: browser(),
      });
      expect(plain!.master).toBeUndefined();
      const document = documentWith([
        { type: "set_master_audio", normalize: { target: "podcast" }, limiter: { ceilingDb: -1 } },
      ]);
      const mix = await renderOfflineMix({ document, resolveUrl, browser: browser() });
      expect(mix!.master!.report.inputLufs).toBeCloseTo(-26, 0);
      expect(mix!.master!.report.outputLufs).toBeCloseTo(-16, 0);
      expect(mix!.master!.note).toContain("target -16 LUFS");
      // The buffer handed to the encoders is the processed one.
      const peak = Math.max(
        ...Array.from(mix!.buffer.getChannelData(0).subarray(0, 48_000)).map(Math.abs),
      );
      expect(peak).toBeCloseTo(0.05 * 10 ** (10 / 20), 1);
    } finally {
      FakeOffline.prototype.startRendering = renders;
    }
  });

  test("selects only audible media clips with sound inside the range", () => {
    let document = documentWith([
      { type: "add_clip", trackId: "V1", assetId: "voice", start: 30, duration: 2 },
    ]);
    expect(selectMixClips(document, { in: 0, out: 40 }).map((clip) => clip.assetId)).toEqual([
      "voice",
      "music",
      "voice",
    ]);
    expect(selectMixClips(document, { in: 11, out: 40 }).map((clip) => clip.start)).toEqual([
      0, 30,
    ]);
    document = applyEditorOperation(
      document,
      { type: "set_track", trackId: "A1", muted: true },
      ctx(),
    ).document;
    expect(
      selectMixClips(document, { in: 0, out: 40 }).every((clip) => clip.assetId === "voice"),
    ).toBe(true);
    document = {
      ...document,
      tracks: document.tracks.map((t) => (t.id === "V1" ? { ...t, hidden: true } : t)),
    };
    expect(selectMixClips(document, { in: 0, out: 40 })).toEqual([]);
  });

  test("places each clip at its start with speed, offset and a chain from the same plan", async () => {
    const document = documentWith([
      { type: "set_clip", clipId: "n2", volume: 2 },
      { type: "set_clip_fade", clipId: "n2", fadeIn: 1 },
    ]);
    const mix = await renderOfflineMix({ document, resolveUrl, browser: browser() });
    expect(mix).not.toBeNull();
    expect(mix!.clipCount).toBe(2);
    expect(mix!.duration).toBe(20);
    const offline = FakeOffline.last!;
    expect(offline.length).toBe(20 * 48_000);
    expect(offline.channels).toBe(2);
    const [voice, music] = offline.sources;
    expect(voice!.props.starts).toEqual([[4, 0]]);
    expect(voice!.props.stops).toEqual([10]);
    expect(music!.props.starts).toEqual([[0, 0]]);
    expect(music!.props.stops).toEqual([20]);
    // Music chain: gain 2 then a fade ramp 0 -> 1 over the first second.
    const gains = offline.nodes.filter((node) => node.kind === "gain");
    expect(gains[0]!.param("gain").value).toBe(2);
    expect(gains[1]!.param("gain").events.slice(0, 3)).toEqual([
      ["cancel", 0, 0],
      ["set", 0, 0],
      ["ramp", 1, 1],
    ]);
  });

  test("speed sets playbackRate and consumes duration * speed of source", async () => {
    const document = documentWith();
    const sped = {
      ...document,
      clips: document.clips.map((clip) =>
        clip.kind === "media" && clip.assetId === "music"
          ? Object.assign({}, clip, { speed: 2, inPoint: 3 })
          : clip,
      ),
    };
    await renderOfflineMix({ document: sped, resolveUrl, browser: browser() });
    const music = FakeOffline.last!.sources[1]!;
    expect(music.param("playbackRate").value).toBe(2);
    expect(music.props.starts).toEqual([[0, 3]]);
    expect(music.props.stops).toEqual([20]);
  });

  test("reverse plays a reversed copy of exactly the clip's source slice", async () => {
    FakeOffline.decode = async () => buffer(4, 100, (i) => i); // samples 0..399
    const document = documentWith();
    const reversed = {
      ...document,
      clips: document.clips.map((clip) =>
        clip.kind === "media" && clip.assetId === "music"
          ? Object.assign({}, clip, { reverse: true, inPoint: 1, duration: 2 })
          : clip,
      ),
    };
    await renderOfflineMix({ document: reversed, resolveUrl, browser: browser(), sampleRate: 100 });
    const music = FakeOffline.last!.sources[1]!;
    const slice = music.props.buffer as DomAudioBuffer;
    const data = slice.getChannelData(0);
    expect(data.length).toBe(200);
    expect(data[0]).toBe(299); // last sample of the 1 s..3 s slice first
    expect(data[199]).toBe(100);
    expect(music.props.starts).toEqual([[0, 0]]);
    FakeOffline.decode = async () => buffer(30);
  });

  test("a range shifts clips to the window; a clip that began earlier starts mid-source", async () => {
    const document = documentWith();
    const mix = await renderOfflineMix({
      document,
      resolveUrl,
      browser: browser(),
      range: { in: 6, out: 16 },
    });
    expect(mix!.duration).toBe(10);
    const offline = FakeOffline.last!;
    const [voice, music] = offline.sources;
    expect(voice!.props.starts).toEqual([[0, 2]]); // voice began at 4 s, window opens at 6 s
    expect(voice!.props.stops).toEqual([4]);
    expect(music!.props.starts).toEqual([[0, 6]]);
    expect(music!.props.stops).toEqual([10]);
  });

  test("nothing audible renders nothing; export length is capped at the export limit", async () => {
    const muted = applyEditorOperation(
      documentWith(),
      { type: "set_track", trackId: "A1", muted: true },
      ctx(),
    ).document;
    const silent = {
      ...muted,
      tracks: muted.tracks.map((t) => (t.id === "V1" ? Object.assign({}, t, { muted: true }) : t)),
    };
    expect(await renderOfflineMix({ document: silent, resolveUrl, browser: browser() })).toBeNull();
    const long = documentWith();
    const stretched = {
      ...long,
      assets: long.assets.map((a) => Object.assign({}, a, { duration: 1000 })),
      clips: long.clips.map((clip) =>
        clip.kind === "media" && clip.assetId === "music"
          ? Object.assign({}, clip, { duration: 900 })
          : clip,
      ),
    };
    const mix = await renderOfflineMix({ document: stretched, resolveUrl, browser: browser() });
    expect(mix!.duration).toBe(600);
  });

  test("a video with no sound stream does not silence the other clips", async () => {
    // An MP4 track list with a picture track only, and one with a sound track.
    const hdlr = (handler: string) =>
      new TextEncoder().encode(`\0\0\0\x14hdlr\0\0\0\0\0\0\0\0${handler}`).buffer;
    const files: Record<string, string> = { video: "vide", music: "soun" };
    let reading = "";
    const withFiles = browser({
      fetch: (async (url: string) => {
        reading = url.split("/").pop()!;
        return { ok: true, arrayBuffer: async () => hdlr(files[reading] ?? "soun") };
      }) as unknown as BrowserWindow["fetch"],
    });
    FakeOffline.decode = async () => {
      if (files[reading] === "vide") throw new Error("EncodingError");
      return buffer(30);
    };
    try {
      const document = documentWith();
      const silentIds = document.assets.filter((a) => a.kind === "video").map((a) => a.id);
      for (const id of silentIds) files[id] = "vide";
      const audible = selectMixClips(document, { in: 0, out: 600 });
      const expected = audible.filter((clip) => !silentIds.includes(clip.assetId)).length;
      expect(expected).toBeGreaterThan(0);
      expect(expected).toBeLessThan(audible.length);
      const mix = await renderOfflineMix({ document, resolveUrl, browser: withFiles });
      expect(mix!.clipCount).toBe(expected);
      // Nothing but silent video: no audio track, and no failure.
      for (const asset of document.assets) files[asset.id] = "vide";
      expect(await renderOfflineMix({ document, resolveUrl, browser: withFiles })).toBeNull();
    } finally {
      FakeOffline.decode = async () => buffer(30);
    }
  });

  test("failures carry stable codes", async () => {
    const document = documentWith();
    await expect(
      renderOfflineMix({
        document,
        resolveUrl,
        browser: browser({ OfflineAudioContext: undefined }),
      }),
    ).rejects.toThrow("VIDEO_EDITOR_AUDIO_UNSUPPORTED");
    await expect(
      renderOfflineMix({ document, resolveUrl, browser: browser({ fetch: undefined }) }),
    ).rejects.toThrow("VIDEO_EDITOR_AUDIO_UNSUPPORTED");
    await expect(
      renderOfflineMix({
        document,
        resolveUrl: async (a: VideoAsset) => `blob:${a.id}`,
        browser: browser(),
      }),
    ).rejects.toThrow("VIDEO_EDITOR_AUDIO_SOURCE_UNAVAILABLE");
    FakeOffline.decode = async () => {
      throw new Error("EncodingError");
    };
    await expect(renderOfflineMix({ document, resolveUrl, browser: browser() })).rejects.toThrow(
      "VIDEO_EDITOR_AUDIO_DECODE",
    );
    FakeOffline.decode = async () => buffer(30);
    await expect(
      renderOfflineMix({
        document,
        resolveUrl,
        browser: browser(),
        signal: { aborted: true } as AbortSignal,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_CANCELLED");
    const huge = {
      ...document,
      assets: document.assets.map((a) => Object.assign({}, a, { duration: 3000 })),
    };
    const longClip = {
      ...huge,
      clips: huge.clips.map((clip) =>
        clip.kind === "media" ? Object.assign({}, clip, { duration: 590 }) : clip,
      ),
    };
    // 590 s x 2 assets decoded at 3000 s each is far beyond the memory budget.
    await expect(
      renderOfflineMix({ document: longClip, resolveUrl, browser: browser() }),
    ).rejects.toThrow("VIDEO_EDITOR_AUDIO_MEMORY");
    expect(estimateMixBytes({ outputSeconds: 600, assetSeconds: [600] })).toBeLessThan(
      OFFLINE_MEMORY_BUDGET,
    );
    expect(estimateMixBytes({ outputSeconds: 600, assetSeconds: [3000, 3000] })).toBeGreaterThan(
      OFFLINE_MEMORY_BUDGET,
    );
  });

  test("prepareExportAudio plays the mixed buffer, silences the elements, and falls back with a warning", async () => {
    const calls: string[] = [];
    const engine = {
      setAudioMode: (mode: string) => calls.push(`mode:${mode}`),
      connectAudio: () => calls.push("connect"),
    };
    const stream = {
      added: [] as unknown[],
      addTrack(track: unknown) {
        this.added.push(track);
      },
    };
    const live = new FakeContext();
    const win = browser({
      AudioContext: function Ctor() {
        return live;
      } as unknown as new () => DomAudioContext,
    });
    const audio = await prepareExportAudio({
      browser: win,
      engine,
      document: documentWith(),
      resolveUrl,
      stream: stream as never,
    });
    expect(audio.mode).toBe("offline");
    expect(calls).toEqual(["mode:silent"]);
    expect(stream.added).toHaveLength(1);
    audio.start();
    expect(live.sources[0]!.props.starts).toEqual([[]]);
    await audio.close();
    expect(live.closed).toBe(true);

    // Decoding fails: real-time capture with a visible warning.
    FakeOffline.decode = async () => {
      throw new Error("EncodingError");
    };
    calls.length = 0;
    const warned: string[] = [];
    const fallback = await prepareExportAudio({
      browser: win,
      engine,
      document: documentWith(),
      resolveUrl,
      stream: { addTrack() {} } as never,
      onWarning: (m) => warned.push(m),
    });
    FakeOffline.decode = async () => buffer(30);
    expect(fallback.mode).toBe("capture");
    expect(calls).toEqual(["mode:captured", "connect"]);
    expect(warned[0]).toMatch(/real-time capture/);
    expect(warned[0]).toMatch(/decoded/);
    expect(fallback.warnings).toEqual(warned);

    // No Web Audio at all: no audio track and a warning.
    calls.length = 0;
    const none = await prepareExportAudio({
      browser: { ...win, AudioContext: undefined } as BrowserWindow,
      engine,
      document: documentWith(),
      resolveUrl,
      stream: { addTrack() {} } as never,
    });
    expect(none.mode).toBe("none");
    expect(none.warnings[0]).toMatch(/no audio track/);
    expect(calls).toEqual(["mode:silent"]);
  });
});
