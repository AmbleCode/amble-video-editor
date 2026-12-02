import { describe, expect, test } from "vitest";
import type { EditorDocument } from "../../shared/editor";
import type { BrowserWindow } from "../dom";
import { documentWithVideo, fakeBrowser } from "./fake-browser.test-support";
import { exportComposition } from "./render-export";

// Behaviour of the in/out range on the render path, with the recording fake of the WebCodecs
// browser surface (fake-browser.test-support.ts). What is checked is which timeline moments
// get rendered, the timestamps handed to the encoder and the duration reported.

const run = (
  document: EditorDocument,
  options: { range?: { in: number; out: number }; fps?: number; browser: BrowserWindow },
) =>
  exportComposition({
    document,
    resolveUrl: async () => "blob:x",
    fps: options.fps ?? 10,
    format: "webm",
    width: 640,
    height: 360,
    browser: options.browser,
    ...(options.range ? { range: options.range } : {}),
  });

describe("range-limited export", () => {
  test("renders only the range, with timestamps starting at zero", async () => {
    const { browser, recorded } = fakeBrowser();
    const result = await run(documentWithVideo(10), { range: { in: 2, out: 3.5 }, browser });
    expect(result.duration).toBeCloseTo(1.5, 9);
    expect(recorded.timestamps).toHaveLength(15);
    expect(recorded.timestamps[0]).toBe(0);
    expect(recorded.timestamps.at(-1)).toBe(1_400_000);
    // The media element was only ever sought inside the range.
    const seeks = recorded.videos.flatMap((video) => video.seeks);
    expect(seeks.length).toBeGreaterThan(0);
    expect(Math.min(...seeks)).toBeGreaterThanOrEqual(2 - 1e-9);
    expect(Math.max(...seeks)).toBeLessThan(3.5 + 1e-9);
    expect(recorded.closedFrames).toBe(15);
    expect(result.mime).toBe("video/webm");
  });

  test("without a range the whole project is rendered", async () => {
    const { browser, recorded } = fakeBrowser();
    const result = await run(documentWithVideo(2), { browser });
    expect(result.duration).toBe(2);
    expect(recorded.timestamps).toHaveLength(20);
    expect(recorded.timestamps[0]).toBe(0);
  });

  test("a range is clipped to the project end", async () => {
    const { browser, recorded } = fakeBrowser();
    const result = await run(documentWithVideo(4), { range: { in: 3, out: 99 }, browser });
    expect(result.duration).toBe(1);
    expect(recorded.timestamps).toHaveLength(10);
  });

  test("a range that is empty or past the end is refused before anything renders", async () => {
    for (const range of [
      { in: 5, out: 5 },
      { in: 6, out: 9 },
      { in: 3, out: 2 },
    ]) {
      const { browser, recorded } = fakeBrowser();
      await expect(run(documentWithVideo(4), { range, browser })).rejects.toThrow(
        "VIDEO_EDITOR_EXPORT_EMPTY",
      );
      expect(recorded.timestamps).toHaveLength(0);
    }
  });
});
