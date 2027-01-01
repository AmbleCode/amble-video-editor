import { describe, expect, test } from "vitest";
import type { MediaClip, VideoAsset } from "../../shared/editor";
import type { BrowserWindow } from "../dom";
import { PEAK_MAX_BYTES, PEAK_MAX_SECONDS } from "../audio/peaks";
import { SILENCE_DEFAULTS } from "./detect";
import { SILENCE_ANALYSIS_RATE, analyzeClipSilence, silenceBlocker } from "./analyze";

const asset = (over: Partial<VideoAsset> = {}) =>
  ({ id: "a", kind: "audio", bytes: 10, duration: 10, missing: false, source: { kind: "store", key: "k" }, ...over }) as VideoAsset;
const clip = (over: Partial<MediaClip> = {}) =>
  ({ id: "c", kind: "media", assetId: "a", start: 0, duration: 4, inPoint: 0, ...over }) as MediaClip;

/** A browser whose fetch returns bytes and whose offline context "decodes" to the given channels. */
function browser(channels: Float32Array[], sampleRate = SILENCE_ANALYSIS_RATE) {
  const rates: number[] = [];
  const window = {
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
    OfflineAudioContext: class {
      constructor(_channels: number, _length: number, rate: number) {
        rates.push(rate);
      }
      async decodeAudioData() {
        return {
          length: channels[0]?.length ?? 0,
          duration: (channels[0]?.length ?? 0) / sampleRate,
          sampleRate,
          numberOfChannels: channels.length,
          getChannelData: (n: number) => channels[n]!,
        };
      }
    },
  } as unknown as BrowserWindow;
  return { window, rates };
}

const tone = (seconds: number, from: number, to: number) => {
  const data = new Float32Array(seconds * SILENCE_ANALYSIS_RATE);
  for (let i = Math.floor(from * SILENCE_ANALYSIS_RATE); i < to * SILENCE_ANALYSIS_RATE; i += 1)
    data[i] = 0.3 * Math.sin(i / 5);
  return data;
};

describe("silenceBlocker", () => {
  test("names why a clip cannot be scanned", () => {
    expect(silenceBlocker(undefined, clip())).toBe("VIDEO_EDITOR_SILENCE_NO_AUDIO");
    expect(silenceBlocker(asset({ kind: "image" }), clip())).toBe("VIDEO_EDITOR_SILENCE_NO_AUDIO");
    expect(silenceBlocker(asset({ missing: true }), clip())).toBe("VIDEO_EDITOR_SILENCE_NO_AUDIO");
    expect(silenceBlocker(asset(), clip({ reverse: true }))).toBe("VIDEO_EDITOR_SILENCE_REVERSED");
    expect(silenceBlocker(asset({ bytes: PEAK_MAX_BYTES + 1 }), clip())).toBe("VIDEO_EDITOR_SILENCE_TOO_LARGE");
    expect(silenceBlocker(asset({ duration: PEAK_MAX_SECONDS + 1 }), clip())).toBe("VIDEO_EDITOR_SILENCE_TOO_LARGE");
    expect(silenceBlocker(asset({ duration: null }), clip())).toBeNull();
    expect(silenceBlocker(asset({ kind: "video" }), clip())).toBeNull();
  });
});

describe("analyzeClipSilence", () => {
  const resolve = async () => "https://example.test/a.wav";

  test("decodes at the analysis rate and returns spans in timeline seconds", async () => {
    const env = browser([tone(4, 0, 1)]);
    const spans = await analyzeClipSilence({
      source: { browser: env.window, resolve },
      asset: asset(),
      clip: clip({ start: 10 }),
      settings: SILENCE_DEFAULTS,
    });
    expect(env.rates).toEqual([SILENCE_ANALYSIS_RATE]);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.start).toBeCloseTo(11.1, 1);
    expect(spans[0]!.end).toBe(14);
  });

  test("throws the blocker code before touching the browser", async () => {
    let resolved = 0;
    await expect(
      analyzeClipSilence({
        source: { browser: browser([]).window, resolve: async () => ((resolved += 1), "x") },
        asset: asset(),
        clip: clip({ reverse: true }),
        settings: SILENCE_DEFAULTS,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_SILENCE_REVERSED");
    expect(resolved).toBe(0);
  });

  test("an aborted signal cancels, before or after the decode", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      analyzeClipSilence({
        source: { browser: browser([tone(4, 0, 1)]).window, resolve },
        asset: asset(),
        clip: clip(),
        settings: SILENCE_DEFAULTS,
        signal: controller.signal,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_SILENCE_CANCELLED");

    const late = new AbortController();
    const env = browser([tone(4, 0, 1)]);
    const inner = env.window.OfflineAudioContext as unknown as { prototype: { decodeAudioData(): Promise<unknown> } };
    const original = inner.prototype.decodeAudioData;
    inner.prototype.decodeAudioData = async function () {
      late.abort();
      return original.call(this);
    };
    await expect(
      analyzeClipSilence({
        source: { browser: env.window, resolve },
        asset: asset(),
        clip: clip(),
        settings: SILENCE_DEFAULTS,
        signal: late.signal,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_SILENCE_CANCELLED");
  });

  test("a decode with no channels or no samples is reported as no audio", async () => {
    for (const channels of [[], [new Float32Array(0)]]) {
      await expect(
        analyzeClipSilence({
          source: { browser: browser(channels).window, resolve },
          asset: asset(),
          clip: clip(),
          settings: SILENCE_DEFAULTS,
        }),
      ).rejects.toThrow("VIDEO_EDITOR_SILENCE_NO_AUDIO");
    }
  });

  test("a browser without audio decoding fails with the audio code", async () => {
    await expect(
      analyzeClipSilence({
        source: { browser: {} as BrowserWindow, resolve },
        asset: asset(),
        clip: clip(),
        settings: SILENCE_DEFAULTS,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_AUDIO_UNSUPPORTED");
  });
});
