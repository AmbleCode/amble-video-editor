import { describe, expect, test } from "vitest";
import {
  EXPORT_LIMITS,
  EXPORT_PRESETS,
  estimateExport,
  estimateExportSeconds,
  exportOptionFields,
  exportPresetById,
  fitPixels,
  formatBytes,
  formatDuration,
  resolveExportOptions,
} from "./export-options";
import { z } from "zod";

const project = { width: 1920, height: 1080, fps: 30, duration: 20 };
const OPTIONS = "VIDEO_EDITOR_EXPORT_OPTIONS";
const RANGE = "VIDEO_EDITOR_EXPORT_RANGE";

describe("export presets", () => {
  test("ids are unique, lookups work and every preset is inside the limits", () => {
    const ids = EXPORT_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(exportPresetById("nope")).toBeNull();
    for (const preset of EXPORT_PRESETS) {
      expect(exportPresetById(preset.id)).toBe(preset);
      if (preset.width !== null && preset.height !== null) {
        expect(preset.width * preset.height).toBeLessThanOrEqual(EXPORT_LIMITS.maxPixels);
      }
      expect(preset.videoBitrate).toBeGreaterThanOrEqual(EXPORT_LIMITS.videoBitrate[0]);
      expect(preset.videoBitrate).toBeLessThanOrEqual(EXPORT_LIMITS.videoBitrate[1]);
      expect(preset.audioBitrate).toBeGreaterThanOrEqual(EXPORT_LIMITS.audioBitrate[0]);
      expect(preset.audioBitrate).toBeLessThanOrEqual(EXPORT_LIMITS.audioBitrate[1]);
      if (preset.fps !== null) expect(Number.isInteger(preset.fps)).toBe(true);
    }
  });

  test("every preset resolves against a normal project", () => {
    for (const preset of EXPORT_PRESETS) {
      const resolved = resolveExportOptions({ preset: preset.id }, project);
      expect(resolved.preset).toBe(preset.id);
      expect(resolved.width % 2).toBe(0);
      expect(resolved.height % 2).toBe(0);
    }
  });
});

describe("resolveExportOptions", () => {
  test("defaults follow the project and carry no bitrates the caller did not choose", () => {
    const resolved = resolveExportOptions({}, project);
    expect(resolved).toEqual({ width: 1920, height: 1080, fps: 30, duration: 20 });
  });

  test("the project preset sets no bitrate", () => {
    const resolved = resolveExportOptions({ preset: "project" }, project);
    expect(resolved.videoBitrate).toBeUndefined();
    expect(resolved.audioBitrate).toBeUndefined();
  });

  test("explicit values win over a preset", () => {
    const other = EXPORT_PRESETS.find((preset) => preset.id !== "project")!;
    const resolved = resolveExportOptions(
      { preset: other.id, width: 640, height: 360, fps: 12, videoBitrate: 500_000 },
      project,
    );
    expect(resolved).toMatchObject({ width: 640, height: 360, fps: 12, videoBitrate: 500_000 });
    expect(resolved.audioBitrate).toBe(other.audioBitrate);
  });

  test("an oversize project canvas is fitted under the pixel cap with even sides", () => {
    const resolved = resolveExportOptions({}, { ...project, width: 7680, height: 4320 });
    expect(resolved.width * resolved.height).toBeLessThanOrEqual(EXPORT_LIMITS.maxPixels + 4 * resolved.width);
    expect(resolved.width % 2).toBe(0);
    expect(resolved.height % 2).toBe(0);
    expect(resolved.width / resolved.height).toBeCloseTo(16 / 9, 1);
  });

  test("rejects an unknown preset, a lone side and out-of-range sizes", () => {
    expect(() => resolveExportOptions({ preset: "unknown" }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ width: 640 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ height: 640 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ width: 100, height: 360 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ width: 7681, height: 360 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ width: 641.5, height: 360 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ width: 7680, height: 4320 }, project)).toThrow(OPTIONS);
  });

  test("rejects fps and bitrates outside their bounds, accepts the edges", () => {
    expect(() => resolveExportOptions({ fps: 0 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ fps: 61 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ fps: 29.97 }, project)).toThrow(OPTIONS);
    expect(resolveExportOptions({ fps: 1 }, project).fps).toBe(1);
    expect(resolveExportOptions({ fps: 60 }, project).fps).toBe(60);
    expect(() => resolveExportOptions({ videoBitrate: 99_999 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ videoBitrate: 100_000_001 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ audioBitrate: 31_999 }, project)).toThrow(OPTIONS);
    expect(() => resolveExportOptions({ audioBitrate: 512_001 }, project)).toThrow(OPTIONS);
    expect(
      resolveExportOptions({ videoBitrate: 100_000, audioBitrate: 32_000 }, project),
    ).toMatchObject({ videoBitrate: 100_000, audioBitrate: 32_000 });
  });

  test("a range is rounded to milliseconds, clamped to the end and reports its length", () => {
    const resolved = resolveExportOptions({ range: { in: 1.0004, out: 5.2504 } }, project);
    expect(resolved.range).toEqual({ in: 1, out: 5.25 });
    expect(resolved.duration).toBe(4.25);
    const edge = resolveExportOptions({ range: { in: 19, out: 20.0004 } }, project);
    expect(edge.range).toEqual({ in: 19, out: 20 });
    expect(edge.duration).toBe(1);
  });

  test("rejects a range that is too short, backwards, negative or past the end", () => {
    for (const range of [
      { in: 1, out: 1.05 },
      { in: 5, out: 4 },
      { in: -1, out: 3 },
      { in: 10, out: 21 },
      { in: Number.NaN, out: 3 },
    ])
      expect(() => resolveExportOptions({ range }, project), JSON.stringify(range)).toThrow(RANGE);
    expect(resolveExportOptions({ range: { in: 0, out: 0.1 } }, project).duration).toBe(0.1);
  });

  test("refuses an export whose estimate would pass 90% of the byte cap", () => {
    expect(() =>
      resolveExportOptions({ videoBitrate: 100_000_000 }, { ...project, duration: 600 }),
    ).toThrow(OPTIONS);
  });
});

