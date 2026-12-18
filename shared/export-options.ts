import { z } from "zod";
import { durationNumber } from "./features/common";
import { VIDEO_EDITOR_MAX_EXPORT_BYTES } from "./limits";

// Export presets, option validation and size estimates. Pure: the server validates and
// stores what the panel asked for, the panel uses the same functions to build its dialog.

export type ExportFormat = "webm" | "mp4";

export const EXPORT_LIMITS = {
  width: [160, 7680],
  height: [160, 4320],
  /** Output pixels are capped at 4K UHD: the canvas encoder cannot do more reliably. */
  maxPixels: 3840 * 2160,
  videoBitrate: [100_000, 100_000_000],
  audioBitrate: [32_000, 512_000],
  fps: [1, 60],
  minRangeSeconds: 0.1,
} as const;

export const DEFAULT_VIDEO_BITRATE = 8_000_000;
export const DEFAULT_AUDIO_BITRATE = 192_000;

export interface ExportPreset {
  id: string;
  label: string;
  description: string;
  /** `null` means "use the project's own size". */
  width: number | null;
  height: number | null;
  fps: number | null;
  videoBitrate: number;
  audioBitrate: number;
  /** Format the preset suggests when the browser can encode it. */
  preferredFormat: ExportFormat;
}

export const EXPORT_PRESETS: readonly ExportPreset[] = [
  {
    id: "project",
    label: "Match project",
    description: "The project's own size and frame rate.",
    width: null,
    height: null,
    fps: null,
    videoBitrate: DEFAULT_VIDEO_BITRATE,
    audioBitrate: DEFAULT_AUDIO_BITRATE,
    preferredFormat: "webm",
  },
  {
    id: "youtube-1080p",
    label: "YouTube 1080p",
    description: "1920 x 1080, 30 fps. Good default for the web.",
    width: 1920,
    height: 1080,
    fps: 30,
    videoBitrate: 10_000_000,
    audioBitrate: 192_000,
    preferredFormat: "mp4",
  },
  {
    id: "youtube-4k",
    label: "YouTube 4K",
    description: "3840 x 2160, 30 fps. Large file, slow to render.",
    width: 3840,
    height: 2160,
    fps: 30,
    videoBitrate: 32_000_000,
    audioBitrate: 256_000,
    preferredFormat: "mp4",
  },
  {
    id: "vertical-9x16",
    label: "Shorts / Reels / TikTok",
    description: "1080 x 1920 vertical, 30 fps.",
    width: 1080,
    height: 1920,
    fps: 30,
    videoBitrate: 9_000_000,
    audioBitrate: 160_000,
    preferredFormat: "mp4",
  },
  {
    id: "square-1x1",
    label: "Instagram square",
    description: "1080 x 1080, 30 fps.",
    width: 1080,
    height: 1080,
    fps: 30,
    videoBitrate: 7_000_000,
    audioBitrate: 160_000,
    preferredFormat: "mp4",
  },
  {
    id: "web-720p",
    label: "Web 720p",
    description: "1280 x 720, 30 fps. Small file for sharing in chat.",
    width: 1280,
    height: 720,
    fps: 30,
    videoBitrate: 4_000_000,
    audioBitrate: 128_000,
    preferredFormat: "webm",
  },
  {
    id: "draft-360p",
    label: "Quick draft",
    description: "640 x 360, 24 fps, low bitrate. Fast check of timing.",
    width: 640,
    height: 360,
    fps: 24,
    videoBitrate: 1_200_000,
    audioBitrate: 96_000,
    preferredFormat: "webm",
  },
];

export function exportPresetById(id: string): ExportPreset | null {
  return EXPORT_PRESETS.find((preset) => preset.id === id) ?? null;
}

export const exportRangeSchema = z
  .strictObject({ in: durationNumber, out: durationNumber })
  .strict();
export type ExportRange = z.infer<typeof exportRangeSchema>;

/** Optional export fields shared by the start RPC and the stored job. */
export const exportOptionFields = {
  preset: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  width: z.number().int().min(EXPORT_LIMITS.width[0]).max(EXPORT_LIMITS.width[1]).optional(),
  height: z.number().int().min(EXPORT_LIMITS.height[0]).max(EXPORT_LIMITS.height[1]).optional(),
  videoBitrate: z
    .number()
    .int()
    .min(EXPORT_LIMITS.videoBitrate[0])
    .max(EXPORT_LIMITS.videoBitrate[1])
    .optional(),
  audioBitrate: z
    .number()
    .int()
    .min(EXPORT_LIMITS.audioBitrate[0])
    .max(EXPORT_LIMITS.audioBitrate[1])
    .optional(),
  range: exportRangeSchema.optional(),
};

export interface ExportOptionsInput {
  preset?: string | undefined;
  width?: number | undefined;
  height?: number | undefined;
  fps?: number | undefined;
  videoBitrate?: number | undefined;
  audioBitrate?: number | undefined;
  range?: { in: number; out: number } | undefined;
}

