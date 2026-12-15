import { describe, expect, test, vi } from "vitest";
import {
  AAC_ASC,
  AVCC,
  documentWithVideo,
  fakeBrowser,
  type FakeOptions,
} from "./fake-browser.test-support";
import { boxes, parseTracks } from "./mp4-parse.test-support";

// A second of stereo silence stands in for the offline audio mix.
vi.mock("../audio/offline", () => ({
  renderOfflineMix: async () => ({
    buffer: {
      numberOfChannels: 2,
      length: 48_000,
      sampleRate: 48_000,
      duration: 1,
      getChannelData: () => new Float32Array(48_000),
    },
    sampleRate: 48_000,
    duration: 1,
    clipCount: 1,
  }),
}));

const mentionsFastEncoderFailure = (message: string) => message.includes("fast encoder failed");

const { exportComposition } = await import("./render-export");
const { aacConfig, planFastExport } = await import("./fast-export");
const { withFastFormats, probeExportSupport } = await import("./formats");

async function run(
  options: FakeOptions,
  input: {
    format?: "webm" | "mp4";
    range?: { in: number; out: number };
    width?: number;
    height?: number;
    duration?: number;
  } = {},
) {
  const { browser, recorded } = fakeBrowser(options);
  const warnings: string[] = [];
  const result = await exportComposition({
    document: documentWithVideo(input.duration ?? 1),
    resolveUrl: async () => "blob:x",
    fps: 10,
    format: input.format ?? "mp4",
    width: input.width ?? 640,
    height: input.height ?? 360,
    browser,
    onWarning: (message) => warnings.push(message),
    ...(input.range ? { range: input.range } : {}),
  });
  return { result, recorded, warnings, bytes: new Uint8Array(await result.blob.arrayBuffer()) };
}

