import type { VideoAsset, VideoClip } from "../shared/editor";

export const ACCEPT = "video/*,audio/*,image/*";
export const NUMERIC = /^\d+(?:\.\d+)?$/;
export const COLOR = /^#[0-9a-fA-F]{6}$/;

export function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.match(/(?:VIDEO_EDITOR|LYRE_FILES)_[A-Z_]+/)?.[0] ?? "VIDEO_EDITOR_FAILED";
}

export function randomId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?(): string } }).crypto;
  return crypto?.randomUUID?.() ?? `renderer-${Math.random().toString(36).slice(2)}`;
}

/** m:ss.s, used for asset lengths. */
export function seconds(value: number): string {
  return `${Math.floor(value / 60)}:${(value % 60).toFixed(1).padStart(4, "0")}`;
}

/** hh:mm:ss:ff at the project frame rate, used by the player. */
export function timecode(value: number, fps: number): string {
  const safe = Math.max(0, value);
  const frames = Math.floor(safe * fps + 1e-6);
  const rate = Math.max(1, Math.round(fps));
  const whole = Math.floor(frames / rate);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(whole / 3600))}:${pad(Math.floor((whole % 3600) / 60))}:${pad(whole % 60)}:${pad(frames % rate)}`;
}

/** Largest box with the project's aspect ratio that fits inside the measured stage. */
export function fitBox(
  width: number,
  height: number,
  ratio: number,
): { width: number; height: number } {
  if (width <= 0 || height <= 0 || !Number.isFinite(ratio) || ratio <= 0)
    return { width: 0, height: 0 };
  const fitted = Math.min(width, height * ratio);
  return { width: Math.floor(fitted), height: Math.floor(fitted / ratio) };
}

export function numberDraft(value: string, fallback: number): number {
  return NUMERIC.test(value) ? Number(value) : fallback;
}

export function clipName(assets: VideoAsset[], clip: VideoClip): string {
  if (clip.kind === "title") return clip.title.text;
  if (clip.kind === "shape") return `Shape ${clip.shape.type}`;
  if (clip.kind === "adjustment") return "Adjustment layer";
  return assets.find((asset) => asset.id === clip.assetId)?.name ?? "Media";
}

export function statusLabel(busy: string | null, exporting: string | null): string {
  if (busy) return busy;
  if (exporting) return "Rendering export";
  return "Agent and manual edits share history";
}

export function friendlyError(code: string): string {
  if (code === "VIDEO_EDITOR_MOVED")
    return "This project is now edited in the desktop app's editor. This copy is read-only.";
  if (code === "VIDEO_EDITOR_REVISION_CONFLICT")
    return "The project changed. Review the latest revision, then retry.";
  if (code === "VIDEO_EDITOR_EXPORT_FORMAT")
    return "This browser cannot encode that format. Try WebM or update the desktop app.";
  if (code === "VIDEO_EDITOR_EXPORT_EMPTY") return "Add at least one clip before exporting.";
  if (code === "VIDEO_EDITOR_EXPORT_LIMIT")
    return "Exports are limited to 10 minutes in this source implementation.";
  if (code === "VIDEO_EDITOR_EXPORT_BUSY")
    return "An export is already queued or rendering. Check or cancel it first.";
  if (code === "VIDEO_EDITOR_EXPORT_STALE")
    return "The project changed after this export was queued. Start a new export.";
  if (code === "VIDEO_EDITOR_MEDIA_FAILED")
    return "The editor could not decode that media in this browser.";
  if (code === "VIDEO_EDITOR_EXPORT_TIMEOUT")
    return "The renderer stopped reporting before the export completed. Inspect the job before retrying.";
  if (code === "VIDEO_EDITOR_ASSET_IN_USE")
    return "Remove the clips that use this media before forgetting it.";
  if (code === "VIDEO_EDITOR_IMPORT_LIMIT")
    return "The selected file exceeds this editor's bounded import size.";
  if (code === "LYRE_FILES_TOO_LARGE")
    return "Workspace imports use the existing 16 MiB file-gateway read limit.";
  if (code === "VIDEO_EDITOR_DURATION_LIMIT")
    return "Media longer than 60 minutes is outside this editor's supported project length.";
  if (code === "VIDEO_EDITOR_SCOPE_DENIED")
    return "This workspace is not active in the selected project.";
  if (code === "VIDEO_EDITOR_PROJECT_CORRUPT")
    return "The project file could not be read and no previous copy was usable. The damaged file was preserved for recovery.";
  if (code === "VIDEO_EDITOR_OVERLAP")
    return "That clip would overlap another clip on the same track.";
  if (code === "VIDEO_EDITOR_TRACK_KIND") return "Choose a compatible video, audio or title track.";
  if (code === "VIDEO_EDITOR_MEDIA_RANGE") return "That trim is outside the source media.";
  if (code === "VIDEO_EDITOR_DURATION_UNKNOWN")
    return "This file's length could not be read, so it was not added. Re-import it from your computer.";
  if (code === "VIDEO_EDITOR_MARKER_NOT_FOUND")
    return "That marker no longer exists. The project changed; try again.";
  if (code === "VIDEO_EDITOR_MARKER_LIMIT")
    return "This project already has the maximum number of markers.";
  if (code === "VIDEO_EDITOR_DUPLICATE_MARKER")
    return "Two markers share an id. Reload the project and try again.";
  if (code === "VIDEO_EDITOR_RANGE_INVALID") return "The out point must come after the in point.";
  if (code === "VIDEO_EDITOR_MASTER_EMPTY")
    return "Choose what to change: normalize, limiter, or both.";
  if (code === "VIDEO_EDITOR_MASTER_TARGET")
    return "Give a loudness target as a number or a name, not both.";
  if (code === "VIDEO_EDITOR_REFRAME_SIZE")
    return "That shape would make the picture smaller than the editor allows. Pick another ratio.";
  if (code === "VIDEO_EDITOR_SILENCE_SPAN") return "A silence span must end after it starts.";
  if (code === "VIDEO_EDITOR_SILENCE_RANGE")
    return "A silence span lies outside the selected clip. Find the silences again; the clip may have moved.";
  if (code === "VIDEO_EDITOR_SILENCE_ALL")
    return "Those silences cover the whole clip. Remove the clip instead.";
  if (code === "VIDEO_EDITOR_SILENCE_REVERSED")
    return "A reversed clip cannot be cut by silence. Un-reverse it first.";
  if (code === "VIDEO_EDITOR_SILENCE_NO_AUDIO") return "Images have no sound to detect silence in.";
  if (code === "VIDEO_EDITOR_SILENCE_TOO_LARGE")
    return "This media is too long or large to analyse here.";
  if (code === "VIDEO_EDITOR_SILENCE_CANCELLED") return "The silence scan was cancelled.";
  if (code === "VIDEO_EDITOR_CAPTION_UNSUPPORTED")
    return "This browser cannot run the speech recogniser (it needs WebAssembly and audio decoding). Use the desktop app, or add captions from a transcript.";
  if (code === "VIDEO_EDITOR_CAPTION_HOST_OLD")
    return "This computer's Amble is too old to supply the recogniser. Update Amble on the computer that hosts this project.";
  if (code === "VIDEO_EDITOR_CAPTION_RUNTIME_MISSING")
    return "The recogniser files are missing from the installed video editor. Reinstall the extension.";
  if (code === "VIDEO_EDITOR_CAPTION_RUNTIME_BLOCKED")
    return "This Amble app cannot start the recogniser. Update the Amble app on this device.";
  if (code === "VIDEO_EDITOR_CAPTION_RUNTIME_DAMAGED")
    return "The recogniser files in the installed video editor are damaged. Reinstall the extension.";
  if (code === "VIDEO_EDITOR_CAPTION_MODEL_MISSING")
    return "The speech model is not downloaded. Download it, then try again.";
  if (code === "VIDEO_EDITOR_CAPTION_DOWNLOAD")
    return "The model download failed (network or server error). Nothing partial was kept; check the connection and retry.";
  if (code === "VIDEO_EDITOR_CAPTION_CHECKSUM")
    return "A downloaded file did not match its expected checksum and was discarded. Retry the download.";
  if (code === "VIDEO_EDITOR_CAPTION_CANCELLED") return "Cancelled.";
  if (code === "VIDEO_EDITOR_CAPTION_TOO_LONG")
    return "This clip is too long to caption in one go (30 minutes at most). Split it first.";
  if (code === "VIDEO_EDITOR_CAPTION_FAILED" || code === "VIDEO_EDITOR_CAPTION_NOT_LOADED")
    return "The speech recogniser stopped with an error. Nothing was added; try again.";
  if (code === "VIDEO_EDITOR_CAPTION_ASSET") return "That file is not part of the speech model.";
  if (code === "VIDEO_EDITOR_SILENCE_FAILED")
    return "The silences could not be removed. Nothing changed; try again.";
  if (code === "VIDEO_EDITOR_TRACK_LOCKED")
    return "That track is locked. Unlock it to change its clips.";
  if (code === "VIDEO_EDITOR_TRACK_LIMIT") return "A project can have at most 12 tracks.";
  if (code === "VIDEO_EDITOR_TRACK_NOT_EMPTY")
    return "Move or delete the clips on that track before removing it.";
  if (code === "VIDEO_EDITOR_TRACK_LAST") return "A project needs at least one track.";
  if (code === "VIDEO_EDITOR_TRACK_INDEX") return "That track position does not exist.";
  if (code === "VIDEO_EDITOR_GAP_NOT_FOUND") return "There is no gap at that time on this track.";
  if (code === "VIDEO_EDITOR_NO_NEIGHBOUR")
    return "Sliding needs a clip touching this one on the same track.";
  if (code === "VIDEO_EDITOR_NOT_ADJACENT") return "Those clips do not touch on the same track.";
  if (code === "VIDEO_EDITOR_EDIT_UNSUPPORTED")
    return "Reversed clips cannot be slid or rolled yet.";
  if (code === "VIDEO_EDITOR_PASTE_INVALID")
    return "The copied clip data is not valid. Copy the clip again.";
  if (code === "VIDEO_EDITOR_SELECTION_INVALID")
    return "The same clip was selected twice. Reselect and try again.";
  if (code === "VIDEO_EDITOR_SELECTION_LIMIT") return "Select at most 20 clips for this action.";
  if (code === "VIDEO_EDITOR_OPERATION_UNKNOWN")
    return "This editor does not support that operation yet.";
  if (code === "VIDEO_EDITOR_AUDIO_FADE_RANGE")
    return "Fades cannot be longer than the clip, and together they cannot exceed it.";
  if (code === "VIDEO_EDITOR_AUDIO_DUCK_SOURCE")
    return "Choose a different audio or video track as the voice to duck under.";
  if (code === "VIDEO_EDITOR_AUDIO_UNSUPPORTED") return "this browser cannot render audio offline";
  if (code === "VIDEO_EDITOR_AUDIO_NO_TRACK") return "this media has no sound";
  if (code === "VIDEO_EDITOR_AUDIO_DECODE") return "some media audio could not be decoded";
  if (code === "VIDEO_EDITOR_AUDIO_SOURCE_UNAVAILABLE")
    return "some media audio could not be read; close and reopen the project, then try again";
  if (code === "VIDEO_EDITOR_AUDIO_MEMORY")
    return "the project's audio is too large to mix in memory";
  if (code === "VIDEO_EDITOR_KEYFRAME_PROPERTY")
    return "That property cannot be animated on this clip.";
  if (code === "VIDEO_EDITOR_KEYFRAME_VALUE")
    return "That value is outside the allowed range for this property.";
  if (code === "VIDEO_EDITOR_KEYFRAME_TIME")
    return "Keyframes must sit between the start and the end of the clip.";
  if (code === "VIDEO_EDITOR_KEYFRAME_ORDER") return "Another keyframe is already at that time.";
  if (code === "VIDEO_EDITOR_KEYFRAME_LIMIT")
    return "This clip has the maximum number of keyframes.";
  if (code === "VIDEO_EDITOR_KEYFRAME_NOT_FOUND")
    return "That keyframe no longer exists. The project changed; try again.";
  if (code === "VIDEO_EDITOR_TRANSITION_TARGET")
    return "Transitions apply to video, image, title and shape clips.";
  if (code === "VIDEO_EDITOR_TRANSITION_DURATION")
    return "The transition is longer than the clip (both ends together cannot exceed it).";
  if (code === "VIDEO_EDITOR_TRANSITION_HANDLE")
    return "The previous clip has no spare footage after its end for a transition that long. Shorten it or trim that clip.";
  if (code === "VIDEO_EDITOR_TRANSITION_NOT_FOUND")
    return "That clip has no transition on that edge.";
  if (code === "VIDEO_EDITOR_SPEED_DURATION")
    return "At that speed the clip would be shorter than a frame.";
  if (code === "VIDEO_EDITOR_REVERSE_UNSUPPORTED")
    return "Audio clips cannot be reversed in the browser.";
  // Stream E: text, shapes, SVG and captions.
  if (code === "VIDEO_EDITOR_FONT_UNKNOWN")
    return "That font is not in the safe system font list. Pick one from the Font row.";
  if (code === "VIDEO_EDITOR_PRESET_UNKNOWN") return "That style preset does not exist.";
  if (code === "VIDEO_EDITOR_STICKER_UNKNOWN")
    return "That sticker is not in the sticker list. Use an emoji or a listed sticker id.";
  if (code === "VIDEO_EDITOR_SHAPE_INVALID")
    return "That shape is missing something it needs (an emoji for a sticker, markup for an SVG).";
  if (code === "VIDEO_EDITOR_SVG_UNSAFE")
    return "That SVG contains scripts, external references or other content the editor never accepts.";
  if (code === "VIDEO_EDITOR_SVG_INVALID")
    return "That SVG could not be read. It needs a viewBox and only plain shapes, paths and gradients.";
  if (code === "VIDEO_EDITOR_SVG_TOO_LARGE")
    return "That SVG is too large or too detailed. Simplify it to under 20,000 characters.";
  if (code === "VIDEO_EDITOR_SUBTITLE_RANGE")
    return "A caption must end after it starts and stay within the project length.";
  if (code === "VIDEO_EDITOR_SUBTITLE_TEXT")
    return "Caption text cannot be empty or longer than 500 characters, and a split needs text on both sides.";
  if (code === "VIDEO_EDITOR_SUBTITLE_NOT_FOUND")
    return "That caption no longer exists. The project changed; try again.";
  if (code === "VIDEO_EDITOR_SUBTITLE_LIMIT")
    return "This project already has the maximum of 2,000 captions.";
  if (code === "VIDEO_EDITOR_SUBTITLE_IMPORT_EMPTY")
    return "No usable captions were found in that file. Use an SRT or WebVTT file.";
  if (code === "VIDEO_EDITOR_DUPLICATE_SUBTITLE")
    return "Two captions share an id. Reload the project and try again.";
  // Stream F: projects, history, export options, packages, recording.
  if (code === "VIDEO_EDITOR_PROJECT_NOT_FOUND")
    return "That video project no longer exists in this workspace. Pick another from the project list.";
  if (code === "VIDEO_EDITOR_PROJECT_LAST")
    return "A workspace keeps at least one video project. Create another before deleting this one.";
  if (code === "VIDEO_EDITOR_PROJECT_LIMIT")
    return "This workspace already has the maximum of 50 video projects.";
  if (code === "VIDEO_EDITOR_HISTORY_RANGE")
    return "The history changed and that step is no longer available. Review the list and try again.";
  if (code === "VIDEO_EDITOR_TEMPLATE_NOT_FOUND") return "That template does not exist.";
  if (code === "VIDEO_EDITOR_EXPORT_OPTIONS")
    return "Those export settings are not valid: pick a listed preset, a size up to 4K, and a bitrate that keeps the file under 1 GiB.";
  if (code === "VIDEO_EDITOR_EXPORT_RANGE")
    return "The export range must sit inside the project and be at least 0.1 seconds long.";
  if (code === "VIDEO_EDITOR_THUMBNAIL_INVALID") return "The preview image could not be stored.";
  if (code === "VIDEO_EDITOR_PACKAGE_INVALID")
    return "That file is not a valid video project package, or it is damaged.";
  if (code === "VIDEO_EDITOR_PACKAGE_UNSAFE_PATH")
    return "That package contains file paths the editor refuses to unpack. It was not imported.";
  if (code === "VIDEO_EDITOR_PACKAGE_LIMIT")
    return "That package is larger than this editor accepts (1 GiB, 400 files).";
  if (code === "VIDEO_EDITOR_PACKAGE_CRC")
    return "A file inside that package is damaged (checksum mismatch). It was not imported.";
  if (code === "VIDEO_EDITOR_PACKAGE_UNSUPPORTED")
    return "That archive uses compression, encryption or ZIP64, which the editor does not read. Export a package from the editor instead.";
  if (code === "VIDEO_EDITOR_MEDIA_TYPE")
    return "That file is not a video, audio or image file the editor can import.";
  if (code === "VIDEO_EDITOR_RECORD_DENIED")
    return "The browser was not allowed to record. Allow camera, microphone or screen access in the browser's site settings, then try again.";
  if (code === "VIDEO_EDITOR_RECORD_UNAVAILABLE") return "This browser cannot record that source.";
  if (code === "VIDEO_EDITOR_RECORD_EMPTY")
    return "Nothing was recorded. Record for at least a second.";
  if (code === "VIDEO_EDITOR_RECORD_FAILED")
    return "The recording stopped unexpectedly. Nothing was added to the project.";
  if (code === "VIDEO_EDITOR_VISUAL_EMPTY") return "Choose at least one value to change.";
  if (code === "VIDEO_EDITOR_CLIP_KIND") return "That setting does not apply to this kind of clip.";
  if (code === "VIDEO_EDITOR_CLIP_NOT_FOUND")
    return "That clip no longer exists. Select a clip on the timeline.";
  if (code === "VIDEO_EDITOR_CROP_RANGE")
    return "Crop edges on opposite sides may not add up to more than 95%.";
  if (code === "VIDEO_EDITOR_LOOK_UNKNOWN") return "That look is not in the library.";
  if (code === "VIDEO_EDITOR_LUT_INVALID") return "That LUT file is not a valid 3D .cube table.";
  if (code === "VIDEO_EDITOR_LUT_TOO_LARGE")
    return "That LUT is too large. Use a 3D .cube table up to 65 points per side.";
  return `${code}: Inspect the project and current state before retrying.`;
}
