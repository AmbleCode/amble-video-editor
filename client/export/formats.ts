import type { BrowserWindow } from "../dom";

// What this browser can actually encode. The export dialog offers only formats for which
// MediaRecorder.isTypeSupported says yes; nothing is promised that the encoder cannot do.

export type ExportFormat = "webm" | "mp4";

const MIME_CANDIDATES: Record<ExportFormat, readonly string[]> = {
  mp4: ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1.42E01E", "video/mp4"],
  webm: [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ],
};

/** The first MIME type MediaRecorder reports it can write for `format`, or null. */
export function exportMime(browser: BrowserWindow, format: ExportFormat): string | null {
  const recorder = browser.MediaRecorder;
  if (!recorder) return null;
  return MIME_CANDIDATES[format].find((candidate) => recorder.isTypeSupported(candidate)) ?? null;
}

export interface ExportSupport {
  /** Formats that can be offered, in display order. */
  formats: ExportFormat[];
  mimes: Partial<Record<ExportFormat, string>>;
  /** Whether the faster-than-real-time WebCodecs path passed its probe. */
  fast: boolean;
}

export function probeExportSupport(browser: BrowserWindow | null, fast = false): ExportSupport {
  const support: ExportSupport = { formats: [], mimes: {}, fast };
  if (!browser) return support;
  for (const format of ["webm", "mp4"] as const) {
    const mime = exportMime(browser, format);
    if (mime) {
      support.formats.push(format);
      support.mimes[format] = mime;
    }
  }
  return support;
}

/**
 * Adds the formats the WebCodecs fast path can write to what MediaRecorder offers, so MP4
 * is available on a browser whose recorder cannot write it but whose H.264 encoder works.
 * Order stays WebM then MP4.
 */
export function withFastFormats(
  support: ExportSupport,
  fast: Readonly<Record<ExportFormat, boolean>>,
): ExportSupport {
  const formats = (["webm", "mp4"] as const).filter(
    (format) => support.formats.includes(format) || fast[format],
  );
  const mimes = { ...support.mimes };
  for (const format of formats) mimes[format] ??= `video/${format}`;
  const same =
    formats.length === support.formats.length && formats.every((f, i) => f === support.formats[i]);
  return same ? support : { ...support, formats, mimes };
}

/** The format a preset prefers when the browser can write it, else the first available. */
export function chooseFormat(support: ExportSupport, preferred: ExportFormat): ExportFormat | null {
  if (support.formats.includes(preferred)) return preferred;
  return support.formats[0] ?? null;
}

export interface FrameLayout {
  /** Where the project frame sits inside the output canvas. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Fits the project frame inside the output size with its own aspect ratio (letterbox or
 * pillarbox), so a 16:9 project exported as 9:16 is not stretched.
 */
export function frameLayout(
  projectWidth: number,
  projectHeight: number,
  outputWidth: number,
  outputHeight: number,
): FrameLayout {
  const scale = Math.min(outputWidth / projectWidth, outputHeight / projectHeight);
  const width = Math.min(outputWidth, Math.max(2, Math.round(projectWidth * scale)));
  const height = Math.min(outputHeight, Math.max(2, Math.round(projectHeight * scale)));
  return {
    x: Math.floor((outputWidth - width) / 2),
    y: Math.floor((outputHeight - height) / 2),
    width,
    height,
  };
}
