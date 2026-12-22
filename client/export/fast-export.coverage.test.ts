import { describe, expect, test } from "vitest";
import type { BrowserWindow } from "../dom";
import { aacConfig, opusHead, planFastExport } from "./fast-export";

function browser(supported: (codec: string) => boolean | "throw") {
  const seen: Array<Record<string, unknown>> = [];
  return {
    seen,
    window: {
      VideoFrame: class {},
      VideoEncoder: {
        isConfigSupported: async (config: Record<string, unknown>) => {
          seen.push(config);
          const verdict = supported(String(config.codec));
          if (verdict === "throw") throw new Error("nope");
          return { supported: verdict };
        },
      },
    } as unknown as BrowserWindow,
  };
}

const options = { width: 1920, height: 1080, fps: 30, videoBitrate: 8_000_000 };

describe("planFastExport", () => {
  test("is null without WebCodecs", async () => {
    expect(await planFastExport(null, options)).toBeNull();
    expect(await planFastExport({} as BrowserWindow, options)).toBeNull();
    expect(
      await planFastExport({ VideoEncoder: { isConfigSupported: async () => ({}) } } as unknown as BrowserWindow, options),
    ).toBeNull();
  });

  test("webm prefers VP9 at the level for the size, then VP8", async () => {
    const hd = browser(() => true);
    expect(await planFastExport(hd.window, options)).toMatchObject({
      container: "webm",
      videoCodec: "vp09.00.40.08",
      mux: "V_VP9",
    });
    const uhd = browser(() => true);
    expect((await planFastExport(uhd.window, { ...options, width: 3840, height: 2160 }))?.videoCodec).toBe(
      "vp09.00.50.08",
    );
    const old = browser((codec) => codec === "vp8");
    expect(await planFastExport(old.window, options)).toMatchObject({ videoCodec: "vp8", mux: "V_VP8" });
  });

  test("mp4 walks the H.264 profiles best first and asks for avc framing", async () => {
    const only = browser((codec) => codec === "avc1.4d0028");
    const plan = await planFastExport(only.window, options, "mp4");
    expect(plan).toMatchObject({ container: "mp4", videoCodec: "avc1.4d0028" });
    expect(only.seen.map((c) => c.codec)).toEqual(["avc1.640028", "avc1.4d0028"]);
    expect(only.seen[0]).toMatchObject({ avc: { format: "avc" }, framerate: 30, bitrate: 8_000_000 });
    const uhd = browser(() => true);
    expect((await planFastExport(uhd.window, { ...options, width: 3840, height: 2160 }, "mp4"))?.videoCodec).toBe(
      "avc1.640033",
    );
  });

  test("a throwing or unsupported probe moves on, and none supported is null", async () => {
    const flaky = browser((codec) => (codec.startsWith("vp09") ? "throw" : true));
    expect((await planFastExport(flaky.window, options))?.videoCodec).toBe("vp8");
    expect(await planFastExport(browser(() => false).window, options, "mp4")).toBeNull();
  });
});

describe("codec headers", () => {
  test("opusHead is the 19 byte identification header", () => {
    const head = opusHead(2, 48000);
    expect(head).toHaveLength(19);
    expect(new TextDecoder().decode(head.subarray(0, 8))).toBe("OpusHead");
    expect(head[8]).toBe(1);
    expect(head[9]).toBe(2);
    const view = new DataView(head.buffer);
    expect(view.getUint16(10, true)).toBe(312);
    expect(view.getUint32(12, true)).toBe(48000);
    expect(head[16]).toBe(0);
  });

  test("aacConfig writes AAC-LC with the sample rate index and channels", () => {
    expect([...aacConfig(44100, 2)]).toEqual([0x12, 0x10]);
    expect([...aacConfig(48000, 2)]).toEqual([0x11, 0x90]);
    expect([...aacConfig(48000, 1)]).toEqual([0x11, 0x88]);
    expect([...aacConfig(8000, 1)]).toEqual([0x15, 0x88]);
  });
});

describe("aacConfig for rates outside the standard table", () => {
  test("uses the explicit-rate escape instead of the 96 kHz index", () => {
    // object type 2, index 15, rate 47999 (0x00bb7f), 2 channels
    const config = aacConfig(47999, 2);
    expect(config.length).toBe(5);
    const bits = [...config].reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
    expect(Number((bits >> 35n) & 0x1fn)).toBe(2);
    expect(Number((bits >> 31n) & 0xfn)).toBe(15);
    expect(Number((bits >> 7n) & 0xffffffn)).toBe(47999);
    expect(Number((bits >> 3n) & 0xfn)).toBe(2);
    expect([...config]).not.toEqual([...aacConfig(96000, 2)]);
  });
});
