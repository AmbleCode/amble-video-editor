import { describe, expect, it } from "vitest";
import type { EditorDocument } from "../shared/editor";
import { CompositionEngine } from "./composition";
import type { BrowserWindow } from "./dom";

class FakeVideo {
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
  plays = 0;
  private time = 0;
  private listeners = new Map<string, Array<(event?: unknown) => void>>();
  get currentTime() {
    return this.time;
  }
  set currentTime(value: number) {
    this.time = value;
    setTimeout(() => this.fire("seeked"), 0);
  }
  addEventListener(type: string, listener: (event?: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    if (type === "loadedmetadata") setTimeout(() => this.fire(type), 0);
  }
  removeEventListener(type: string, listener: (event?: unknown) => void) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener),
    );
  }
  private fire(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  async play() {
    this.paused = false;
    this.plays += 1;
  }
  pause() {
    this.paused = true;
  }
  load() {}
  remove() {}
}

function fakeBrowser(videos: FakeVideo[]): BrowserWindow {
  return {
    document: {
      createElement: (tag: string) => {
        if (tag !== "video") throw new Error(`unexpected ${tag}`);
        const video = new FakeVideo();
        videos.push(video);
        return video;
      },
    },
  } as unknown as BrowserWindow;
}

function documentWith(clips: unknown[]): EditorDocument {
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
    clips,
  } as unknown as EditorDocument;
}

const clip = (
  id: string,
  start: number,
  duration: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  kind: "media",
  trackId: "V1",
  assetId: "a",
  start,
  duration,
  inPoint: 0,
  opacity: 1,
  volume: 1,
  muted: false,
  ...extra,
});

async function engineFor(document: EditorDocument) {
  const videos: FakeVideo[] = [];
  const engine = new CompositionEngine({
    document,
    resolveUrl: async () => "blob:x",
    browser: fakeBrowser(videos),
  });
  await engine.prepare();
  return { engine, videos };
}

describe("playback sync with speed, reverse and transition tails", () => {
  it("plays forward at the clip speed from the mapped source time", async () => {
    const { engine, videos } = await engineFor(
      documentWith([clip("c1", 0, 5, { inPoint: 1, speed: 2 })]),
    );
    await engine.syncPlayback(1, true);
    expect(videos).toHaveLength(1);
    expect(videos[0]!.playbackRate).toBe(2);
    expect(videos[0]!.preservesPitch).toBe(true);
    expect(videos[0]!.currentTime).toBe(3); // 1 + 1 * 2
    expect(videos[0]!.paused).toBe(false);
  });

  it("scrubbing a slowed clip seeks to the mapped time without playing", async () => {
    const { engine, videos } = await engineFor(
      documentWith([clip("c1", 0, 8, { inPoint: 2, speed: 0.5 })]),
    );
    await engine.syncPlayback(4, false);
    expect(videos[0]!.currentTime).toBe(4); // 2 + 4 * 0.5
    expect(videos[0]!.paused).toBe(true);
  });

  it("a reversed clip never plays: it seeks to every frame, silently", async () => {
    const { engine, videos } = await engineFor(
      documentWith([clip("c1", 0, 4, { inPoint: 2, reverse: true })]),
    );
    await engine.syncPlayback(0.5, true);
    expect(videos[0]!.paused).toBe(true);
    expect(videos[0]!.plays).toBe(0);
    expect(videos[0]!.muted).toBe(true);
    expect(videos[0]!.currentTime).toBeCloseTo(5.5, 9); // 2 + 4 - 0.5
    await engine.syncPlayback(1.5, true);
    expect(videos[0]!.currentTime).toBeCloseTo(4.5, 9);
  });

  it("a transition tail from a different part of the same asset gets its own silent element", async () => {
    const document = documentWith([
      clip("c1", 0, 4, { inPoint: 0 }),
      clip("c2", 4, 4, {
        inPoint: 10,
        transition: { in: { type: "fade", duration: 2, easing: "linear" } },
      }),
    ]);
    const { engine, videos } = await engineFor(document);
    await engine.syncPlayback(5, false);
    expect(videos).toHaveLength(2);
    const times = videos.map((video) => video.currentTime).sort((a, b) => a - b);
    expect(times).toEqual([5, 11]); // tail: 0 + 5, incoming: 10 + 1
    expect(videos.filter((video) => video.muted)).toHaveLength(1);
  });

  it("a split clip's tail shares the one element because both show the same moment", async () => {
    const document = documentWith([
      clip("c1", 0, 4, { inPoint: 0 }),
      clip("c2", 4, 4, {
        inPoint: 4,
        transition: { in: { type: "fade", duration: 2, easing: "linear" } },
      }),
    ]);
    const { engine, videos } = await engineFor(document);
    await engine.syncPlayback(5, false);
    expect(videos).toHaveLength(1);
    expect(videos[0]!.currentTime).toBe(5);
  });

  it("a fresh engine loads and seeks its video before the first still frame", async () => {
    const videos: FakeVideo[] = [];
    const engine = new CompositionEngine({
      document: documentWith([clip("c1", 0, 4, { inPoint: 3 })]),
      resolveUrl: async () => "blob:x",
      browser: fakeBrowser(videos),
    });
    // A reopened panel: no prepare(), no earlier seek.
    await engine.syncPlayback(1, false);
    expect(videos).toHaveLength(1);
    expect(videos[0]!.currentTime).toBe(4);
  });

  it("outside the transition window there is no tail element", async () => {
    const document = documentWith([
      clip("c1", 0, 4, { inPoint: 0 }),
      clip("c2", 4, 4, {
        inPoint: 10,
        transition: { in: { type: "fade", duration: 2, easing: "linear" } },
      }),
    ]);
    const { engine, videos } = await engineFor(document);
    await engine.syncPlayback(7, false);
    expect(videos).toHaveLength(1);
  });
});
