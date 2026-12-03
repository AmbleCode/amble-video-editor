// Pure helpers for tracks (stream B). A leaf module: it imports only types, so the render
// engine, the audio mix and the panel can call it without pulling in the editor core.
import type { EditorDocument, VideoTrack } from "../editor";

/** The fields visibility and audibility depend on; any `VideoTrack` fits. */
export interface TrackFlags {
  id: string;
  muted: boolean;
  hidden: boolean;
  solo?: boolean | undefined;
}

/** True when at least one track is soloed. */
export function hasSolo(tracks: readonly TrackFlags[]): boolean {
  return tracks.some((track) => track.solo === true);
}

/**
 * Whether a track's clips are drawn in the preview and the export. A hidden track never
 * shows. When any track is soloed, only soloed tracks show.
 */
export function isTrackVisible(tracks: readonly TrackFlags[], track: TrackFlags): boolean {
  if (track.hidden) return false;
  return !hasSolo(tracks) || track.solo === true;
}

/**
 * Whether a track's clips are heard in the preview and the export. Hidden tracks stay
 * silent (the renderer drops their clips), muted tracks are silent even when soloed, and
 * while any track is soloed the others are silent.
 */
export function isTrackAudible(tracks: readonly TrackFlags[], track: TrackFlags): boolean {
  return !track.muted && isTrackVisible(tracks, track);
}

const TRACK_PREFIX = { video: "V", audio: "A", title: "T" } as const;
const TRACK_LABEL = { video: "Video", audio: "Audio", title: "Titles" } as const;

/** The first unused id for a new track of this kind: V2, A2, T2, ... */
export function nextTrackId(tracks: readonly { id: string }[], kind: VideoTrack["kind"]): string {
  const used = new Set(tracks.map((track) => track.id));
  for (let number = 1; ; number += 1) {
    const candidate = `${TRACK_PREFIX[kind]}${number}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** The default display name for a new track: "Video 2", "Audio 2", "Titles 2". */
export function defaultTrackName(
  tracks: readonly { kind: VideoTrack["kind"] }[],
  kind: VideoTrack["kind"],
): string {
  const count = tracks.filter((track) => track.kind === kind).length + 1;
  return `${TRACK_LABEL[kind]} ${count}`;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Locked tracks keep their clips exactly as they are. Compares the document before and
 * after an edit and throws `VIDEO_EDITOR_TRACK_LOCKED` when a clip on a locked track was
 * added, changed, moved off, moved on to, or removed. Core calls this once for every
 * edit, so it also protects operations other streams add later.
 */
export function assertLockedTracksUntouched(before: EditorDocument, after: EditorDocument): void {
  const lockedBefore = new Set(
    before.tracks.filter((track) => track.locked).map((track) => track.id),
  );
  const lockedAfter = new Set(
    after.tracks.filter((track) => track.locked).map((track) => track.id),
  );
  if (lockedBefore.size === 0 && lockedAfter.size === 0) return;
  const afterById = new Map(after.clips.map((clip) => [clip.id, clip]));
  const beforeById = new Map(before.clips.map((clip) => [clip.id, clip]));
  for (const clip of before.clips) {
    if (!lockedBefore.has(clip.trackId)) continue;
    const next = afterById.get(clip.id);
    if (!next || stable(next) !== stable(clip)) throw new Error("VIDEO_EDITOR_TRACK_LOCKED");
  }
  for (const clip of after.clips) {
    if (!lockedAfter.has(clip.trackId)) continue;
    const previous = beforeById.get(clip.id);
    if (!previous || stable(previous) !== stable(clip))
      throw new Error("VIDEO_EDITOR_TRACK_LOCKED");
  }
}