describe("MP4 on the fast path", () => {
  test("H.264 frames become a seekable MP4 with the encoder's avcC and one sample per frame", async () => {
    const { result, recorded, bytes } = await run({});
    expect(result.mime).toBe("video/mp4");
    expect(result.blob.type).toBe("video/mp4");
    expect(recorded.configured[0]!.codec).toBe("avc1.640028");
    expect(recorded.configured[0]!.avc).toEqual({ format: "avc" });
    const { top, tracks } = parseTracks(bytes);
    expect(top.map((box) => box.type)).toEqual(["ftyp", "moov", "mdat"]);
    expect(tracks).toHaveLength(1); // no audio encoder in this browser
    expect(tracks[0]!.sizes).toHaveLength(10);
    expect(tracks[0]!.syncs).toEqual([1]); // keyframe every 2 s, one in 1 s
    expect(result.duration).toBe(1);
    // The avcC in the file is the one the encoder returned.
    const entry = tracks[0]!.entry;
    const avcC = boxes(bytes, entry.body + 78, entry.end).find((box) => box.type === "avcC")!;
    expect(Array.from(bytes.subarray(avcC.body, avcC.end))).toEqual(Array.from(AVCC));
  });

  test("4K output asks for the level 5.1 profile", async () => {
    const { browser } = fakeBrowser({});
    const plan = await planFastExport(
      browser,
      { width: 3840, height: 2160, fps: 30, videoBitrate: 20_000_000 },
      "mp4",
    );
    expect(plan?.videoCodec).toBe("avc1.640033");
    expect(plan?.container).toBe("mp4");
  });

  test("falls back through the H.264 profiles the browser accepts", async () => {
    const { browser } = fakeBrowser({ videoCodecs: ["avc1.42001f"] });
    expect(
      (
        await planFastExport(
          browser,
          { width: 640, height: 360, fps: 30, videoBitrate: 1e6 },
          "mp4",
        )
      )?.videoCodec,
    ).toBe("avc1.42001f");
  });

  test("with an AAC encoder the MP4 carries AAC, with the encoder's AudioSpecificConfig", async () => {
    const { recorded, bytes, warnings } = await run({ audioCodecs: ["mp4a", "opus"] });
    expect(recorded.audioConfigured).toHaveLength(1);
    expect(recorded.audioConfigured[0]!.codec).toBe("mp4a.40.2");
    expect(recorded.audioConfigured[0]!.aac).toEqual({ format: "aac" });
    const { tracks } = parseTracks(bytes);
    expect(tracks.map((track) => track.handler)).toEqual(["vide", "soun"]);
    expect(tracks[1]!.entry.type).toBe("mp4a");
    expect(tracks[1]!.sizes).toHaveLength(10);
    expect(tracks[1]!.timescale).toBe(48_000);
    const esds = boxes(bytes, tracks[1]!.entry.body + 28, tracks[1]!.entry.end).find(
      (box) => box.type === "esds",
    )!;
    expect(Array.from(bytes.subarray(esds.body + 4, esds.end)).join(",")).toContain(
      [...AAC_ASC].join(","),
    );
    expect(warnings).toEqual([]);
  });

  test("without an AAC encoder the audio is Opus and the person is told", async () => {
    const { recorded, bytes, warnings } = await run({ audioCodecs: ["opus"] });
    expect(recorded.audioConfigured.map((config) => config.codec)).toEqual(["opus"]);
    expect(parseTracks(bytes).tracks[1]!.entry.type).toBe("Opus");
    expect(warnings.some((message) => message.includes("no AAC encoder"))).toBe(true);
  });

  test("with neither audio codec the video still exports and says audio is missing", async () => {
    const { bytes, warnings } = await run({ audioCodecs: ["flac"] });
    expect(parseTracks(bytes).tracks).toHaveLength(1);
    expect(warnings.some((message) => message.includes("no audio track"))).toBe(true);
  });

  test("a range exports only that span: sample counts and duration follow it", async () => {
    const { result, recorded, bytes } = await run(
      { audioCodecs: ["mp4a"] },
      { duration: 6, range: { in: 2, out: 4.5 } },
    );
    expect(result.duration).toBeCloseTo(2.5, 9);
    expect(recorded.timestamps).toHaveLength(25);
    expect(recorded.timestamps[0]).toBe(0);
    expect(parseTracks(bytes).tracks[0]!.sizes).toHaveLength(25);
  });

  test("WebM is unchanged and still chosen for the webm format", async () => {
    const { result, recorded } = await run({}, { format: "webm" });
    expect(result.mime).toBe("video/webm");
    expect(recorded.configured[0]!.codec.startsWith("vp09")).toBe(true);
    expect(recorded.configured[0]!.avc).toBeUndefined();
  });

  describe("when the fast path cannot finish there is no silent bad file", () => {
    // These browsers have no MediaRecorder, so a failed fast path ends in the format error.
    test("H.264 not supported", async () => {
      await expect(run({ videoCodecs: ["vp09"] })).rejects.toThrow("VIDEO_EDITOR_EXPORT_FORMAT");
      expect(
        await planFastExport(
          fakeBrowser({ videoCodecs: ["vp09"] }).browser,
          { width: 640, height: 360, fps: 30, videoBitrate: 1e6 },
          "mp4",
        ),
      ).toBeNull();
    });

    test("the encoder gives no avcC", async () => {
      const { browser } = fakeBrowser({ avcDescription: false });
      const warnings: string[] = [];
      await expect(
        exportComposition({
          document: documentWithVideo(1),
          resolveUrl: async () => "blob:x",
          fps: 10,
          format: "mp4",
          width: 640,
          height: 360,
          browser,
          onWarning: (message) => warnings.push(message),
        }),
      ).rejects.toThrow("VIDEO_EDITOR_EXPORT_FORMAT");
      expect(warnings.some(mentionsFastEncoderFailure)).toBe(true);
    });

    test("frames come back out of presentation order (B-frames)", async () => {
      await expect(run({ reorder: true })).rejects.toThrow("VIDEO_EDITOR_EXPORT_FORMAT");
    });
  });
});

describe("format availability", () => {
  const recorderOnlyWebm = probeExportSupport({
    MediaRecorder: { isTypeSupported: (type: string) => type.startsWith("video/webm") },
  } as never);

  test("MP4 is offered when only the WebCodecs path can write it, in WebM-then-MP4 order", () => {
    expect(recorderOnlyWebm.formats).toEqual(["webm"]);
    const merged = withFastFormats(recorderOnlyWebm, { webm: false, mp4: true });
    expect(merged.formats).toEqual(["webm", "mp4"]);
    expect(merged.mimes.mp4).toBe("video/mp4");
    expect(merged.mimes.webm).toBe(recorderOnlyWebm.mimes.webm);
  });

  test("nothing changes when the fast path adds no format", () => {
    expect(withFastFormats(recorderOnlyWebm, { webm: true, mp4: false })).toBe(recorderOnlyWebm);
  });
});

test("aacConfig builds an AAC-LC AudioSpecificConfig", () => {
  expect(Array.from(aacConfig(48_000, 2))).toEqual([0x11, 0x90]);
  expect(Array.from(aacConfig(44_100, 2))).toEqual([0x12, 0x10]);
  expect(Array.from(aacConfig(44_100, 1))).toEqual([0x12, 0x08]);
});
