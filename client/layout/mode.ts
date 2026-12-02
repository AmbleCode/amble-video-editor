/**
 * Which arrangement the editor uses. It follows the panel's own size, not the window's: a phone
 * held sideways is a wide window, and a desktop split pane is a narrow panel.
 */
export type LayoutMode =
  /** Tool panel, player and inspector side by side above the timeline. */
  | "wide"
  /** Player above the timeline, with one dock of tools or inspector beside them. */
  | "side"
  /** One column: player, dock, timeline. */
  | "stacked";

export const SIDE_MIN_WIDTH = 520;
export const WIDE_MIN_WIDTH = 960;
export const WIDE_MIN_HEIGHT = 600;
/** Below this panel height the chrome tightens so the player and timeline keep their room. */
export const SHORT_HEIGHT = 520;

export function resolveLayoutMode(width: number, height: number): LayoutMode {
  if (width < SIDE_MIN_WIDTH) return "stacked";
  if (width >= WIDE_MIN_WIDTH && height >= WIDE_MIN_HEIGHT) return "wide";
  return "side";
}

export function isShort(height: number): boolean {
  return height < SHORT_HEIGHT;
}

export function sideDockWidth(width: number): number {
  return Math.round(Math.min(340, Math.max(232, width * 0.38)));
}

export function timelineHeight(mode: LayoutMode, height: number): number {
  if (mode === "wide") return 290;
  if (mode === "stacked") return 210;
  return Math.round(Math.min(290, Math.max(136, height * 0.44)));
}

/** A touch phone held upright: the editor asks for landscape there. */
export function isPhonePortrait(window: {
  width: number;
  height: number;
  touch: boolean;
}): boolean {
  return window.touch && window.height > window.width && window.width < 600;
}
