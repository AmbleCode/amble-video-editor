// Pure timeline geometry: time <-> pixel mapping, zoom bounds and the ruler's tick choice.
// No React, no DOM, so every rule here is covered by node tests (scale.test.ts).

/** Pixels per second at the widest zoom. A frame at 30 fps is 13 px wide here. */
export const ZOOM_MAX_PPS = 400;
/** Never go below this even for an hour-long project. */
export const ZOOM_MIN_PPS = 0.05;
/** Spacing factor for one zoom step (keyboard, buttons, wheel notch). */
export const ZOOM_STEP = 1.25;
/** The shortest visible span when the project is empty or very short. */
export const MIN_FIT_SPAN = 10;
/** Slack after the last clip in the fitted view. */
export const FIT_TAIL = 2;
/** Width used for fit before the viewport has been measured. */
export const UNMEASURED_PPS = 40;
/** Major ticks get at least this much room so their labels never collide. */
export const MIN_MAJOR_PX = 84;
/** Minor ticks are not drawn closer than this. */
export const MIN_MINOR_PX = 7;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function timeToX(time: number, pps: number): number {
  return time * pps;
}

export function xToTime(x: number, pps: number): number {
  return pps > 0 ? x / pps : 0;
}

/** Seconds shown when the whole project is fitted into the viewport. */
export function fitSpan(duration: number): number {
  return Math.max(MIN_FIT_SPAN, duration + FIT_TAIL);
}

/** Pixels per second that fit the whole project in `viewport` px. */
export function fitPps(viewport: number, duration: number): number {
  if (!(viewport > 0)) return UNMEASURED_PPS;
  return clamp(viewport / fitSpan(duration), ZOOM_MIN_PPS, ZOOM_MAX_PPS);
}

export interface ZoomBounds {
  min: number;
  max: number;
}

/** The slider runs from "fit" (zoomed all the way out) to the frame-level maximum. */
export function zoomBounds(fit: number): ZoomBounds {
  return { min: clamp(fit, ZOOM_MIN_PPS, ZOOM_MAX_PPS), max: ZOOM_MAX_PPS };
}

export function clampPps(pps: number, fit: number): number {
  const { min, max } = zoomBounds(fit);
  return clamp(Number.isFinite(pps) ? pps : fit, min, max);
}

/** `zoom` is the stored value: `null` means "fit to the viewport". */
export function effectivePps(zoom: number | null, viewport: number, duration: number): number {
  const fit = fitPps(viewport, duration);
  return zoom === null ? fit : clampPps(zoom, fit);
}

/** One zoom step. Returns `null` (= fit) when zooming out reaches the fit scale. */
export function stepZoom(
  current: number,
  fit: number,
  direction: 1 | -1,
  factor = ZOOM_STEP,
): number | null {
  const next = direction > 0 ? current * factor : current / factor;
  const { min, max } = zoomBounds(fit);
  if (next <= min * 1.0001) return null;
  return Math.min(max, next);
}

/** Slider position (0..1) for a scale; logarithmic so each notch is the same factor. */
export function ppsToSlider(pps: number, bounds: ZoomBounds): number {
  if (bounds.max <= bounds.min) return 0;
  const t =
    Math.log(clamp(pps, bounds.min, bounds.max) / bounds.min) / Math.log(bounds.max / bounds.min);
  return clamp(t, 0, 1);
}

export function sliderToPps(position: number, bounds: ZoomBounds): number {
  return bounds.min * Math.pow(bounds.max / bounds.min, clamp(position, 0, 1));
}

/**
 * Seconds of lane the scroll area covers. At the fit scale this is exactly the viewport (no
 * scrollbar); once zoomed in there is room after the last clip to drag past the end.
 */
export function contentSeconds(duration: number, viewport: number, pps: number): number {
  const visible = viewport > 0 && pps > 0 ? viewport / pps : MIN_FIT_SPAN;
  const zoomedIn = viewport > 0 && pps > fitPps(viewport, duration) * 1.001;
  const slack = zoomedIn ? Math.max(FIT_TAIL, visible * 0.2) : FIT_TAIL;
  return Math.max(visible, duration + slack);
}

/** Scroll offset that keeps `anchorTime` under the same viewport x after the scale changes. */
export function anchoredScroll(anchorTime: number, anchorViewportX: number, pps: number): number {
  return Math.max(0, anchorTime * pps - anchorViewportX);
}

