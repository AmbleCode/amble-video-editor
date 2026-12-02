import { describe, expect, test } from "vitest";
import { defaultEditorDocument, type EditorDocument } from "../../shared/editor";
import { EXPORT_PRESETS, estimateExport, exportPresetById } from "../../shared/export-options";
import { rowState, stepsToEntry } from "../history";
import { buildExportModel, choosePreset, initialChoices } from "./dialog-model";
import {
  chooseFormat,
  exportMime,
  frameLayout,
  probeExportSupport,
  type ExportSupport,
} from "./formats";
import { requestFromJob } from "./types";

function document(extra: Partial<EditorDocument> = {}): EditorDocument {
  const base = defaultEditorDocument("2026-11-02T00:00:00.000Z");
  return {
    ...base,
    clips: [
      {
        id: "t",
        kind: "title",
        trackId: "T1",
        title: {
          text: "Hi",
          fontSize: 64,
          color: "#ffffff",
          background: "#000000",
          position: "bottom",
        },
        start: 0,
        duration: 30,
        inPoint: 0,
        opacity: 1,
        volume: 0,
        muted: true,
      },
    ],
    ...extra,
  };
}

function browser(types: string[]) {
  return { MediaRecorder: { isTypeSupported: (type: string) => types.includes(type) } } as never;
}

const BOTH: ExportSupport = {
  formats: ["webm", "mp4"],
  mimes: { webm: "video/webm", mp4: "video/mp4" },
  fast: false,
};
const WEBM_ONLY: ExportSupport = { formats: ["webm"], mimes: { webm: "video/webm" }, fast: false };

describe("capability probe", () => {
  test("offers only containers MediaRecorder reports", () => {
    expect(probeExportSupport(browser(["video/webm;codecs=vp9,opus"])).formats).toEqual(["webm"]);
    expect(probeExportSupport(browser(["video/mp4"])).formats).toEqual(["mp4"]);
    expect(
      probeExportSupport(browser(["video/webm", "video/mp4;codecs=avc1.42E01E"])).formats,
    ).toEqual(["webm", "mp4"]);
    expect(probeExportSupport(browser([])).formats).toEqual([]);
    expect(probeExportSupport(null).formats).toEqual([]);
    expect(probeExportSupport({} as never).formats).toEqual([]);
  });

  test("picks the first codec string the browser accepts", () => {
    expect(exportMime(browser(["video/webm;codecs=vp8,opus", "video/webm"]), "webm")).toBe(
      "video/webm;codecs=vp8,opus",
    );
    expect(exportMime(browser(["video/webm"]), "mp4")).toBeNull();
  });

  test("a preferred MP4 falls back to WebM when MP4 is missing, and to nothing when both are", () => {
    expect(chooseFormat(BOTH, "mp4")).toBe("mp4");
    expect(chooseFormat(WEBM_ONLY, "mp4")).toBe("webm");
    expect(chooseFormat({ formats: [], mimes: {}, fast: false }, "webm")).toBeNull();
  });
});

