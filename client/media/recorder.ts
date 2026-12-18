import type {
  BrowserWindow,
  DomAnalyserNode,
  DomAudioContext,
  DomBlob,
  DomMediaRecorder,
  DomMediaStream,
} from "../dom";
import type { RecordedClip } from "./types";
import { fixWebmDuration } from "./webm-duration";

// In-browser capture: screen (getDisplayMedia), webcam and voice-over (getUserMedia),
// each recorded with MediaRecorder. Nothing here pretends: `probeRecording` reports only
// what the browser has, and every failure maps to a VIDEO_EDITOR_RECORD_* code.

export type RecordSource = "screen" | "camera" | "voice";

export const RECORD_LABEL: Record<RecordSource, string> = {
  screen: "Screen recording",
  camera: "Webcam recording",
  voice: "Voice-over",
};

export interface RecordingSupport {
  screen: boolean;
  camera: boolean;
  voice: boolean;
}

/** Which sources this browser can record. All false when MediaRecorder is missing. */
export function probeRecording(browser: BrowserWindow | null): RecordingSupport {
  const none = { screen: false, camera: false, voice: false };
  if (!browser?.MediaRecorder) return none;
  const devices = browser.navigator?.mediaDevices;
  if (!devices) return none;
  const capture = typeof devices.getUserMedia === "function";
  return {
    screen: typeof devices.getDisplayMedia === "function",
    camera: capture,
    voice: capture,
  };
}

const VIDEO_TYPES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4",
];
const AUDIO_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

/** The first container/codec MediaRecorder reports it can write for this source. */
export function recorderMime(browser: BrowserWindow, source: RecordSource): string | null {
  const recorder = browser.MediaRecorder;
  if (!recorder) return null;
  const candidates = source === "voice" ? AUDIO_TYPES : VIDEO_TYPES;
  return candidates.find((candidate) => recorder.isTypeSupported(candidate)) ?? null;
}

