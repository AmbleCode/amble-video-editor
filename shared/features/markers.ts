import { z } from "zod";
import { durationNumber, fail, hexColor, identifier, roundTime } from "./common";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream A owns this file: timeline markers and the in/out work range.
//
// `document.markers` are labelled points on the timeline (kept sorted by time). The work
// range `document.range` is the span the preview loops and, when the export stream wires
// it, the span an export renders. `null`/absent means the whole project. Read both through
// the helpers below (`sortedMarkers`, `resolveWorkRange`, `exportSpan`).

export const MAX_MARKERS = 500;
/** Two markers closer than this are treated as the same point (one frame at 1000 fps). */
export const MARKER_EPSILON = 0.001;
/** The shortest in/out range. Core rejects anything not strictly positive. */
export const MIN_RANGE = 0.02;

export const markerSchema = z
  .strictObject({
    id: identifier,
    time: durationNumber,
    label: z.string().max(80).default(""),
    color: hexColor.optional(),
  })
  .strict();
export type TimelineMarker = z.infer<typeof markerSchema>;

/** The span that preview loops and export renders. `null` means the whole project. */
export const workRangeSchema = z.strictObject({ in: durationNumber, out: durationNumber }).strict();
export type WorkRange = z.infer<typeof workRangeSchema>;

export const markersDocumentShape = {
  markers: z.array(markerSchema).max(MAX_MARKERS).optional(),
  range: workRangeSchema.nullable().optional(),
};

interface MarkerHost {
  markers?: TimelineMarker[] | undefined;
  range?: WorkRange | null | undefined;
}

/** Markers ordered by time (stable for equal times). */
export function sortedMarkers(document: MarkerHost): TimelineMarker[] {
  return [...(document.markers ?? [])].sort((a, b) => a.time - b.time);
}

/** The marker within `tolerance` seconds of `time`, nearest first, or `undefined`. */
export function markerAt(
  document: MarkerHost,
  time: number,
  tolerance = MARKER_EPSILON,
): TimelineMarker | undefined {
  let best: TimelineMarker | undefined;
  for (const marker of document.markers ?? []) {
    const distance = Math.abs(marker.time - time);
    if (distance <= tolerance && (!best || distance < Math.abs(best.time - time))) best = marker;
  }
  return best;
}

/** The stored work range, or `null` for "the whole project". */
export function resolveWorkRange(document: MarkerHost): WorkRange | null {
  const range = document.range;
  return range && range.out > range.in ? range : null;
}

/**
 * The span an export (or a range-limited preview) should cover: the work range clipped to
 * the project, else the whole project. Returns `null` when nothing would be rendered.
 */
export function exportSpan(
  document: MarkerHost,
  projectDuration: number,
): { start: number; end: number } | null {
  const range = resolveWorkRange(document);
  const start = range ? Math.min(range.in, projectDuration) : 0;
  const end = range ? Math.min(range.out, projectDuration) : projectDuration;
  return end - start >= MIN_RANGE ? { start: roundTime(start), end: roundTime(end) } : null;
}

/**
 * The range after "set in point at `time`". With no range the out point is the project end;
 * with a range whose out is not after `time` the out point moves to the project end.
 * Returns `null` when there is no room for a range (`time` is at or past the end).
 */
export function rangeWithIn(
  range: WorkRange | null,
  time: number,
  projectDuration: number,
): WorkRange | null {
  const start = roundTime(Math.max(0, time));
  const out = range && range.out > start + MIN_RANGE ? range.out : projectDuration;
  return out - start >= MIN_RANGE ? { in: start, out: roundTime(out) } : null;
}

/**
 * The range after "set out point at `time`". With no range the in point is 0; with a range
 * whose in is not before `time` the in point moves to 0. Returns `null` when there is no room.
 */
export function rangeWithOut(range: WorkRange | null, time: number): WorkRange | null {
  const end = roundTime(Math.max(0, time));
  const start = range && range.in < end - MIN_RANGE ? range.in : 0;
  return end - start >= MIN_RANGE ? { in: roundTime(start), out: end } : null;
}

function byTime(markers: TimelineMarker[]): TimelineMarker[] {
  return [...markers].sort((a, b) => a.time - b.time);
}

