import type { EditorDocument } from "../../shared/editor";
import { projectDuration } from "../../shared/editor";
import {
  DEFAULT_AUDIO_BITRATE,
  DEFAULT_VIDEO_BITRATE,
  EXPORT_PRESETS,
  estimateExport,
  estimateExportSeconds,
  exportPresetById,
  resolveExportOptions,
  type ExportPreset,
} from "../../shared/export-options";
import { frameLayout, chooseFormat, type ExportFormat, type ExportSupport } from "./formats";
import type { ExportRequest } from "./types";

export const FPS_CHOICES = [24, 25, 30, 60] as const;

export interface ExportDialogChoices {
  presetId: string;
  format: ExportFormat | null;
  /** Empty strings mean "use the preset's value". */
  customWidth: string;
  customHeight: string;
  fps: number | null;
  videoMbps: string;
  audioKbps: string;
  useRange: boolean;
}

export function initialChoices(support: ExportSupport): ExportDialogChoices {
  const preset = EXPORT_PRESETS[0]!;
  return {
    presetId: preset.id,
    format: chooseFormat(support, preset.preferredFormat),
    customWidth: "",
    customHeight: "",
    fps: null,
    videoMbps: "",
    audioKbps: "",
    useRange: false,
  };
}

/** Picking a preset resets the size, frame rate and bitrate overrides and the preferred format. */
export function choosePreset(
  choices: ExportDialogChoices,
  preset: ExportPreset,
  support: ExportSupport,
): ExportDialogChoices {
  return {
    ...choices,
    presetId: preset.id,
    format: chooseFormat(support, preset.preferredFormat),
    customWidth: "",
    customHeight: "",
    fps: null,
    videoMbps: "",
    audioKbps: "",
  };
}

export interface ExportDialogModel {
  request: ExportRequest;
  format: ExportFormat | null;
  width: number;
  height: number;
  fps: number;
  duration: number;
  estimatedBytes: number;
  estimatedSeconds: number;
  letterboxed: boolean;
  /** A VIDEO_EDITOR_* code when the choices cannot be exported, else null. */
  error: string | null;
}

function positiveNumber(text: string): number | null {
  if (!/^\d+(?:\.\d+)?$/.test(text.trim())) return null;
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Turns the dialog's choices into the request the server will validate, plus what to show
 * (size, length, estimates). Uses the same validation as the server so the Start button is
 * only enabled for something the server will accept.
 */
export function buildExportModel(
  document: EditorDocument,
  choices: ExportDialogChoices,
  support: ExportSupport,
  fast = false,
): ExportDialogModel {
  const preset = exportPresetById(choices.presetId) ?? EXPORT_PRESETS[0]!;
  const request: ExportRequest = { preset: preset.id };
  const hasCustomSize = choices.customWidth.trim() !== "" || choices.customHeight.trim() !== "";
  let error: string | null = null;
  if (hasCustomSize) {
    const width = positiveNumber(choices.customWidth);
    const height = positiveNumber(choices.customHeight);
    if (width === null || height === null) error = "VIDEO_EDITOR_EXPORT_OPTIONS";
    else {
      request.width = Math.round(width);
      request.height = Math.round(height);
    }
  }
  if (choices.fps !== null) request.fps = choices.fps;
  if (choices.videoMbps.trim() !== "") {
    const mbps = positiveNumber(choices.videoMbps);
    if (mbps === null) error = "VIDEO_EDITOR_EXPORT_OPTIONS";
    else request.videoBitrate = Math.round(mbps * 1_000_000);
  }
  if (choices.audioKbps.trim() !== "") {
    const kbps = positiveNumber(choices.audioKbps);
    if (kbps === null) error = "VIDEO_EDITOR_EXPORT_OPTIONS";
    else request.audioBitrate = Math.round(kbps * 1000);
  }
  const whole = projectDuration(document);
  if (choices.useRange && document.range) {
    request.range = { in: document.range.in, out: Math.min(document.range.out, whole) };
  }
  if (!choices.format) error = error ?? "VIDEO_EDITOR_EXPORT_FORMAT";

  let width = document.width;
  let height = document.height;
  let fps = document.fps;
  let duration = request.range ? request.range.out - request.range.in : whole;
  let videoBitrate = DEFAULT_VIDEO_BITRATE;
  let audioBitrate = DEFAULT_AUDIO_BITRATE;
  if (!error) {
    try {
      const resolved = resolveExportOptions(
        { ...request, fps: request.fps ?? preset.fps ?? document.fps },
        { width: document.width, height: document.height, fps: document.fps, duration: whole },
      );
      width = resolved.width;
      height = resolved.height;
      fps = resolved.fps;
      duration = resolved.duration;
      videoBitrate = resolved.videoBitrate ?? DEFAULT_VIDEO_BITRATE;
      audioBitrate = resolved.audioBitrate ?? DEFAULT_AUDIO_BITRATE;
      request.fps = fps;
    } catch (failure) {
      error =
        failure instanceof Error ? failure.message.slice(0, 40) : "VIDEO_EDITOR_EXPORT_OPTIONS";
    }
  }
  if (!error && whole < 0.02) error = "VIDEO_EDITOR_EXPORT_EMPTY";
  const layout = frameLayout(document.width, document.height, width, height);
  return {
    request,
    format: choices.format,
    width,
    height,
    fps,
    duration,
    estimatedBytes: estimateExport({ duration, videoBitrate, audioBitrate }).bytes,
    estimatedSeconds: estimateExportSeconds({
      duration,
      pixels: width * height,
      engine: fast ? "fast" : "realtime",
    }),
    letterboxed: layout.width !== width || layout.height !== height,
    error,
  };
}
