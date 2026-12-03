import { useMemo } from "react";
import type { EditorDocument, VideoClip, VideoTrack } from "../../shared/editor";
import { clipName } from "../format";
import { clipColor } from "../theme";
import { UNMEASURED_PPS, contentSeconds } from "./scale";

export interface TimelineClipModel {
  clip: VideoClip;
  label: string;
  color: string;
  /** Percentage of the legacy fixed span. Kept for the unit tests; the UI uses pixels. */
  leftPct: number;
  widthPct: number;
  /** Pixel geometry inside the lane at the current scale. */
  leftPx: number;
  widthPx: number;
  selected: boolean;
  /** The clip is on a locked track and cannot be dragged. */
  locked: boolean;
  /** This block is the live copy that follows the pointer. */
  dragging: boolean;
  /** This block marks where a dragged clip came from. */
  ghost: boolean;
  /** The live copy is somewhere the clip cannot be dropped. */
  invalid: boolean;
}

export interface TimelineRowModel {
  track: VideoTrack;
  clips: TimelineClipModel[];
}

export interface TimelineTick {
  time: number;
  label: string;
  leftPct: number;
}

const TICK_STEPS_LEGACY = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];

function tickLabelLegacy(time: number): string {
  const minutes = Math.floor(time / 60);
  const seconds = Math.floor(time % 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** The clip a pointer is currently dragging, as it would look if dropped now. */
export interface DragVisual {
  clipId: string;
  start: number;
  duration: number;
  trackId: string;
  invalid: boolean;
}

export interface TimelineModel {
  /** Visible span in seconds: the project length plus a little room, never under 10. */
  span: number;
  rows: TimelineRowModel[];
  /** Legacy ticks at fixed steps of the fixed span (see `ruler.tsx` for the live ruler). */
  ticks: TimelineTick[];
  playheadPct: number;
  /** Pixels per second the geometry was built with. */
  pps: number;
  /** Width of the lane area in pixels (the ruler and every lane share it). */
  contentWidth: number;
  /** Seconds covered by `contentWidth`. */
  contentSeconds: number;
  playheadX: number;
}

export interface TimelineModelInput {
  document: EditorDocument;
  duration: number;
  playhead: number;
  selectedClipId: string | null;
  /** Pixels per second. Defaults to a fixed scale so callers that only need ordering still work. */
  pps?: number;
  /** Width in pixels of the lane viewport (0 when not measured). */
  viewport?: number;
  drag?: DragVisual | null;
}

/** Clips never render narrower than this, so a very short clip stays grabbable. */
export const MIN_CLIP_PX = 6;

export function buildTimelineModel(input: TimelineModelInput): TimelineModel {
  const { document, duration, playhead, selectedClipId, drag = null } = input;
  const pps = input.pps ?? UNMEASURED_PPS;
  const viewport = input.viewport ?? 0;
  const span = Math.max(10, duration + 2);
  const seconds = contentSeconds(duration, viewport, pps);
  const geometry = (clip: VideoClip, start: number, length: number, trackId: string) => ({
    clip,
    label: clipName(document.assets, clip),
    color: clipColor(clip, document.assets),
    leftPct: (start / span) * 100,
    widthPct: Math.max(1.2, (length / span) * 100),
    leftPx: start * pps,
    widthPx: Math.max(MIN_CLIP_PX, length * pps),
    selected: clip.id === selectedClipId,
    locked: document.tracks.find((track) => track.id === trackId)?.locked === true,
  });
  const rows = document.tracks.map((track) => {
    const clips: TimelineClipModel[] = [];
    for (const clip of document.clips) {
      const live = drag && drag.clipId === clip.id;
      if (live) {
        if (drag.trackId === track.id) {
          clips.push({
            ...geometry(clip, drag.start, drag.duration, track.id),
            dragging: true,
            ghost: false,
            invalid: drag.invalid,
          });
        }
        // The origin stays visible as an outline while the live copy moves.
        if (clip.trackId === track.id) {
          clips.push({
            ...geometry(clip, clip.start, clip.duration, track.id),
            dragging: false,
            ghost: true,
            invalid: false,
          });
        }
      } else if (clip.trackId === track.id) {
        clips.push({
          ...geometry(clip, clip.start, clip.duration, track.id),
          dragging: false,
          ghost: false,
          invalid: false,
        });
      }
    }
    return { track, clips };
  });
  const step =
    TICK_STEPS_LEGACY.find((candidate) => span / candidate <= 12) ??
    TICK_STEPS_LEGACY[TICK_STEPS_LEGACY.length - 1]!;
  const ticks: TimelineTick[] = [];
  for (let time = 0; time <= span; time += step) {
    ticks.push({ time, label: tickLabelLegacy(time), leftPct: (time / span) * 100 });
  }
  return {
    span,
    rows,
    ticks,
    playheadPct: (playhead / span) * 100,
    pps,
    contentWidth: Math.ceil(seconds * pps),
    contentSeconds: seconds,
    playheadX: playhead * pps,
  };
}

export function useTimelineModel(input: TimelineModelInput): TimelineModel {
  const { document, duration, playhead, selectedClipId, pps, viewport, drag } = input;
  return useMemo(
    () => buildTimelineModel({ document, duration, playhead, selectedClipId, pps, viewport, drag }),
    [document, duration, playhead, selectedClipId, pps, viewport, drag],
  );
}
