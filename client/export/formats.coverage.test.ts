import { describe, expect, test } from "vitest";
import type { BrowserWindow } from "../dom";
import {
  chooseFormat,
  exportMime,
  frameLayout,
  probeExportSupport,
  withFastFormats,
  type ExportSupport,
} from "./formats";

const only = (...types: string[]) =>
  ({ MediaRecorder: { isTypeSupported: (t: string) => types.includes(t) } }) as unknown as BrowserWindow;

describe("export format support", () => {
  test("exportMime returns the first supported candidate, or null", () => {
    expect(exportMime(only("video/webm;codecs=vp8,opus", "video/webm"), "webm")).toBe("video/webm;codecs=vp8,opus");
    expect(exportMime(only("video/mp4"), "mp4")).toBe("video/mp4");
    expect(exportMime(only("video/mp4"), "webm")).toBeNull();
    expect(exportMime({} as BrowserWindow, "webm")).toBeNull();
  });

  test("probeExportSupport lists webm before mp4 and carries the fast flag", () => {
    const both = probeExportSupport(only("video/mp4", "video/webm"), true);
    expect(both.formats).toEqual(["webm", "mp4"]);
    expect(both.fast).toBe(true);
    expect(both.mimes).toEqual({ webm: "video/webm", mp4: "video/mp4" });
    expect(probeExportSupport(null)).toEqual({ formats: [], mimes: {}, fast: false });
    expect(probeExportSupport(only()).formats).toEqual([]);
  });

  test("withFastFormats adds formats the fast path can write, keeping order, and returns the same object when nothing changes", () => {
    const webmOnly: ExportSupport = { formats: ["webm"], mimes: { webm: "video/webm" }, fast: true };
    const widened = withFastFormats(webmOnly, { webm: false, mp4: true });
    expect(widened.formats).toEqual(["webm", "mp4"]);
    expect(widened.mimes.mp4).toBe("video/mp4");
    expect(widened.mimes.webm).toBe("video/webm");
    expect(withFastFormats(webmOnly, { webm: true, mp4: false })).toBe(webmOnly);

    const none: ExportSupport = { formats: [], mimes: {}, fast: true };
    expect(withFastFormats(none, { webm: true, mp4: true }).formats).toEqual(["webm", "mp4"]);
    expect(withFastFormats(none, { webm: false, mp4: false })).toBe(none);
  });

  test("chooseFormat falls back to the first available format", () => {
    const mp4Only: ExportSupport = { formats: ["mp4"], mimes: {}, fast: false };
    expect(chooseFormat(mp4Only, "webm")).toBe("mp4");
  });
});

describe("frameLayout", () => {
  test("the frame is never smaller than 2 px and always inside the output", () => {
    const layout = frameLayout(10_000, 10, 100, 100);
    expect(layout.height).toBeGreaterThanOrEqual(2);
    expect(layout.width).toBeLessThanOrEqual(100);
    expect(layout.x + layout.width).toBeLessThanOrEqual(100);
    expect(layout.y + layout.height).toBeLessThanOrEqual(100);
  });

  test("a square project pillarboxes in a wide output, centred", () => {
    expect(frameLayout(1000, 1000, 1920, 1080)).toEqual({ x: 420, y: 0, width: 1080, height: 1080 });
  });
});
