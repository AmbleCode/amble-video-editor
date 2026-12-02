// Export audio. Owner: stream D. Used by client/export/render-export.ts.
//
// Preferred path: mix the whole timeline offline (offline.ts) and play the finished buffer
// into the recorder's audio track in step with the real-time picture loop, with the media
// elements muted. Fallback: the old real-time capture of the media elements through
// connectAudio, with a visible warning, because that path cannot do fades, ducking or gain
// above 1 and only applies the first clip's static effects per asset.

import type { EditorDocument, VideoAsset } from "../../shared/editor";
import type { BrowserWindow, DomAudioContext, DomAudioNode, DomMediaStream } from "../dom";
import { hasMasterProcessing } from "../../shared/features/master-audio";
import { errorCode, friendlyError } from "../format";
import { renderOfflineMix, type MixRange } from "./offline";
import type { PreviewAudioMode } from "./preview";

/** The part of CompositionEngine the export audio needs. */
export interface ExportAudioEngine {
  setAudioMode(mode: PreviewAudioMode): void;
  connectAudio(context: DomAudioContext, destination: DomAudioNode): void;
}

export interface ExportAudio {
  mode: "offline" | "capture" | "none";
  /** Messages the user should see (the fallback reason). */
  warnings: string[];
  /** Begin playing the mixed audio. Call right when the picture loop starts. */
  start(): void;
  close(): Promise<void>;
}

export async function prepareExportAudio(input: {
  browser: BrowserWindow;
  engine: ExportAudioEngine;
  document: EditorDocument;
  resolveUrl: (asset: VideoAsset) => Promise<string>;
  stream: DomMediaStream;
  range?: MixRange;
  signal?: AbortSignal;
  onWarning?: (message: string) => void;
}): Promise<ExportAudio> {
  const { browser, engine, stream } = input;
  const warnings: string[] = [];
  const warn = (message: string) => {
    warnings.push(message);
    input.onWarning?.(message);
  };
  let context: DomAudioContext | null = null;
  const close = async () => {
    const closing = context;
    context = null;
    await closing?.close().catch(() => undefined);
  };
  if (!browser.AudioContext) {
    engine.setAudioMode("silent");
    warn("This browser has no Web Audio, so the export has no audio track.");
    return { mode: "none", warnings, start() {}, close };
  }

  let failure: string | null = null;
  try {
    const mix = await renderOfflineMix({
      document: input.document,
      resolveUrl: input.resolveUrl,
      browser,
      ...(input.range ? { range: input.range } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!mix) {
      // Nothing audible (only images, titles or muted tracks): no audio track needed.
      engine.setAudioMode("silent");
      return { mode: "none", warnings, start() {}, close };
    }
    if (mix.master) warn(mix.master.note);
    context = new browser.AudioContext();
    const destination = context.createMediaStreamDestination();
    for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    const buffer = mix.buffer;
    const playbackContext = context;
    engine.setAudioMode("silent");
    return {
      mode: "offline",
      warnings,
      start() {
        void playbackContext.resume().catch(() => undefined);
        const source = playbackContext.createBufferSource();
        source.buffer = buffer;
        source.connect(destination);
        source.start();
      },
      close,
    };
  } catch (error) {
    const code = errorCode(error);
    if (code === "VIDEO_EDITOR_EXPORT_CANCELLED") throw error;
    failure = friendlyError(code);
    await close();
  }

  // Fallback: capture the media elements in real time.
  warn(
    `Audio fell back to real-time capture (${failure}). Fades, ducking and volume above 100% are not applied in this export${
      hasMasterProcessing(input.document) ? ", and neither are the master loudness and limiter" : ""
    }.`,
  );
  try {
    engine.setAudioMode("captured");
    context = new browser.AudioContext();
    const destination = context.createMediaStreamDestination();
    engine.connectAudio(context, destination);
    await context.resume();
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    return { mode: "capture", warnings, start() {}, close };
  } catch {
    await close();
    engine.setAudioMode("silent");
    warn("Audio capture failed too, so the export has no audio track.");
    return { mode: "none", warnings, start() {}, close };
  }
}