/** The scroll offset that brings `time` into view with a margin, or `null` when it already is. */
export function revealScroll(
  time: number,
  pps: number,
  scrollX: number,
  viewport: number,
): number | null {
  if (!(viewport > 0)) return null;
  const x = time * pps;
  const margin = Math.min(48, viewport * 0.1);
  if (x >= scrollX + margin && x <= scrollX + viewport - margin) return null;
  return Math.max(0, x - viewport * 0.25);
}

// ---------------------------------------------------------------- ruler ticks

export interface RulerTick {
  time: number;
  x: number;
  major: boolean;
  /** Only major ticks carry a label. */
  label: string;
}

/** Candidate major steps in seconds, coarse to fine is not assumed; the smallest fitting one wins. */
const SECOND_STEPS: ReadonlyArray<{ step: number; minor: number }> = [
  { step: 1, minor: 5 },
  { step: 2, minor: 4 },
  { step: 5, minor: 5 },
  { step: 10, minor: 5 },
  { step: 15, minor: 3 },
  { step: 30, minor: 3 },
  { step: 60, minor: 6 },
  { step: 120, minor: 4 },
  { step: 300, minor: 5 },
  { step: 600, minor: 5 },
  { step: 900, minor: 3 },
  { step: 1800, minor: 3 },
  { step: 3600, minor: 6 },
];

export interface TickPlan {
  /** Seconds between labelled ticks. */
  step: number;
  /** Seconds between minor ticks (equal to `step` when there are none). */
  minorStep: number;
  /** True when steps are whole frames (zoomed in below one second). */
  frames: boolean;
}

/**
 * The tick spacing for a scale: the smallest step whose labels still have `MIN_MAJOR_PX`
 * of room. Below one second the steps are whole frames at `fps`.
 */
export function chooseTickPlan(pps: number, fps: number): TickPlan {
  const safePps = Math.max(pps, ZOOM_MIN_PPS);
  const rate = Math.max(1, Math.round(fps));
  const frameSteps = [1, 2, 5, 10, 15].filter((frames) => frames < rate);
  for (const frames of frameSteps) {
    const step = frames / rate;
    if (step * safePps >= MIN_MAJOR_PX) {
      const minor = frames === 1 ? 1 : frames === 15 ? 3 : 5;
      const minorStep = frames / minor / rate;
      return {
        step,
        minorStep: minorStep * safePps >= MIN_MINOR_PX ? minorStep : step,
        frames: true,
      };
    }
  }
  for (const candidate of SECOND_STEPS) {
    if (candidate.step * safePps >= MIN_MAJOR_PX) {
      const minorStep = candidate.step / candidate.minor;
      return {
        step: candidate.step,
        minorStep: minorStep * safePps >= MIN_MINOR_PX ? minorStep : candidate.step,
        frames: false,
      };
    }
  }
  return { step: 3600, minorStep: 600, frames: false };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** Ruler label: `m:ss`, `h:mm:ss`, or `ss:ff` when the plan is frame-based. */
export function formatRulerLabel(time: number, plan: TickPlan, fps: number): string {
  const rate = Math.max(1, Math.round(fps));
  const safe = Math.max(0, time);
  const totalFrames = Math.round(safe * rate);
  const whole = Math.floor(totalFrames / rate);
  const frame = totalFrames % rate;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const base =
    hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
  return plan.frames ? `${base}:${pad(frame)}` : base;
}

/**
 * Ticks that intersect `[fromTime, toTime]`. Times are computed from an integer index so
 * long timelines do not accumulate floating-point drift.
 */
export function buildRulerTicks(input: {
  pps: number;
  fps: number;
  fromTime: number;
  toTime: number;
  /** Hard stop (the content length in seconds). */
  limit: number;
}): { plan: TickPlan; ticks: RulerTick[] } {
  const plan = chooseTickPlan(input.pps, input.fps);
  const unit = plan.minorStep;
  const perMajor = Math.max(1, Math.round(plan.step / unit));
  const first = Math.max(0, Math.floor(input.fromTime / unit));
  const last = Math.floor(Math.min(input.toTime, input.limit) / unit);
  const ticks: RulerTick[] = [];
  for (let index = first; index <= last; index += 1) {
    const time = index * unit;
    const major = index % perMajor === 0;
    ticks.push({
      time,
      x: time * input.pps,
      major,
      label: major ? formatRulerLabel(time, plan, input.fps) : "",
    });
  }
  return { plan, ticks };
}
