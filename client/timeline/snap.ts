import type { EditorDocument } from "../../shared/editor";
import { roundTime } from "../../shared/features/common";
import { resolveWorkRange } from "../../shared/features/markers";

// Pure snapping. Candidates are clip edges, the playhead, markers, the in/out range and
// time zero; when none is close enough the ruler grid is the fallback. Distances are
// compared in seconds, with the threshold derived from a pixel radius so snapping feels the
// same at every zoom (snap.test.ts).

export type SnapKind = "clip" | "playhead" | "marker" | "range" | "origin" | "ruler";

export interface SnapPoint {
  time: number;
  kind: SnapKind;
}

/** How close, in pixels, an edge has to get before it is pulled onto a snap point. */
export const SNAP_RADIUS_PX = 8;

export function snapThreshold(pps: number, radiusPx = SNAP_RADIUS_PX): number {
  return pps > 0 ? radiusPx / pps : 0;
}

export function collectSnapPoints(
  document: Pick<EditorDocument, "clips" | "markers" | "range">,
  options: { playhead: number; excludeClipIds?: readonly string[] },
): SnapPoint[] {
  const excluded = new Set(options.excludeClipIds ?? []);
  const points: SnapPoint[] = [
    { time: 0, kind: "origin" },
    { time: options.playhead, kind: "playhead" },
  ];
  for (const clip of document.clips) {
    if (excluded.has(clip.id)) continue;
    points.push(
      { time: clip.start, kind: "clip" },
      { time: roundTime(clip.start + clip.duration), kind: "clip" },
    );
  }
  for (const marker of document.markers ?? []) points.push({ time: marker.time, kind: "marker" });
  const range = resolveWorkRange(document);
  if (range) points.push({ time: range.in, kind: "range" }, { time: range.out, kind: "range" });
  return points;
}

export interface SnapHit {
  /** Seconds to add to the candidate so it lands on the point. */
  delta: number;
  point: SnapPoint;
  /** Index of the candidate edge that snapped. */
  edge: number;
}

/**
 * Finds the smallest correction that puts any of `edges` (times, in seconds) on a snap
 * point within `threshold`. Equal distances prefer the earlier-listed point, and `points`
 * always win over `grid`, the ruler spacing in seconds (0 or omitted turns it off).
 */
export function snapEdges(
  edges: readonly number[],
  points: readonly SnapPoint[],
  threshold: number,
  grid = 0,
): SnapHit | null {
  if (!(threshold > 0)) return null;
  let best: SnapHit | null = null;
  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index]!;
    for (const point of points) {
      const delta = point.time - edge;
      if (Math.abs(delta) > threshold) continue;
      if (!best || Math.abs(delta) < Math.abs(best.delta) - 1e-9)
        best = { delta, point, edge: index };
    }
  }
  if (best || !(grid > 0)) return best;
  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index]!;
    const nearest = Math.round(edge / grid) * grid;
    const delta = nearest - edge;
    if (Math.abs(delta) > threshold) continue;
    if (!best || Math.abs(delta) < Math.abs(best.delta) - 1e-9)
      best = { delta, point: { time: roundTime(nearest), kind: "ruler" }, edge: index };
  }
  return best;
}

/** Snaps a single time (the playhead while scrubbing, a marker or range handle). */
export function snapTime(
  time: number,
  points: readonly SnapPoint[],
  threshold: number,
  grid = 0,
): { time: number; point: SnapPoint | null } {
  const hit = snapEdges([time], points, threshold, grid);
  return hit ? { time: roundTime(time + hit.delta), point: hit.point } : { time, point: null };
}