const addMarker = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("add_marker"),
      time: durationNumber,
      label: z.string().max(80).optional(),
      color: hexColor.optional(),
    })
    .strict(),
  (document, operation, context) => {
    const markers = document.markers ?? [];
    const time = roundTime(operation.time);
    if (markers.length >= MAX_MARKERS) fail("VIDEO_EDITOR_MARKER_LIMIT");
    const label = operation.label ?? "";
    // A second marker on the same point with the same label changes nothing.
    if (
      markers.some(
        (marker) => Math.abs(marker.time - time) <= MARKER_EPSILON && marker.label === label,
      )
    )
      return null;
    const marker: TimelineMarker = {
      id: context.id(),
      time,
      label,
      ...(operation.color ? { color: operation.color } : {}),
    };
    return {
      document: { ...document, markers: byTime([...markers, marker]) },
      label: label ? `Add marker "${label.slice(0, 40)}"` : "Add marker",
    };
  },
);

const removeMarker = defineFeatureOperation(
  z.strictObject({ type: z.literal("remove_marker"), markerId: identifier }).strict(),
  (document, operation) => {
    const markers = document.markers ?? [];
    if (!markers.some((marker) => marker.id === operation.markerId))
      fail("VIDEO_EDITOR_MARKER_NOT_FOUND");
    const next = markers.filter((marker) => marker.id !== operation.markerId);
    const { markers: _previous, ...rest } = document;
    return {
      document: next.length > 0 ? { ...rest, markers: next } : rest,
      label: "Remove marker",
    };
  },
);

const updateMarker = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("update_marker"),
      markerId: identifier,
      time: durationNumber.optional(),
      label: z.string().max(80).optional(),
      color: hexColor.optional(),
    })
    .strict(),
  (document, operation) => {
    const markers = document.markers ?? [];
    const current = markers.find((marker) => marker.id === operation.markerId);
    if (!current) fail("VIDEO_EDITOR_MARKER_NOT_FOUND");
    const next: TimelineMarker = {
      ...current,
      time: operation.time === undefined ? current.time : roundTime(operation.time),
      label: operation.label ?? current.label,
      ...(operation.color ? { color: operation.color } : {}),
    };
    if (next.time === current.time && next.label === current.label && next.color === current.color)
      return null;
    return {
      document: {
        ...document,
        markers: byTime(markers.map((marker) => (marker.id === current.id ? next : marker))),
      },
      label: next.time === current.time ? "Edit marker" : "Move marker",
    };
  },
);

const setRange = defineFeatureOperation(
  z
    .strictObject({ type: z.literal("set_range"), in: durationNumber, out: durationNumber })
    .strict(),
  (document, operation) => {
    const start = roundTime(operation.in);
    const end = roundTime(operation.out);
    if (end - start < MIN_RANGE) fail("VIDEO_EDITOR_RANGE_INVALID");
    if (document.range && document.range.in === start && document.range.out === end) return null;
    return { document: { ...document, range: { in: start, out: end } }, label: "Set in/out range" };
  },
);

const clearRange = defineFeatureOperation(
  z.strictObject({ type: z.literal("clear_range") }).strict(),
  (document) => {
    if (!document.range) return null;
    const { range: _previous, ...rest } = document;
    return { document: rest, label: "Clear in/out range" };
  },
);

export const markersFeature = {
  id: "markers",
  title: "Markers and in/out range",
  status: { schema: true, operations: true, render: false, ui: true },
  operations: [addMarker, removeMarker, updateMarker, setRange, clearRange] as const,
  validators: [
    (document) => {
      if (document.range && document.range.out <= document.range.in)
        fail("VIDEO_EDITOR_RANGE_INVALID");
      const ids = new Set<string>();
      for (const marker of document.markers ?? []) {
        if (ids.has(marker.id)) fail("VIDEO_EDITOR_DUPLICATE_MARKER");
        ids.add(marker.id);
      }
    },
  ],
  capabilities: { enums: {}, ranges: { "markers.count": [0, MAX_MARKERS] } },
  agentNotes: [
    "add_marker {time, label?, color?} drops a labelled marker on the timeline (ids are assigned for you), update_marker {markerId, time?, label?, color?} and remove_marker {markerId} edit it; set_range {in, out} sets the in/out work range (out must be after in) and clear_range removes it. The preview loops the range; markers and the range never change clips.",
  ],
} satisfies EditorFeature;
