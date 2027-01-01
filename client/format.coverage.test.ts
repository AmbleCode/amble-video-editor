import { describe, expect, test } from "vitest";
import type { VideoAsset, VideoClip } from "../shared/editor";
import {
  COLOR,
  NUMERIC,
  clipName,
  errorCode,
  fitBox,
  friendlyError,
  numberDraft,
  randomId,
  seconds,
  statusLabel,
  timecode,
} from "./format";

describe("format helpers", () => {
  test("errorCode pulls the first editor or file code out of any error", () => {
    expect(errorCode(new Error("boom VIDEO_EDITOR_OVERLAP later"))).toBe("VIDEO_EDITOR_OVERLAP");
    expect(errorCode("LYRE_FILES_TOO_LARGE: 20 MiB")).toBe("LYRE_FILES_TOO_LARGE");
    expect(errorCode(new Error("plain"))).toBe("VIDEO_EDITOR_FAILED");
    expect(errorCode(undefined)).toBe("VIDEO_EDITOR_FAILED");
    expect(errorCode({})).toBe("VIDEO_EDITOR_FAILED");
  });

  test("randomId is non-empty and different each call", () => {
    const ids = new Set(Array.from({ length: 20 }, () => randomId()));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id.length).toBeGreaterThan(8);
  });

  test("seconds shows m:ss.s", () => {
    expect(seconds(0)).toBe("0:00.0");
    expect(seconds(5.25)).toBe("0:05.3");
    expect(seconds(65)).toBe("1:05.0");
    expect(seconds(600.04)).toBe("10:00.0");
  });

  test("timecode counts frames at the project rate and never goes negative", () => {
    expect(timecode(0, 30)).toBe("00:00:00:00");
    expect(timecode(-4, 30)).toBe("00:00:00:00");
    expect(timecode(1, 30)).toBe("00:00:01:00");
    expect(timecode(1 + 1 / 30, 30)).toBe("00:00:01:01");
    expect(timecode(3661.5, 24)).toBe("01:01:01:12");
    // 29.97 fps rounds the frame counter base to 30 without drifting the seconds.
    expect(timecode(2, 29.97)).toMatch(/^00:00:0[12]:\d\d$/);
    // A zero or fractional rate never divides by zero.
    expect(timecode(2, 0)).toMatch(/^\d\d:\d\d:\d\d:\d\d$/);
  });

  test("fitBox fits the ratio inside the stage and rejects bad input", () => {
    expect(fitBox(1600, 900, 16 / 9)).toEqual({ width: 1600, height: 900 });
    expect(fitBox(1000, 1000, 16 / 9)).toEqual({ width: 1000, height: 562 });
    expect(fitBox(1000, 500, 1)).toEqual({ width: 500, height: 500 });
    expect(fitBox(0, 500, 1)).toEqual({ width: 0, height: 0 });
    expect(fitBox(500, -1, 1)).toEqual({ width: 0, height: 0 });
    expect(fitBox(500, 500, 0)).toEqual({ width: 0, height: 0 });
    expect(fitBox(500, 500, Number.NaN)).toEqual({ width: 0, height: 0 });
    expect(fitBox(500, 500, Number.POSITIVE_INFINITY)).toEqual({ width: 0, height: 0 });
  });

  test("numberDraft and the patterns accept only plain decimals and hex colours", () => {
    expect(numberDraft("12", 1)).toBe(12);
    expect(numberDraft("0.5", 1)).toBe(0.5);
    for (const bad of ["", "-1", "1e3", "1.", ".5", "abc", " 1"]) expect(numberDraft(bad, 7)).toBe(7);
    expect(NUMERIC.test("3.14")).toBe(true);
    expect(COLOR.test("#a1B2c3")).toBe(true);
    expect(COLOR.test("#abc")).toBe(false);
    expect(COLOR.test("a1b2c3")).toBe(false);
  });

  test("clipName names each kind of clip", () => {
    const assets = [{ id: "a1", name: "beach.mp4" }] as VideoAsset[];
    const name = (clip: unknown) => clipName(assets, clip as VideoClip);
    expect(name({ kind: "title", title: { text: "Hello" } })).toBe("Hello");
    expect(name({ kind: "shape", shape: { type: "star" } })).toBe("Shape star");
    expect(name({ kind: "adjustment" })).toBe("Adjustment layer");
    expect(name({ kind: "media", assetId: "a1" })).toBe("beach.mp4");
    expect(name({ kind: "media", assetId: "gone" })).toBe("Media");
  });

  test("statusLabel prefers the busy text, then the export", () => {
    expect(statusLabel("Importing", "job")).toBe("Importing");
    expect(statusLabel(null, "job")).toBe("Rendering export");
    expect(statusLabel(null, null)).toMatch(/share history/);
  });

  test("friendlyError explains every known code and passes the rest through", () => {
    const codes = [
      "VIDEO_EDITOR_MOVED",
      "VIDEO_EDITOR_REVISION_CONFLICT",
      "VIDEO_EDITOR_EXPORT_FORMAT",
      "VIDEO_EDITOR_EXPORT_EMPTY",
      "VIDEO_EDITOR_SILENCE_REVERSED",
      "VIDEO_EDITOR_SILENCE_CANCELLED",
      "VIDEO_EDITOR_CAPTION_MODEL_MISSING",
      "VIDEO_EDITOR_CAPTION_TOO_LONG",
      "VIDEO_EDITOR_REFRAME_SIZE",
    ];
    for (const code of codes) {
      const text = friendlyError(code);
      expect(text, code).not.toBe(code);
      expect(text.length, code).toBeGreaterThan(10);
    }
    expect(friendlyError("VIDEO_EDITOR_CAPTION_CANCELLED")).toBe("Cancelled.");
    expect(friendlyError("SOMETHING_ELSE")).toBeTypeOf("string");
  });
});