describe("export dialog model", () => {
  test("defaults reproduce the project's own export", () => {
    const model = buildExportModel(document(), initialChoices(WEBM_ONLY), WEBM_ONLY);
    expect(model).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 30,
      duration: 30,
      error: null,
      format: "webm",
    });
    expect(model.request.preset).toBe("project");
  });

  test("a vertical preset sets size, fps and bitrates and flags the letterbox", () => {
    const preset = exportPresetById("vertical-9x16")!;
    const choices = choosePreset(initialChoices(BOTH), preset, BOTH);
    expect(choices.format).toBe("mp4");
    const model = buildExportModel(document(), choices, BOTH);
    expect(model).toMatchObject({ width: 1080, height: 1920, letterboxed: true, error: null });
    expect(model.request.fps).toBe(30);
    const aligned = buildExportModel(document({ width: 1080, height: 1920 }), choices, BOTH);
    expect(aligned.letterboxed).toBe(false);
  });

  test("the range option exports only the work range and shortens the estimate", () => {
    const withRange = document({ range: { in: 5, out: 15 } });
    const off = buildExportModel(withRange, initialChoices(BOTH), BOTH);
    const on = buildExportModel(withRange, { ...initialChoices(BOTH), useRange: true }, BOTH);
    expect(off.duration).toBe(30);
    expect(on.duration).toBe(10);
    expect(on.request.range).toEqual({ in: 5, out: 15 });
    expect(on.estimatedBytes).toBeLessThan(off.estimatedBytes);
    // No range stored on the document: the toggle has nothing to apply.
    expect(
      buildExportModel(document(), { ...initialChoices(BOTH), useRange: true }, BOTH).request.range,
    ).toBeUndefined();
  });

  test("invalid input is reported with a code, not sent", () => {
    const base = initialChoices(BOTH);
    expect(buildExportModel(document(), { ...base, customWidth: "1280" }, BOTH).error).toBe(
      "VIDEO_EDITOR_EXPORT_OPTIONS",
    );
    expect(
      buildExportModel(document(), { ...base, customWidth: "9000", customHeight: "9000" }, BOTH)
        .error,
    ).toBe("VIDEO_EDITOR_EXPORT_OPTIONS");
    expect(buildExportModel(document(), { ...base, videoMbps: "abc" }, BOTH).error).toBe(
      "VIDEO_EDITOR_EXPORT_OPTIONS",
    );
    expect(buildExportModel(document(), { ...base, videoMbps: "0.00001" }, BOTH).error).toBe(
      "VIDEO_EDITOR_EXPORT_OPTIONS",
    );
    expect(buildExportModel(document({ clips: [] }), base, BOTH).error).toBe(
      "VIDEO_EDITOR_EXPORT_EMPTY",
    );
    expect(
      buildExportModel(
        document(),
        { ...base, format: null },
        { formats: [], mimes: {}, fast: false },
      ).error,
    ).toBe("VIDEO_EDITOR_EXPORT_FORMAT");
  });

  test("custom size and bitrates are carried in the request in bits", () => {
    const model = buildExportModel(
      document(),
      {
        ...initialChoices(BOTH),
        customWidth: "1281",
        customHeight: "721",
        videoMbps: "2.5",
        audioKbps: "128",
        fps: 24,
      },
      BOTH,
    );
    expect(model.error).toBeNull();
    expect(model).toMatchObject({ width: 1282, height: 722, fps: 24 });
    expect(model.request).toMatchObject({
      width: 1281,
      height: 721,
      videoBitrate: 2_500_000,
      audioBitrate: 128_000,
      fps: 24,
    });
  });

  test("every preset produces a valid model for a normal project", () => {
    for (const preset of EXPORT_PRESETS) {
      const model = buildExportModel(
        document(),
        choosePreset(initialChoices(BOTH), preset, BOTH),
        BOTH,
      );
      expect(model.error).toBeNull();
    }
  });

  test("the size estimate follows bitrate and length", () => {
    expect(
      estimateExport({ duration: 10, videoBitrate: 8_000_000, audioBitrate: 192_000 }).bytes,
    ).toBeGreaterThan(10_000_000);
    expect(estimateExport({ duration: 0, videoBitrate: 8_000_000, audioBitrate: 0 }).bytes).toBe(0);
  });
});

describe("frame layout and re-export", () => {
  test("letterboxes without stretching", () => {
    expect(frameLayout(1920, 1080, 1080, 1920)).toEqual({ x: 0, y: 656, width: 1080, height: 608 });
    expect(frameLayout(1080, 1080, 1920, 1080)).toEqual({
      x: 420,
      y: 0,
      width: 1080,
      height: 1080,
    });
    expect(frameLayout(1920, 1080, 1920, 1080)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
  });

  test("a stored job turns back into the request that made it", () => {
    const request = requestFromJob({
      id: "e",
      status: "completed",
      revision: 3,
      fps: 24,
      format: "webm",
      preset: "web-720p",
      width: 1280,
      height: 720,
      videoBitrate: 2_000_000,
      range: { in: 1, out: 4 },
      createdAt: "x",
      updatedAt: "x",
      claimedBy: null,
      progress: 1,
      output: null,
      error: null,
    });
    expect(request).toEqual({
      preset: "web-720p",
      width: 1280,
      height: 720,
      fps: 24,
      videoBitrate: 2_000_000,
      range: { in: 1, out: 4 },
    });
  });
});

describe("history rows", () => {
  test("steps to land after an entry, and row states", () => {
    expect(stepsToEntry(5, 4)).toBe(0);
    expect(stepsToEntry(5, 1)).toBe(-3);
    expect(stepsToEntry(5, -1)).toBe(-5);
    expect(stepsToEntry(2, 4)).toBe(3);
    expect([0, 1, 2, 3].map((index) => rowState(2, index))).toEqual([
      "applied",
      "current",
      "undone",
      "undone",
    ]);
  });
});