/** Maps a getUserMedia/getDisplayMedia/MediaRecorder failure to a diagnostic code. */
export function recordErrorCode(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  const message = error instanceof Error ? error.message : "";
  const known = /VIDEO_EDITOR_RECORD_[A-Z]+/.exec(message)?.[0];
  if (known) return known;
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError")
    return "VIDEO_EDITOR_RECORD_DENIED";
  if (
    name === "NotFoundError" ||
    name === "OverconstrainedError" ||
    name === "NotReadableError" ||
    name === "TypeError" ||
    name === "NotSupportedError"
  )
    return "VIDEO_EDITOR_RECORD_UNAVAILABLE";
  return "VIDEO_EDITOR_RECORD_FAILED";
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** "Screen recording 2026-11-02 12-30-05.webm": portable and sortable. */
export function recordingName(source: RecordSource, mime: string, at: Date): string {
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`;
  const base = mime.split(";")[0] ?? "";
  const extension = base.includes("mp4")
    ? source === "voice"
      ? "m4a"
      : "mp4"
    : base.includes("ogg")
      ? "ogg"
      : "webm";
  return `${RECORD_LABEL[source]} ${stamp}.${extension}`;
}

export interface ActiveRecording {
  source: RecordSource;
  /** Peak input level 0..1 (0 when the source has no audio or no meter is available). */
  level(): number;
  /** Seconds since recording began. */
  elapsed(): number;
  /** Stops and returns the clip. Rejects with VIDEO_EDITOR_RECORD_EMPTY if too short. */
  stop(): Promise<RecordedClip>;
  /** Stops and throws everything away. */
  discard(): void;
  /** Called once if the browser ends the capture on its own (for example "Stop sharing"). */
  onEnded(listener: () => void): void;
}

export async function startRecording(
  browser: BrowserWindow,
  source: RecordSource,
): Promise<ActiveRecording> {
  const devices = browser.navigator?.mediaDevices;
  const Recorder = browser.MediaRecorder;
  const mime = recorderMime(browser, source);
  if (!devices || !Recorder || !mime) throw new Error("VIDEO_EDITOR_RECORD_UNAVAILABLE");
  let stream: DomMediaStream;
  try {
    if (source === "screen") {
      if (!devices.getDisplayMedia) throw new Error("VIDEO_EDITOR_RECORD_UNAVAILABLE");
      stream = await devices.getDisplayMedia({ video: true, audio: true });
    } else {
      if (!devices.getUserMedia) throw new Error("VIDEO_EDITOR_RECORD_UNAVAILABLE");
      stream = await devices.getUserMedia(
        source === "camera"
          ? { video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true }
          : { audio: true },
      );
    }
  } catch (error) {
    throw new Error(recordErrorCode(error), { cause: error });
  }
  const stopTracks = () => stream.getTracks().forEach((track) => track.stop());
  const chunks: DomBlob[] = [];
  let recorder: DomMediaRecorder;
  try {
    recorder = new Recorder(stream, {
      mimeType: mime,
      ...(source !== "voice" ? { videoBitsPerSecond: 6_000_000 } : {}),
    });
  } catch (error) {
    stopTracks();
    throw new Error(recordErrorCode(error), { cause: error });
  }
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  let failed = false;
  recorder.addEventListener("error", () => {
    failed = true;
  });

  // Level meter. Optional: a missing AudioContext only means no meter.
  let audio: DomAudioContext | null = null;
  let analyser: DomAnalyserNode | null = null;
  const samples = new Uint8Array(256);
  if (browser.AudioContext && stream.getAudioTracks().length > 0) {
    try {
      audio = new browser.AudioContext();
      const node = audio.createMediaStreamSource?.(stream);
      if (node) {
        analyser = audio.createAnalyser();
        analyser.fftSize = 256;
        node.connect(analyser);
      }
    } catch {
      analyser = null;
    }
  }
  const closeAudio = () => {
    void audio?.close().catch(() => undefined);
    audio = null;
    analyser = null;
  };

  const settings = stream.getVideoTracks()[0]?.getSettings?.() ?? {};
  const begin = browser.performance.now();
  let finished = false;
  const endedListeners: Array<() => void> = [];
  const video = stream.getVideoTracks()[0];
  video?.addEventListener?.("ended", () => {
    if (!finished) for (const listener of endedListeners) listener();
  });
  try {
    recorder.start(1000);
  } catch (error) {
    stopTracks();
    closeAudio();
    throw new Error(recordErrorCode(error), { cause: error });
  }
  const elapsed = () => (browser.performance.now() - begin) / 1000;

  return {
    source,
    level() {
      if (!analyser) return 0;
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const value of samples) peak = Math.max(peak, Math.abs(value - 128) / 128);
      return Math.min(1, peak);
    },
    elapsed,
    onEnded(listener) {
      endedListeners.push(listener);
    },
    async stop() {
      if (finished) throw new Error("VIDEO_EDITOR_RECORD_FAILED");
      finished = true;
      const duration = elapsed();
      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      try {
        if (recorder.state !== "inactive") recorder.stop();
        await Promise.race([
          stopped,
          new Promise<void>((_resolve, reject) =>
            browser.setTimeout(() => reject(new Error("VIDEO_EDITOR_RECORD_FAILED")), 10_000),
          ),
        ]);
      } finally {
        stopTracks();
        closeAudio();
      }
      if (failed) throw new Error("VIDEO_EDITOR_RECORD_FAILED");
      const container = mime.split(";")[0] ?? mime;
      let blob: DomBlob = new browser.Blob(chunks, { type: container });
      if (blob.size < 1 || duration < 0.5) throw new Error("VIDEO_EDITOR_RECORD_EMPTY");
      if (container.includes("webm")) blob = await fixWebmDuration(browser, blob, duration);
      return {
        blob,
        name: recordingName(source, mime, new Date()),
        mime: container,
        duration: Math.min(3_600, Math.round(duration * 1000) / 1000),
        width: settings.width && settings.width > 0 ? Math.round(settings.width) : null,
        height: settings.height && settings.height > 0 ? Math.round(settings.height) : null,
      };
    },
    discard() {
      finished = true;
      recorder.ondataavailable = null;
      recorder.onstop = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        // already stopped
      }
      stopTracks();
      closeAudio();
    },
  };
}
