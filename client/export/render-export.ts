import { projectDuration, type EditorDocument, type VideoAsset } from "../../shared/editor";
import { prepareExportAudio, type ExportAudio } from "../audio/export-audio";
import { CompositionEngine } from "../composition";
import {
  browserWindow,
  type BrowserWindow,
  type DomBlob,
  type DomMediaRecorder,
  type DomMediaStream,
} from "../dom";
import { DEFAULT_AUDIO_BITRATE, DEFAULT_VIDEO_BITRATE } from "../../shared/export-options";
import { exportFast, planFastExport } from "./fast-export";
import { exportMime, frameLayout } from "./formats";

// The export render loop (canvas + MediaRecorder). Stream F owns this file.
export interface CompositionExport {
  blob: DomBlob;
  mime: string;
  duration: number;
  /** Notices the user should see, e.g. audio fell back to real-time capture (stream D). */
  warnings?: string[];
}

export async function exportComposition(input: {
  document: EditorDocument;
  resolveUrl: (asset: VideoAsset) => Promise<string>;
  fps: number;
  format: "webm" | "mp4";
  /** Stream F: output size (default: the project size) and encoder bitrates in bits per second. */
  width?: number;
  height?: number;
  videoBitrate?: number;
  audioBitrate?: number;
  /** Stream F: try the faster-than-real-time WebCodecs path for WebM or MP4 (default true). */
  fast?: boolean;
  /** Stream F: reports which path rendered the file. */
  onEngine?: (engine: "fast" | "realtime") => void;
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
  browser?: BrowserWindow;
  /** Stream D: called with each audio warning as it happens (also returned in `warnings`). */
  onWarning?: (message: string) => void;
  /** Stream D: timeline window the audio mix covers; defaults to the whole project. */
  range?: { in: number; out: number };
}): Promise<CompositionExport> {
  if (input.signal?.aborted) throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");
  const browser = input.browser ?? browserWindow();
  if (!browser) throw new Error("VIDEO_EDITOR_WEB_ONLY");
  const whole = projectDuration(input.document);
  // Stream F: only the in/out range is rendered when one is given.
  const start = input.range ? Math.max(0, Math.min(input.range.in, whole)) : 0;
  const end = input.range ? Math.min(input.range.out, whole) : whole;
  const duration = end - start;
  if (duration < 0.02) throw new Error("VIDEO_EDITOR_EXPORT_EMPTY");
  const mime = exportMime(browser, input.format);
  const Recorder = browser.MediaRecorder;
  const outputWidth = input.width ?? input.document.width;
  const outputHeight = input.height ?? input.document.height;
  if (input.fast !== false) {
    const plan = await planFastExport(
      browser,
      {
        width: outputWidth,
        height: outputHeight,
        fps: input.fps,
        videoBitrate: input.videoBitrate ?? DEFAULT_VIDEO_BITRATE,
      },
      input.format,
    );
    if (plan) {
      try {
        const fast = await exportFast({
          browser,
          plan,
          document: input.document,
          resolveUrl: input.resolveUrl,
          fps: input.fps,
          width: outputWidth,
          height: outputHeight,
          ...(input.videoBitrate !== undefined ? { videoBitrate: input.videoBitrate } : {}),
          ...(input.audioBitrate !== undefined ? { audioBitrate: input.audioBitrate } : {}),
          ...(input.range ? { range: input.range } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
          ...(input.onProgress ? { onProgress: input.onProgress } : {}),
          ...(input.onWarning ? { onWarning: input.onWarning } : {}),
        });
        input.onEngine?.("fast");
        return fast;
      } catch (error) {
        if (error instanceof Error && error.message === "VIDEO_EDITOR_EXPORT_CANCELLED")
          throw error;
        input.onWarning?.(
          "The fast encoder failed, so this export used real-time capture instead.",
        );
      }
    }
  }
  input.onEngine?.("realtime");
  if (!mime || !Recorder) throw new Error("VIDEO_EDITOR_EXPORT_FORMAT");
  const canvas = browser.document.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const layout = frameLayout(
    input.document.width,
    input.document.height,
    canvas.width,
    canvas.height,
  );
  const context = canvas.getContext("2d");
  if (!context) throw new Error("VIDEO_EDITOR_EXPORT_CONTEXT");
  const engine = new CompositionEngine({
    document: input.document,
    resolveUrl: input.resolveUrl,
    browser,
  });
  // Stream D: the audio mix (client/audio/export-audio.ts).
  let exportAudio: ExportAudio | null = null;
  // Held in an object because the recorder is created inside a closure, which would
  // otherwise make TypeScript narrow a plain `let` to `null` in the finally block.
  const recorderRef: { current: DomMediaRecorder | null } = { current: null };
  let stream: DomMediaStream | null = null;
  try {
    await engine.prepare();
    if (input.signal?.aborted) throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");
    const drawFrame = async (time: number, playing: boolean) => {
      // The project frame sits inside the output canvas, letterboxed when the shapes differ.
      if (layout.width === canvas.width && layout.height === canvas.height) {
        await engine.render(context, time, canvas.width, canvas.height, playing);
        return;
      }
      context.fillStyle = input.document.background;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.save();
      context.beginPath();
      context.rect(layout.x, layout.y, layout.width, layout.height);
      context.clip();
      context.translate(layout.x, layout.y);
      await engine.render(context, time, layout.width, layout.height, playing);
      context.restore();
    };
    await drawFrame(start, false);
    stream = canvas.captureStream(input.fps);
    // --- Stream D: audio. Offline mix of the whole timeline, real-time capture as fallback. ---
    exportAudio = await prepareExportAudio({
      browser,
      engine,
      document: input.document,
      resolveUrl: input.resolveUrl,
      stream,
      ...(input.range ? { range: input.range } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onWarning ? { onWarning: input.onWarning } : {}),
    });
    // --- end Stream D ---
    const chunks: DomBlob[] = [];
    const stopped = new Promise<DomBlob>((resolve, reject) => {
      const next = new Recorder(stream!, {
        mimeType: mime,
        videoBitsPerSecond: input.videoBitrate ?? DEFAULT_VIDEO_BITRATE,
        audioBitsPerSecond: input.audioBitrate ?? DEFAULT_AUDIO_BITRATE,
      });
      next.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      });
      next.addEventListener("error", () => reject(new Error("VIDEO_EDITOR_EXPORT_RECORDER")));
      next.addEventListener("stop", () => resolve(new browser.Blob(chunks, { type: mime })));
      next.start(500);
      recorderRef.current = next;
    });
    await engine.syncPlayback(start, true);
    exportAudio.start(); // Stream D: begin the mixed audio together with the picture loop.
    const started = browser.performance.now();
    while (!input.signal?.aborted) {
      const elapsed = (browser.performance.now() - started) / 1000;
      const time = Math.min(duration, elapsed);
      await engine.syncPlayback(start + time, true);
      await drawFrame(start + time, true);
      input.onProgress?.(Math.min(1, time / duration));
      if (time >= duration) break;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.max(8, 1000 / input.fps)));
    }
    if (input.signal?.aborted) throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");
    recorderRef.current?.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("VIDEO_EDITOR_EXPORT_TIMEOUT")),
        Math.max(30_000, (duration + 60) * 1000),
      );
    });
    try {
      const blob = await Promise.race([stopped, guard]);
      return { blob, mime, duration, warnings: exportAudio.warnings };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } finally {
    engine.pause();
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    await exportAudio?.close();
    engine.dispose();
    canvas.remove();
  }
}