describe("fitPixels, estimates and formatting", () => {
  test("fitPixels keeps small canvases and rounds odd sides to even", () => {
    expect(fitPixels(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(fitPixels(1281, 721)).toEqual({ width: 1282, height: 722 });
    expect(fitPixels(10, 10)).toEqual({ width: 10, height: 10 });
    expect(fitPixels(1, 1)).toEqual({ width: 2, height: 2 });
  });

  test("estimateExport scales with duration and never goes negative", () => {
    expect(estimateExport({ duration: 0, videoBitrate: 8e6, audioBitrate: 192e3 }).bytes).toBe(0);
    expect(estimateExport({ duration: -5, videoBitrate: 8e6, audioBitrate: 192e3 }).bytes).toBe(0);
    const one = estimateExport({ duration: 1, videoBitrate: 8_000_000, audioBitrate: 0 }).bytes;
    expect(one).toBe(Math.ceil(1_000_000 * 1.03));
    expect(estimateExport({ duration: 2, videoBitrate: 8e6, audioBitrate: 0 }).bytes).toBeGreaterThan(one);
  });

  test("estimateExportSeconds: real time adds a margin, the fast path scales with pixels", () => {
    expect(estimateExportSeconds({ duration: 10, pixels: 1, engine: "realtime" })).toBe(12);
    expect(estimateExportSeconds({ duration: 0, pixels: 1, engine: "realtime" })).toBe(2);
    const hd = estimateExportSeconds({ duration: 100, pixels: 1920 * 1080, engine: "fast" });
    const uhd = estimateExportSeconds({ duration: 100, pixels: 3840 * 2160, engine: "fast" });
    expect(hd).toBe(37);
    expect(uhd).toBeGreaterThan(hd);
    expect(estimateExportSeconds({ duration: 0, pixels: 10, engine: "fast" })).toBe(2);
  });

  test("formatBytes and formatDuration pick the unit at the boundaries", () => {
    expect(formatBytes(0)).toBe("1 KiB");
    expect(formatBytes(2048)).toBe("2 KiB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MiB");
    expect(formatBytes(1024 ** 3)).toBe("1.0 GiB");
    expect(formatDuration(-3)).toBe("0s");
    expect(formatDuration(59.4)).toBe("59s");
    expect(formatDuration(60)).toBe("1m 00s");
    expect(formatDuration(125)).toBe("2m 05s");
  });

  test("the zod fields enforce the same bounds as the resolver", () => {
    const schema = z.strictObject(exportOptionFields);
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ preset: "Bad Id" }).success).toBe(false);
    expect(schema.safeParse({ width: 159 }).success).toBe(false);
    expect(schema.safeParse({ width: 160, height: 4320 }).success).toBe(true);
    expect(schema.safeParse({ videoBitrate: 99_999 }).success).toBe(false);
    expect(schema.safeParse({ range: { in: 0, out: 1 }, extra: 1 }).success).toBe(false);
  });
});