export interface ResolvedExportOptions {
  preset?: string;
  width: number;
  height: number;
  fps: number;
  videoBitrate?: number;
  audioBitrate?: number;
  range?: ExportRange;
  /** Seconds that will be rendered. */
  duration: number;
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** Largest size with `source`'s aspect that fits inside the pixel cap, even dimensions. */
export function fitPixels(width: number, height: number): { width: number; height: number } {
  const pixels = width * height;
  if (pixels <= EXPORT_LIMITS.maxPixels) return { width: even(width), height: even(height) };
  const scale = Math.sqrt(EXPORT_LIMITS.maxPixels / pixels);
  return { width: even(width * scale), height: even(height * scale) };
}

function resolveDimensions(
  input: ExportOptionsInput,
  preset: ReturnType<typeof exportPresetById>,
  project: { width: number; height: number },
): { width: number; height: number } {
  const width = input.width ?? preset?.width ?? null;
  const height = input.height ?? preset?.height ?? null;
  if (width === null || height === null) return fitPixels(project.width, project.height);
  return { width, height };
}

function validateDimensions(width: number, height: number) {
  if (
    width < EXPORT_LIMITS.width[0] ||
    width > EXPORT_LIMITS.width[1] ||
    height < EXPORT_LIMITS.height[0] ||
    height > EXPORT_LIMITS.height[1] ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width * height > EXPORT_LIMITS.maxPixels
  )
    throw new Error("VIDEO_EDITOR_EXPORT_OPTIONS");
}

function resolveFps(
  input: ExportOptionsInput,
  preset: ReturnType<typeof exportPresetById>,
): number {
  const fps = input.fps ?? preset?.fps ?? 30;
  if (!Number.isInteger(fps) || fps < EXPORT_LIMITS.fps[0] || fps > EXPORT_LIMITS.fps[1])
    throw new Error("VIDEO_EDITOR_EXPORT_OPTIONS");
  return fps;
}

function presetBitrate(
  preset: ReturnType<typeof exportPresetById>,
  key: "videoBitrate" | "audioBitrate",
): number | undefined {
  return preset && preset.id !== "project" ? preset[key] : undefined;
}

function checkBitrate(value: number | undefined, range: readonly [number, number]) {
  if (value !== undefined && (!Number.isInteger(value) || value < range[0] || value > range[1]))
    throw new Error("VIDEO_EDITOR_EXPORT_OPTIONS");
}

function resolveExportRange(
  input: ExportOptionsInput,
  project: { duration: number },
): { duration: number; range: ExportRange | undefined } {
  if (!input.range) return { duration: project.duration, range: undefined };
  const start = Math.round(input.range.in * 1000) / 1000;
  const end = Math.round(input.range.out * 1000) / 1000;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end - start < EXPORT_LIMITS.minRangeSeconds ||
    end > project.duration + 0.001
  )
    throw new Error("VIDEO_EDITOR_EXPORT_RANGE");
  const range = { in: start, out: Math.min(end, project.duration) };
  return { duration: Math.round((range.out - range.in) * 1000) / 1000, range };
}

/**
 * Validates export options against the project and fills defaults from the preset. Throws
 * VIDEO_EDITOR_EXPORT_OPTIONS or VIDEO_EDITOR_EXPORT_RANGE. The result has only fields the
 * caller (or the preset) actually chose, apart from width, height, fps and duration.
 */
export function resolveExportOptions(
  input: ExportOptionsInput,
  project: { width: number; height: number; fps: number; duration: number },
): ResolvedExportOptions {
  const preset = input.preset === undefined ? null : exportPresetById(input.preset);
  if (input.preset !== undefined && !preset) throw new Error("VIDEO_EDITOR_EXPORT_OPTIONS");
  if ((input.width !== undefined) !== (input.height !== undefined))
    throw new Error("VIDEO_EDITOR_EXPORT_OPTIONS");
  const dimensions = resolveDimensions(input, preset, project);
  validateDimensions(dimensions.width, dimensions.height);
  const width = even(dimensions.width);
  const height = even(dimensions.height);
  const fps = resolveFps(input, preset);
  const videoBitrate = input.videoBitrate ?? presetBitrate(preset, "videoBitrate");
  const audioBitrate = input.audioBitrate ?? presetBitrate(preset, "audioBitrate");
  checkBitrate(videoBitrate, EXPORT_LIMITS.videoBitrate);
  checkBitrate(audioBitrate, EXPORT_LIMITS.audioBitrate);
  const { duration, range } = resolveExportRange(input, project);
  const estimated = estimateExport({
    duration,
    videoBitrate: videoBitrate ?? DEFAULT_VIDEO_BITRATE,
    audioBitrate: audioBitrate ?? DEFAULT_AUDIO_BITRATE,
  }).bytes;
  if (estimated > VIDEO_EDITOR_MAX_EXPORT_BYTES * 0.9)
    throw new Error("VIDEO_EDITOR_EXPORT_OPTIONS");
  return {
    ...(preset ? { preset: preset.id } : {}),
    width,
    height,
    fps,
    ...(videoBitrate !== undefined ? { videoBitrate } : {}),
    ...(audioBitrate !== undefined ? { audioBitrate } : {}),
    ...(range ? { range } : {}),
    duration,
  };
}

export interface ExportEstimate {
  /** Approximate output size in bytes (constant-bitrate model plus container overhead). */
  bytes: number;
}

export function estimateExport(input: {
  duration: number;
  videoBitrate: number;
  audioBitrate: number;
}): ExportEstimate {
  const bits = (input.videoBitrate + input.audioBitrate) * Math.max(0, input.duration);
  return { bytes: Math.ceil((bits / 8) * 1.03) };
}

/**
 * Rough wall-clock time. The MediaRecorder path renders in real time; the WebCodecs path
 * is faster than real time and is modelled with a conservative speed-up.
 */
export function estimateExportSeconds(input: {
  duration: number;
  pixels: number;
  engine: "realtime" | "fast";
}): number {
  if (input.engine === "realtime") return Math.max(1, Math.round(input.duration + 2));
  const load = Math.max(0.25, input.pixels / (1920 * 1080));
  return Math.max(1, Math.round(input.duration * 0.35 * load + 2));
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}
