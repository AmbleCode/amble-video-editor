import { describe, expect, test } from "vitest";
import {
  ZOOM_MAX_PPS,
  anchoredScroll,
  buildRulerTicks,
  chooseTickPlan,
  clampPps,
  contentSeconds,
  effectivePps,
  fitPps,
  fitSpan,
  formatRulerLabel,
  ppsToSlider,
  revealScroll,
  sliderToPps,
  stepZoom,
  timeToX,
  xToTime,
  zoomBounds,
} from "./scale";

describe("time and pixel mapping", () => {
  test("round-trips and treats a zero scale as zero time", () => {
    expect(timeToX(2.5, 40)).toBe(100);
    expect(xToTime(100, 40)).toBe(2.5);
    expect(xToTime(100, 0)).toBe(0);
  });

  test("fit shows the whole project with a tail and never less than ten seconds", () => {
    expect(fitSpan(0)).toBe(10);
    expect(fitSpan(30)).toBe(32);
    expect(fitPps(640, 30)).toBeCloseTo(20);
    expect(fitPps(0, 30)).toBe(40);
  });

  test("zoom is bounded by fit and the frame-level maximum", () => {
    const fit = 20;
    expect(zoomBounds(fit)).toEqual({ min: 20, max: ZOOM_MAX_PPS });
    expect(clampPps(5, fit)).toBe(20);
    expect(clampPps(9999, fit)).toBe(ZOOM_MAX_PPS);
    expect(clampPps(Number.NaN, fit)).toBe(20);
    expect(effectivePps(null, 640, 30)).toBeCloseTo(20);
    expect(effectivePps(100, 640, 30)).toBe(100);
    expect(effectivePps(1, 640, 30)).toBeCloseTo(20);
  });

  test("zoom steps multiply, and zooming out at the fit scale returns to fit (null)", () => {
    expect(stepZoom(20, 20, 1)).toBeCloseTo(25);
    expect(stepZoom(25, 20, -1)).toBeNull();
    expect(stepZoom(100, 20, -1)).toBeCloseTo(80);
    expect(stepZoom(399, 20, 1)).toBe(ZOOM_MAX_PPS);
  });

  test("the slider is logarithmic and inverts exactly", () => {
    const bounds = zoomBounds(10);
    expect(ppsToSlider(10, bounds)).toBe(0);
    expect(ppsToSlider(ZOOM_MAX_PPS, bounds)).toBe(1);
    expect(sliderToPps(0.5, bounds)).toBeCloseTo(Math.sqrt(10 * ZOOM_MAX_PPS));
    for (const pps of [12, 40, 150, 399]) {
      expect(sliderToPps(ppsToSlider(pps, bounds), bounds)).toBeCloseTo(pps);
    }
  });

  test("content is exactly the viewport at fit, and has room past the end when zoomed in", () => {
    const fit = fitPps(640, 30);
    expect(contentSeconds(30, 640, fit) * fit).toBeCloseTo(640);
    expect(contentSeconds(30, 640, 21)).toBeGreaterThan(30 + 2);
    expect(contentSeconds(30, 640, 100)).toBeGreaterThanOrEqual(30 + 2);
  });

  test("zooming keeps the anchored time under the same screen position", () => {
    // Time 12 s sat 100 px into the viewport; after zooming it must still sit there.
    expect(anchoredScroll(12, 100, 80)).toBe(12 * 80 - 100);
    expect(anchoredScroll(0.5, 300, 40)).toBe(0);
  });

  test("reveal scrolls only when the playhead leaves the visible window", () => {
    expect(revealScroll(5, 40, 0, 640)).toBeNull();
    expect(revealScroll(30, 40, 0, 640)).toBe(30 * 40 - 160);
    expect(revealScroll(0, 40, 400, 640)).toBe(0);
    expect(revealScroll(5, 40, 0, 0)).toBeNull();
  });
});

describe("ruler ticks", () => {
  test("labels never get closer than the minimum spacing at any zoom", () => {
    for (const pps of [0.05, 0.3, 1, 4, 20, 80, 200, 400]) {
      const plan = chooseTickPlan(pps, 30);
      expect(plan.step * pps).toBeGreaterThanOrEqual(84 - 1e-9);
    }
  });

  test("zooming in moves from minutes to seconds to frames", () => {
    expect(chooseTickPlan(0.3, 30)).toMatchObject({ step: 300, frames: false });
    expect(chooseTickPlan(20, 30)).toMatchObject({ step: 5, frames: false });
    expect(chooseTickPlan(100, 30)).toMatchObject({ step: 1, frames: false });
    const fine = chooseTickPlan(400, 30);
    expect(fine.frames).toBe(true);
    expect(fine.step).toBeCloseTo(10 / 30);
  });

  test("labels use mm:ss, h:mm:ss and frame timecode", () => {
    const seconds = chooseTickPlan(20, 30);
    expect(formatRulerLabel(65, seconds, 30)).toBe("01:05");
    expect(formatRulerLabel(3725, seconds, 30)).toBe("1:02:05");
    const frames = chooseTickPlan(400, 30);
    expect(formatRulerLabel(2 + 5 / 30, frames, 30)).toBe("00:02:05");
  });

  test("only ticks in the visible window are built, majors carry labels", () => {
    const { plan, ticks } = buildRulerTicks({
      pps: 20,
      fps: 30,
      fromTime: 20,
      toTime: 40,
      limit: 600,
    });
    expect(plan.step).toBe(5);
    expect(ticks[0]!.time).toBeGreaterThanOrEqual(19);
    expect(ticks.at(-1)!.time).toBeLessThanOrEqual(40);
    const majors = ticks.filter((tick) => tick.major);
    expect(majors.map((tick) => tick.label)).toEqual(["00:20", "00:25", "00:30", "00:35", "00:40"]);
    expect(ticks.length).toBeGreaterThan(majors.length);
    expect(ticks.filter((tick) => !tick.major).every((tick) => tick.label === "")).toBe(true);
    expect(ticks.every((tick) => Math.abs(tick.x - tick.time * 20) < 1e-9)).toBe(true);
  });

  test("a whole hour zoomed all the way out stays small", () => {
    const { ticks } = buildRulerTicks({
      pps: 0.2,
      fps: 30,
      fromTime: 0,
      toTime: 3600,
      limit: 3600,
    });
    expect(ticks.length).toBeLessThan(200);
  });

  test("the limit stops ticks at the end of the content", () => {
    const { ticks } = buildRulerTicks({ pps: 20, fps: 30, fromTime: 0, toTime: 1000, limit: 12 });
    expect(ticks.at(-1)!.time).toBeLessThanOrEqual(12);
  });
});
