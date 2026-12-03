import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorDocument, EditorOperation } from "../../shared/editor";
import { MIN_RANGE, resolveWorkRange } from "../../shared/features/markers";
import {
  browserWindow,
  childRects,
  elementRect,
  readPointer,
  trackPointerDrag,
  type DomPointer,
} from "../dom";
import { isTrackLocked, planMove, planTrim, type SnapOptions } from "./edit-plan";
import { chooseTickPlan } from "./scale";
import { collectSnapPoints, snapThreshold, snapTime } from "./snap";
import type { DragVisual } from "./use-timeline-model";

// Pointer gestures on the timeline: moving and trimming clips, scrubbing the ruler, and
// dragging markers and the in/out range. Each gesture follows one pointer with raw DOM
// events (client/dom.ts) and commits exactly one operation on release, so undo is a single
// step. Escape or a pointercancel abandons it without touching the project.

/** Pixels the pointer must travel before a press becomes a drag (so a click still selects). */
export const DRAG_THRESHOLD_PX = 4;

export type ClipDragMode = "move" | "trim-start" | "trim-end";

export interface TimelineGestureState {
  /** The dragged clip as it would land if dropped now. */
  clip: DragVisual | null;
  /** Time of the snap guide line, if the drag is snapped. */
  guide: number | null;
  /** A marker being dragged. */
  marker: { id: string; time: number } | null;
  /** An in/out handle being dragged. */
  range: { edge: "in" | "out"; time: number } | null;
  /** A scrub is in progress. */
  scrubbing: boolean;
  /** Short text near the pointer (the time being dropped on). */
  hint: string | null;
}

const IDLE: TimelineGestureState = {
  clip: null,
  guide: null,
  marker: null,
  range: null,
  scrubbing: false,
  hint: null,
};

export interface TimelineDragInput {
  document: EditorDocument;
  pps: number;
  snapEnabled: boolean;
  playhead: number;
  busy: boolean;
  /** The element that wraps every track lane (its top edge is the first lane's top). */
  getLanes(): unknown;
  /** The ruler lane element (its left edge is time zero). */
  getRuler(): unknown;
  onApply(operation: EditorOperation): void;
  onSelect(clipId: string): void;
  onSeek(time: number): void;
  onNotice(message: string): void;
  formatTime(time: number): string;
}

