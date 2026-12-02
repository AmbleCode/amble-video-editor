// A recording fake of the browser surface the fast export uses (WebCodecs, media element,
// canvas). Nothing is drawn; tests read back which moments were rendered, the timestamps
// handed to the encoders and the codec configurations that were asked for.
// Test-only (excluded from the package by the *.test-support.ts rule in package.json).

import type { EditorDocument } from "../../shared/editor";
import type { BrowserWindow } from "../dom";

export class FakeVideo {
  src = "";
  crossOrigin: string | null = null;
  playsInline = true;
  muted = false;
  volume = 1;
  playbackRate = 1;
  preservesPitch = false;
  loop = false;
  preload = "";
  readonly duration = 20;
  readonly videoWidth = 640;
  readonly videoHeight = 360;
  readonly readyState = 4;
  paused = true;
  style: Record<string, string | number> = {};
  seeks: number[] = [];
  private time = 0;
  private listeners = new Map<string, Array<(event?: unknown) => void>>();
  get currentTime() {
    return this.time;
  }
  set currentTime(value: number) {
    this.time = value;
    this.seeks.push(value);
    setTimeout(() => this.fire("seeked"), 0);
  }
  addEventListener(type: string, listener: (event?: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    if (type === "loadedmetadata") setTimeout(() => this.fire(type), 0);
  }
  removeEventListener() {}
  private fire(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
  load() {}
  remove() {}
}

const noopContext = new Proxy(
  {},
  {
    get: (_target, property) => (property === "canvas" ? undefined : () => undefined),
    set: () => true,
  },
);

export interface FakeOptions {
  /** Video codecs the fake encoder accepts, by prefix. Default: vp09, vp8 and avc1. */
  videoCodecs?: string[];
  /** Whether H.264 chunks carry an avcC description (real encoders do on the first key frame). */
  avcDescription?: boolean;
  /** Audio codecs the fake audio encoder accepts. Omit for a browser without AudioEncoder. */
  audioCodecs?: string[];
  /** Hand video chunks back out of presentation order. */
  reorder?: boolean;
}

export interface Recorded {
  timestamps: number[];
  configured: Array<{
    codec: string;
    width: number;
    height: number;
    framerate: number;
    avc?: unknown;
  }>;
  audioConfigured: Array<{
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
    aac?: unknown;
  }>;
  audioTimestamps: number[];
  videos: FakeVideo[];
  closedFrames: number;
}

export const AVCC = Uint8Array.from([
  1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 2, 0x68, 0xee,
]);
export const AAC_ASC = Uint8Array.from([0x11, 0x90]);

export function fakeBrowser(options: FakeOptions = {}): {
  browser: BrowserWindow;
  recorded: Recorded;
} {
  const recorded: Recorded = {
    timestamps: [],
    configured: [],
    audioConfigured: [],
    audioTimestamps: [],
    videos: [],
    closedFrames: 0,
  };
  const videoCodecs = options.videoCodecs ?? ["vp09", "vp8", "avc1"];
  class VideoFrame {
    constructor(
      _source: unknown,
      public init: { timestamp: number },
    ) {}
    close() {
      recorded.closedFrames += 1;
    }
  }
  class VideoEncoder {
    encodeQueueSize = 0;
    private emit: (chunk: unknown, metadata?: unknown) => void;
    private codec = "";
    private sent = 0;
    constructor(init: { output(chunk: unknown, metadata?: unknown): void }) {
      this.emit = init.output;
    }
    static async isConfigSupported(config: { codec: string }) {
      return { supported: videoCodecs.some((prefix) => config.codec.startsWith(prefix)) };
    }
    configure(config: { codec: string; width: number; height: number; framerate: number }) {
      this.codec = config.codec;
      recorded.configured.push(config);
    }
    encode(frame: VideoFrame, options2?: { keyFrame?: boolean }) {
      recorded.timestamps.push(frame.init.timestamp);
      const first = this.sent === 0;
      this.sent += 1;
      // `reorder` swaps the timestamps of the 2nd and 3rd chunks (a frame apart at the 10 fps
      // the tests use), as a B-frame stream would.
      const stamp =
        options.reorder && this.sent === 2
          ? frame.init.timestamp + 100_000
          : options.reorder && this.sent === 3
            ? frame.init.timestamp - 100_000
            : frame.init.timestamp;
      this.emit(
        {
          type: options2?.keyFrame ? "key" : "delta",
          timestamp: stamp,
          byteLength: 4,
          copyTo: (target: Uint8Array) => target.set([1, 2, 3, 4]),
        },
        first && this.codec.startsWith("avc1") && options.avcDescription !== false
          ? { decoderConfig: { description: AVCC } }
          : undefined,
      );
    }
    async flush() {}
    close() {}
  }
  class AudioData {
    constructor(public init: { timestamp: number }) {}
    close() {}
  }
  const audioCodecs = options.audioCodecs;
  class AudioEncoder {
    encodeQueueSize = 0;
    private emit: (chunk: unknown, metadata?: unknown) => void;
    private codec = "";
    private sent = 0;
    constructor(init: { output(chunk: unknown, metadata?: unknown): void }) {
      this.emit = init.output;
    }
    static async isConfigSupported(config: { codec: string }) {
      return { supported: !!audioCodecs?.some((prefix) => config.codec.startsWith(prefix)) };
    }
    configure(config: {
      codec: string;
      sampleRate: number;
      numberOfChannels: number;
      aac?: unknown;
    }) {
      this.codec = config.codec;
      recorded.audioConfigured.push(config);
    }
    encode(data: AudioData) {
      recorded.audioTimestamps.push(data.init.timestamp);
      const first = this.sent === 0;
      this.sent += 1;
      this.emit(
        {
          type: "key",
          timestamp: data.init.timestamp,
          duration: 100_000,
          byteLength: 3,
          copyTo: (target: Uint8Array) => target.set([7, 8, 9]),
        },
        first && this.codec.startsWith("mp4a")
          ? { decoderConfig: { description: AAC_ASC } }
          : undefined,
      );
    }
    async flush() {}
    close() {}
  }
  const browser = {
    document: {
      createElement: (tag: string) => {
        if (tag === "video") {
          const video = new FakeVideo();
          recorded.videos.push(video);
          return video;
        }
        if (tag === "canvas") {
          return { width: 0, height: 0, style: {}, getContext: () => noopContext, remove() {} };
        }
        throw new Error(`unexpected ${tag}`);
      },
    },
    Blob,
    VideoEncoder,
    VideoFrame,
    ...(audioCodecs ? { AudioEncoder, AudioData } : {}),
    performance: { now: () => Date.now() },
  } as unknown as BrowserWindow;
  return { browser, recorded };
}

export function documentWithVideo(duration: number): EditorDocument {
  return {
    schemaVersion: 2,
    revision: 1,
    title: "t",
    width: 640,
    height: 360,
    fps: 30,
    background: "#000000",
    updatedAt: "x",
    assets: [
      {
        id: "a",
        kind: "video",
        name: "a",
        mime: "video/mp4",
        bytes: 1,
        duration: 20,
        width: 640,
        height: 360,
        missing: false,
        source: { kind: "store", key: "k" },
      },
    ],
    tracks: [{ id: "V1", kind: "video", name: "V", muted: false, hidden: false }],
    clips: [
      {
        id: "c1",
        kind: "media",
        trackId: "V1",
        assetId: "a",
        start: 0,
        duration,
        inPoint: 0,
        opacity: 1,
        volume: 1,
        muted: false,
      },
    ],
  } as unknown as EditorDocument;
}
