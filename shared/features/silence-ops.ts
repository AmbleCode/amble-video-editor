import { z } from "zod";
import type {
  EditContext,
  EditResult,
  EditorDocument,
  EditorOperation,
  MediaClip,
} from "../editor";
import { durationNumber, fail, identifier, roundTime } from "./common";

// Silence removal ("auto-cut"). Detection needs decoded audio, so it runs in the open panel
// (client/silence/detect.ts) and finds spans; this file is the edit that applies spans.
// `remove_silences` is a core operation, not a feature reducer, because it is built from
// the existing split and delete operations: every rule they have (track locks, clip limit,
// split hooks that keep keyframes and fades continuous) applies unchanged, and the result is
// one history entry like a batch. editor.ts supplies `apply` so this file imports nothing
// at run time from it (the registry already imports editor types the other way round).

export const MAX_SILENCE_SPANS = 200;
/** Spans and the pieces around them must be at least this long (the split operation's limit). */
export const MIN_SILENCE_PIECE = 0.05;

export const silenceSpanSchema = z
  .strictObject({ start: durationNumber, end: durationNumber })
  .strict();
export type SilenceSpan = z.infer<typeof silenceSpanSchema>;

export const removeSilencesSchema = z
  .strictObject({
    type: z.literal("remove_silences"),
    clipId: identifier,
    /** Absolute timeline seconds, each inside the clip. Order and overlap do not matter. */
    spans: z.array(silenceSpanSchema).min(1).max(MAX_SILENCE_SPANS),
    /** Close each gap by moving later clips on the same track earlier (default true). */
    ripple: z.boolean().optional(),
  })
  .strict();
export type RemoveSilences = z.infer<typeof removeSilencesSchema>;

/**
 * The cuts that will actually be made: sorted, merged, clamped to the clip and snapped to
 * its edges so no piece shorter than the split limit is left behind. Throws on a span that
 * is backwards or lies wholly outside the clip, and on cuts that would remove everything.
 */
export function planSilenceCuts(
  clip: { start: number; duration: number },
  spans: readonly SilenceSpan[],
): SilenceSpan[] {
  const from = roundTime(clip.start);
  const to = roundTime(clip.start + clip.duration);
  const clamped: SilenceSpan[] = [];
  for (const span of spans) {
    if (!(span.end > span.start)) fail("VIDEO_EDITOR_SILENCE_SPAN");
    if (span.end <= from || span.start >= to) fail("VIDEO_EDITOR_SILENCE_RANGE");
    const start = Math.max(from, roundTime(span.start));
    const end = Math.min(to, roundTime(span.end));
    if (end - start >= MIN_SILENCE_PIECE) clamped.push({ start, end });
  }
  clamped.sort((a, b) => a.start - b.start);
  const merged: SilenceSpan[] = [];
  for (const span of clamped) {
    const last = merged[merged.length - 1];
    // Touching spans, and spans with less than a split piece between them, become one cut.
    if (last && span.start - last.end < MIN_SILENCE_PIECE) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  for (const span of merged) {
    if (span.start - from < MIN_SILENCE_PIECE) span.start = from;
    if (to - span.end < MIN_SILENCE_PIECE) span.end = to;
  }
  if (merged.length === 1 && merged[0]!.start === from && merged[0]!.end === to)
    fail("VIDEO_EDITOR_SILENCE_ALL");
  return merged;
}

function newClipId(before: EditorDocument, after: EditorDocument): string {
  const known = new Set(before.clips.map((clip) => clip.id));
  const created = after.clips.find((clip) => !known.has(clip.id));
  if (!created) fail("VIDEO_EDITOR_SILENCE_FAILED");
  return created.id;
}

/**
 * Cuts `operation.spans` out of the clip. Works from the last span to the first so earlier
 * positions stay valid while later clips move: split at the span's end, split at its start,
 * delete the middle piece (rippling the track unless `ripple` is false).
 */
export function removeSilences(
  input: EditorDocument,
  operation: RemoveSilences,
  context: EditContext,
  apply: (document: EditorDocument, operation: EditorOperation) => EditResult,
): EditResult {
  const clip = input.clips.find((candidate) => candidate.id === operation.clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  if (clip.kind !== "media") fail("VIDEO_EDITOR_CLIP_KIND");
  if ((clip as MediaClip).reverse) fail("VIDEO_EDITOR_SILENCE_REVERSED");
  const asset = input.assets.find((candidate) => candidate.id === (clip as MediaClip).assetId);
  if (asset?.kind === "image") fail("VIDEO_EDITOR_SILENCE_NO_AUDIO");
  const cuts = planSilenceCuts(clip, operation.spans);
  if (cuts.length === 0) return { document: input, label: "No change", changed: false };

  let current = input;
  let removed = 0;
  for (let index = cuts.length - 1; index >= 0; index -= 1) {
    const cut = cuts[index]!;
    const target = current.clips.find((candidate) => candidate.id === clip.id);
    if (!target) fail("VIDEO_EDITOR_SILENCE_FAILED");
    const targetEnd = roundTime(target.start + target.duration);
    if (cut.end < targetEnd) {
      current = apply(current, { type: "split_clip", clipId: target.id, at: cut.end }).document;
    }
    let middleId = target.id;
    if (cut.start > roundTime(target.start)) {
      const before = current;
      current = apply(current, { type: "split_clip", clipId: target.id, at: cut.start }).document;
      middleId = newClipId(before, current);
    }
    current = apply(
      current,
      operation.ripple === false
        ? { type: "remove_clip", clipId: middleId }
        : { type: "ripple_delete_clip", clipId: middleId },
    ).document;
    removed += cut.end - cut.start;
  }
  return {
    document: { ...current, revision: input.revision + 1, updatedAt: context.now },
    label: `Remove ${cuts.length} silence${cuts.length === 1 ? "" : "s"} (${removed.toFixed(1)}s)`,
    changed: true,
  };
}