export function useTimelineDrag(input: TimelineDragInput) {
  const latest = useRef(input);
  latest.current = input;
  const [state, setState] = useState<TimelineGestureState>(IDLE);
  const stop = useRef<(() => void) | null>(null);
  const committed = useRef<{ sawBusy: boolean } | null>(null);

  useEffect(() => () => stop.current?.(), []);

  // After a commit the dragged copy stays where it was dropped until the project refreshes.
  useEffect(() => {
    if (!committed.current) return;
    if (input.busy) committed.current.sawBusy = true;
    else if (committed.current.sawBusy) {
      committed.current = null;
      setState(IDLE);
    }
  }, [input.busy, input.document]);
  useEffect(() => {
    if (!state.clip && !state.marker && !state.range) return;
    if (!committed.current) return;
    const timer = setTimeout(() => {
      committed.current = null;
      setState(IDLE);
    }, 4000);
    return () => clearTimeout(timer);
  }, [state]);

  const snapFor = useCallback((excludeClipIds: readonly string[]): SnapOptions | null => {
    const { document, snapEnabled, playhead, pps } = latest.current;
    if (!snapEnabled) return null;
    return {
      points: collectSnapPoints(document, { playhead, excludeClipIds }),
      threshold: snapThreshold(pps),
      grid: chooseTickPlan(pps, document.fps).step,
    };
  }, []);

  const begin = useCallback(
    (
      event: unknown,
      handlers: {
        move(pointer: DomPointer, travelled: boolean): void;
        end(pointer: DomPointer | null, travelled: boolean): void;
        /** Start the gesture immediately instead of after the drag threshold (scrubbing). */
        immediate?: boolean;
      },
    ) => {
      const pointer = readPointer(event);
      const browser = browserWindow();
      if (!pointer || !browser || pointer.button !== 0) return false;
      stop.current?.();
      let travelled = !!handlers.immediate;
      if (handlers.immediate) handlers.move(pointer, true);
      stop.current = trackPointerDrag(browser, pointer, {
        onMove(next) {
          if (!travelled) {
            if (
              Math.hypot(next.clientX - pointer.clientX, next.clientY - pointer.clientY) <
              DRAG_THRESHOLD_PX
            )
              return;
            travelled = true;
          }
          handlers.move(next, true);
        },
        onEnd(next, cancelled) {
          stop.current = null;
          if (cancelled) {
            setState(IDLE);
            return;
          }
          handlers.end(next, travelled);
        },
      });
      return true;
    },
    [],
  );

  /** Moves or trims a clip. A press without travel just selects it. */
  const beginClip = useCallback(
    (clipId: string, mode: ClipDragMode, event: unknown) => {
      const { document } = latest.current;
      const clip = document.clips.find((candidate) => candidate.id === clipId);
      const pressed = readPointer(event);
      // Shift/Ctrl/Cmd presses build a multi-selection (the press handler does that); they
      // never start a drag, so the selection is not collapsed here.
      if (!clip || !pressed || pressed.shiftKey || pressed.ctrlKey || pressed.metaKey) return;
      latest.current.onSelect(clipId);
      if (isTrackLocked(document, clip.trackId)) {
        latest.current.onNotice("That track is locked.");
        return;
      }
      if (latest.current.busy) return;
      let last: ReturnType<typeof evaluate> = null;
      const origin = readPointer(event);
      if (!origin) return;
      function evaluate(pointer: DomPointer) {
        const { document: doc, pps: scale } = latest.current;
        const dt = (pointer.clientX - origin!.clientX) / scale;
        const snap = snapFor([clipId]);
        if (mode === "move") {
          // A row is whatever starts at or above the pointer; inline menus under a row (which
          // make it taller) therefore stay part of that row.
          const rows = childRects(latest.current.getLanes());
          let row =
            rows.length === 0 ? doc.tracks.findIndex((track) => track.id === clip!.trackId) : 0;
          rows.forEach((rect, index) => {
            if (rect.top <= pointer.clientY) row = index;
          });
          const trackId = doc.tracks[Math.min(doc.tracks.length - 1, Math.max(0, row))]?.id;
          const plan = planMove(doc, clipId, { start: clip!.start + dt, trackId, snap });
          if (!plan) return null;
          return {
            visual: {
              clipId,
              start: plan.start,
              duration: clip!.duration,
              trackId: plan.trackId,
              invalid: plan.rejection !== null,
            } satisfies DragVisual,
            guide: plan.snap?.time ?? null,
            operation: plan.operation,
            rejection: plan.rejection,
            hintTime: plan.start,
          };
        }
        const edge = mode === "trim-start" ? "start" : "end";
        const edgeTime = edge === "start" ? clip!.start : clip!.start + clip!.duration;
        const plan = planTrim(doc, clipId, edge, edgeTime + dt, snap);
        if (!plan) return null;
        return {
          visual: {
            clipId,
            start: plan.start,
            duration: plan.duration,
            trackId: clip!.trackId,
            invalid: plan.rejection !== null,
          } satisfies DragVisual,
          guide: plan.snap?.time ?? null,
          operation: plan.operation,
          rejection: plan.rejection,
          hintTime: edge === "start" ? plan.start : plan.start + plan.duration,
        };
      }
      begin(event, {
        move(pointer) {
          last = evaluate(pointer);
          if (!last) return;
          setState({
            ...IDLE,
            clip: last.visual,
            guide: last.guide,
            hint: latest.current.formatTime(last.hintTime),
          });
        },
        end(_pointer, travelled) {
          if (!travelled || !last) {
            setState(IDLE);
            return;
          }
          if (!last.operation || last.rejection) {
            if (last.rejection)
              latest.current.onNotice(`Could not place the clip (${last.rejection}).`);
            setState(IDLE);
            return;
          }
          committed.current = { sawBusy: false };
          latest.current.onApply(last.operation);
        },
      });
    },
    [begin, snapFor],
  );

  /** Press and drag on the ruler: the playhead follows the pointer. */
  const beginScrub = useCallback(
    (event: unknown) => {
      const seekTo = (pointer: DomPointer) => {
        const rect = elementRect(latest.current.getRuler());
        if (!rect) return;
        const { pps, document, playhead, snapEnabled } = latest.current;
        let time = Math.max(0, (pointer.clientX - rect.left) / pps);
        if (snapEnabled) {
          const points = collectSnapPoints(document, { playhead, excludeClipIds: [] }).filter(
            (point) => point.kind !== "playhead",
          );
          time = snapTime(time, points, snapThreshold(pps)).time;
        }
        latest.current.onSeek(time);
      };
      begin(event, {
        immediate: true,
        move(pointer) {
          seekTo(pointer);
          setState((current) => (current.scrubbing ? current : { ...IDLE, scrubbing: true }));
        },
        end() {
          setState(IDLE);
        },
      });
    },
    [begin],
  );

  /** Drag a marker flag along the ruler. A press without travel jumps the playhead to it. */
  const beginMarker = useCallback(
    (markerId: string, event: unknown) => {
      const marker = latest.current.document.markers?.find(
        (candidate) => candidate.id === markerId,
      );
      const origin = readPointer(event);
      if (!marker || !origin) return;
      let target = marker.time;
      begin(event, {
        move(pointer) {
          const { pps } = latest.current;
          const snap = snapFor([]);
          const points = (snap?.points ?? []).filter(
            (point) => !(point.kind === "marker" && Math.abs(point.time - marker.time) < 1e-6),
          );
          const proposed = Math.max(0, marker.time + (pointer.clientX - origin.clientX) / pps);
          const snapped = snap
            ? snapTime(proposed, points, snapThreshold(pps), snap.grid)
            : { time: proposed, point: null };
          target = Math.round(snapped.time * 1000) / 1000;
          setState({
            ...IDLE,
            marker: { id: markerId, time: target },
            guide: snapped.point ? snapped.time : null,
            hint: latest.current.formatTime(target),
          });
        },
        end(_pointer, travelled) {
          if (!travelled || Math.abs(target - marker.time) < 1e-6) {
            setState(IDLE);
            if (!travelled) latest.current.onSeek(marker.time);
            return;
          }
          committed.current = { sawBusy: false };
          latest.current.onApply({ type: "update_marker", markerId, time: target });
        },
      });
    },
    [begin, snapFor],
  );

  /** Drag the in or out handle of the work range. */
  const beginRange = useCallback(
    (edge: "in" | "out", event: unknown) => {
      const range = resolveWorkRange(latest.current.document);
      const origin = readPointer(event);
      if (!range || !origin) return;
      const base = edge === "in" ? range.in : range.out;
      let target = base;
      begin(event, {
        move(pointer) {
          const { pps } = latest.current;
          const snap = snapFor([]);
          const points = (snap?.points ?? []).filter((point) => point.kind !== "range");
          const proposed = base + (pointer.clientX - origin.clientX) / pps;
          const snapped = snap
            ? snapTime(proposed, points, snapThreshold(pps), snap.grid)
            : { time: proposed, point: null };
          const clamped =
            edge === "in"
              ? Math.min(Math.max(0, snapped.time), range.out - MIN_RANGE)
              : Math.max(snapped.time, range.in + MIN_RANGE);
          target = Math.round(clamped * 1000) / 1000;
          setState({
            ...IDLE,
            range: { edge, time: target },
            guide: snapped.point && Math.abs(clamped - snapped.time) < 1e-9 ? snapped.time : null,
            hint: latest.current.formatTime(target),
          });
        },
        end(_pointer, travelled) {
          if (!travelled || Math.abs(target - base) < 1e-6) {
            setState(IDLE);
            return;
          }
          committed.current = { sawBusy: false };
          latest.current.onApply({
            type: "set_range",
            in: edge === "in" ? target : range.in,
            out: edge === "out" ? target : range.out,
          });
        },
      });
    },
    [begin, snapFor],
  );

  return { state, beginClip, beginScrub, beginMarker, beginRange };
}
