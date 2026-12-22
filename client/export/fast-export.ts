import { projectDuration, type EditorDocument, type VideoAsset } from "../../shared/editor";
import { DEFAULT_AUDIO_BITRATE, DEFAULT_VIDEO_BITRATE } from "../../shared/export-options";
import { renderOfflineMix } from "../audio/offline";
import { CompositionEngine } from "../composition";
import type {
  BrowserWindow,
  DomAudioBuffer,
  DomAudioEncoder,
  DomAudioEncoderConfig,
  DomEncodedChunk,
  DomEncoderMetadata,
  DomVideoEncoder,
} from "../dom";
import { frameLayout, type ExportFormat } from "./formats";
import { Mp4Muxer } from "./mp4-muxer";
import { WebmMuxer } from "./webm-muxer";
import type { CompositionExport } from "./render-export";

// Faster-than-real-time export (optional), as WebM (VP9/VP8 + Opus) or MP4 (H.264 + AAC,
// or Opus when the browser has no AAC encoder). Frames are drawn one by one, handed to a
// WebCodecs VideoEncoder, the offline audio mix goes through an AudioEncoder, and the
// encoded chunks are written by our own muxers (webm-muxer.ts, mp4-muxer.ts). Only the
// browser's own codecs are used; nothing is bundled. Chosen only when the capability probe
// passes; any failure before the file is complete falls back to the MediaRecorder path in
// render-export.ts.

export interface FastPlan {
  container: ExportFormat;
  videoCodec: string;
  /** WebM track codec (WebM plans only). */
  mux: "V_VP8" | "V_VP9";
}

export interface FastOptions {
  width: number;
  height: number;
  fps: number;
  videoBitrate: number;
}

function vp9Codec(width: number, height: number): string {
  // Level 4.0 covers up to about 1080p, 5.0 covers 4K.
  return width * height <= 2_088_960 ? "vp09.00.40.08" : "vp09.00.50.08";
}

/** H.264 profile/level strings, best first. Level 4.0 covers about 1080p, 5.1 covers 4K. */
function avcCodecs(width: number, height: number): string[] {
  const big = width * height > 2_088_960;
  return big ? ["avc1.640033", "avc1.4d0033"] : ["avc1.640028", "avc1.4d0028", "avc1.42001f"];
}

/** The codec to use for `format`, or null when this browser cannot do the fast path. */
export async function planFastExport(
  browser: BrowserWindow | null,
  options: FastOptions,
  format: ExportFormat = "webm",
): Promise<FastPlan | null> {
  const Encoder = browser?.VideoEncoder;
  if (!browser || !Encoder || !browser.VideoFrame) return null;
  const candidates: FastPlan[] =
    format === "mp4"
      ? avcCodecs(options.width, options.height).map((videoCodec) => ({
          container: "mp4" as const,
          videoCodec,
          mux: "V_VP9" as const,
        }))
      : [
          { container: "webm", videoCodec: vp9Codec(options.width, options.height), mux: "V_VP9" },
          { container: "webm", videoCodec: "vp8", mux: "V_VP8" },
        ];
  for (const candidate of candidates) {
    try {
      const result = await Encoder.isConfigSupported({
        codec: candidate.videoCodec,
        width: options.width,
        height: options.height,
        bitrate: options.videoBitrate,
        framerate: options.fps,
        ...(format === "mp4" ? { avc: { format: "avc" as const } } : {}),
      });
      if (result.supported) return candidate;
    } catch {
      // try the next codec
    }
  }
  return null;
}

function toBytes(description: ArrayBuffer | ArrayBufferView | undefined): Uint8Array | null {
  if (!description) return null;
  return ArrayBuffer.isView(description)
    ? new Uint8Array(
        description.buffer.slice(
          description.byteOffset,
          description.byteOffset + description.byteLength,
        ),
      )
    : new Uint8Array(description.slice(0));
}

/** The Opus identification header, for encoders that do not hand one back. */
export function opusHead(channels: number, sampleRate: number): Uint8Array {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode("OpusHead"), 0);
  head[8] = 1;
  head[9] = channels;
  new DataView(head.buffer).setUint16(10, 312, true);
  new DataView(head.buffer).setUint32(12, sampleRate, true);
  return head;
}

const AAC_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

/**
 * AudioSpecificConfig for AAC-LC, for encoders that do not hand one back. A rate outside the
 * standard table uses the explicit-rate escape (index 15 followed by the rate in 24 bits)
 * instead of being mislabelled as another rate.
 */
export function aacConfig(sampleRate: number, channels: number): Uint8Array {
  const index = AAC_RATES.indexOf(sampleRate);
  if (index >= 0) {
    // 5 bits object type (2 = AAC-LC), 4 bits rate index, 4 bits channel configuration.
    const bits = (2 << 11) | (index << 7) | (channels << 3);
    return Uint8Array.from([(bits >> 8) & 0xff, bits & 0xff]);
  }
  const rate = Math.max(0, Math.min(0xffffff, Math.round(sampleRate)));
  // 5 + 4 + 24 + 4 = 37 bits, padded to 5 bytes.
  const bits = (2n << 35n) | (15n << 31n) | (BigInt(rate) << 7n) | (BigInt(channels & 0xf) << 3n);
  return Uint8Array.from({ length: 5 }, (_, byte) => Number((bits >> BigInt(32 - byte * 8)) & 0xffn));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function exportFast(input: {
  browser: BrowserWindow;
  plan: FastPlan;
  document: EditorDocument;
  resolveUrl: (asset: VideoAsset) => Promise<string>;
  fps: number;
  width: number;
  height: number;
  videoBitrate?: number;
  audioBitrate?: number;
  range?: { in: number; out: number };
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
  onWarning?: (message: string) => void;
}): Promise<CompositionExport> {
  const { browser } = input;
  const VideoEncoder = browser.VideoEncoder;
  const VideoFrame = browser.VideoFrame;
  if (!VideoEncoder || !VideoFrame) throw new Error("VIDEO_EDITOR_EXPORT_FORMAT");
  const whole = projectDuration(input.document);
  const start = input.range ? Math.max(0, Math.min(input.range.in, whole)) : 0;
  const end = input.range ? Math.min(input.range.out, whole) : whole;
  const duration = end - start;
  if (duration < 0.02) throw new Error("VIDEO_EDITOR_EXPORT_EMPTY");
  const cancelled = () => {
    if (input.signal?.aborted) throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");
  };
  cancelled();

  const canvas = browser.document.createElement("canvas");
  canvas.width = input.width;
  canvas.height = input.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("VIDEO_EDITOR_EXPORT_CONTEXT");
  const layout = frameLayout(
    input.document.width,
    input.document.height,
    canvas.width,
    canvas.height,
  );
  const engine = new CompositionEngine({
    document: input.document,
    resolveUrl: input.resolveUrl,
    browser,
  });
  engine.setAudioMode("silent");
  const muxChunks: Array<{ data: Uint8Array; time: number; key: boolean }> = [];
  const mp4 = input.plan.container === "mp4";
  let avcC: Uint8Array | null = null;
  const videoBitrate = input.videoBitrate ?? DEFAULT_VIDEO_BITRATE;
  const state: { failure: unknown } = { failure: null };
  let encoder: DomVideoEncoder | null = null;
  let audioEncoder: DomAudioEncoder | null = null;
  const warnings: string[] = [];
  try {
    await engine.prepare();
    cancelled();
    encoder = new VideoEncoder({
      output: (chunk: DomEncodedChunk, metadata?: DomEncoderMetadata) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        muxChunks.push({ data, time: chunk.timestamp, key: chunk.type === "key" });
        // H.264 hands back its avcC with the first keyframe; MP4 needs it in the header.
        if (!avcC) avcC = toBytes(metadata?.decoderConfig?.description);
      },
      error: (error) => {
        state.failure = error;
      },
    });
    encoder.configure({
      codec: input.plan.videoCodec,
      width: canvas.width,
      height: canvas.height,
      bitrate: videoBitrate,
      framerate: input.fps,
      ...(mp4 ? { avc: { format: "avc" as const } } : {}),
    });

    const frames = Math.max(1, Math.round(duration * input.fps));
    const keyEvery = Math.max(1, Math.round(input.fps * 2));
    for (let index = 0; index < frames; index += 1) {
      cancelled();
      if (state.failure) throw state.failure;
      const time = start + Math.min(duration, index / input.fps);
      await engine.syncPlayback(time, false);
      if (layout.width === canvas.width && layout.height === canvas.height) {
        await engine.render(context, time, canvas.width, canvas.height, false);
      } else {
        context.fillStyle = input.document.background;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.save();
        context.beginPath();
        context.rect(layout.x, layout.y, layout.width, layout.height);
        context.clip();
        context.translate(layout.x, layout.y);
        await engine.render(context, time, layout.width, layout.height, false);
        context.restore();
      }
      const frame = new VideoFrame(canvas, {
        timestamp: Math.round((index * 1_000_000) / input.fps),
        duration: Math.round(1_000_000 / input.fps),
      });
      try {
        encoder.encode(frame, { keyFrame: index % keyEvery === 0 });
      } finally {
        frame.close();
      }
      // Do not let raw frames pile up faster than the encoder takes them.
      while (encoder.encodeQueueSize > 6 && !state.failure) await sleep(2);
      input.onProgress?.(Math.min(0.9, (index / frames) * 0.9));
    }
    await encoder.flush();
    if (state.failure) throw state.failure;
    cancelled();

    // Audio: the same offline mix the real-time path plays, encoded as Opus (WebM) or as AAC
    // (MP4, or Opus again when the browser has no AAC encoder).
    const audioChunks: Array<{ data: Uint8Array; time: number; micros?: number }> = [];
    let audioTrack: {
      codec: "aac" | "opus";
      codecPrivate: Uint8Array;
      sampleRate: number;
      channels: number;
    } | null = null;
    try {
      const mix =
        browser.AudioEncoder && browser.AudioData
          ? await renderOfflineMix({
              document: input.document,
              resolveUrl: input.resolveUrl,
              browser,
              ...(input.range ? { range: input.range } : {}),
              ...(input.signal ? { signal: input.signal } : {}),
            })
          : null;
      if (mix?.master) {
        warnings.push(mix.master.note);
        input.onWarning?.(mix.master.note);
      }
      if (mix && browser.AudioEncoder && browser.AudioData) {
        const AudioEncoder = browser.AudioEncoder;
        const AudioData = browser.AudioData;
        const buffer: DomAudioBuffer = mix.buffer;
        const channels = Math.min(2, buffer.numberOfChannels);
        const base = {
          sampleRate: buffer.sampleRate,
          numberOfChannels: channels,
          bitrate: input.audioBitrate ?? DEFAULT_AUDIO_BITRATE,
        };
        let config: DomAudioEncoderConfig = { codec: "opus", ...base };
        let audioCodec: "aac" | "opus" = "opus";
        const chooseMp4Audio = async () => {
          const aac: DomAudioEncoderConfig = {
            codec: "mp4a.40.2",
            ...base,
            aac: { format: "aac" },
          };
          const aacOk = await AudioEncoder.isConfigSupported(aac).catch(() => ({
            supported: false,
          }));
          if (aacOk.supported) return { config: aac, codec: "aac" as const };
          const message =
            "This browser has no AAC encoder, so the MP4 carries Opus audio, which some older players cannot play.";
          warnings.push(message);
          input.onWarning?.(message);
          return { config, codec: "opus" as const };
        };
        if (mp4) {
          const picked = await chooseMp4Audio();
          config = picked.config;
          audioCodec = picked.codec;
        }
        const supported = await AudioEncoder.isConfigSupported(config).catch(() => ({
          supported: false,
        }));
        if (!supported.supported) throw new Error("VIDEO_EDITOR_EXPORT_FORMAT");
        let description: Uint8Array | null = null;
        audioEncoder = new AudioEncoder({
          output: (chunk: DomEncodedChunk, metadata?: DomEncoderMetadata) => {
            description = description ?? toBytes(metadata?.decoderConfig?.description);
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            audioChunks.push({
              data,
              time: chunk.timestamp,
              ...(chunk.duration ? { micros: chunk.duration } : {}),
            });
          },
          error: (error) => {
            state.failure = error;
          },
        });
        audioEncoder.configure(config);
        const total = Math.min(buffer.length, Math.ceil(duration * buffer.sampleRate));
        const block = Math.round(buffer.sampleRate / 10);
        const planes = Array.from({ length: channels }, (_, channel) =>
          buffer.getChannelData(channel),
        );
        const encodeAudioBlock = async (offset: number) => {
          const audioEncoderInstance = audioEncoder;
          if (!audioEncoderInstance) throw new Error("VIDEO_EDITOR_EXPORT_FORMAT");
          cancelled();
          if (state.failure) throw state.failure;
          const length = Math.min(block, total - offset);
          const data = new Float32Array(length * channels);
          planes.forEach((plane, channel) =>
            data.set(plane.subarray(offset, offset + length), channel * length),
          );
          const audio = new AudioData({
            format: "f32-planar",
            sampleRate: buffer.sampleRate,
            numberOfFrames: length,
            numberOfChannels: channels,
            timestamp: Math.round((offset * 1_000_000) / buffer.sampleRate),
            data,
          });
          try {
            audioEncoderInstance.encode(audio);
          } finally {
            audio.close();
          }
          while (audioEncoderInstance.encodeQueueSize > 12 && !state.failure) await sleep(2);
        };
        for (let offset = 0; offset < total; offset += block) await encodeAudioBlock(offset);
        await audioEncoder.flush();
        if (state.failure) throw state.failure;
        audioTrack = {
          codec: audioCodec,
          codecPrivate:
            description ??
            (audioCodec === "aac"
              ? aacConfig(buffer.sampleRate, channels)
              : opusHead(channels, buffer.sampleRate)),
          sampleRate: buffer.sampleRate,
          channels,
        };
      }
    } catch (error) {
      if (error instanceof Error && error.message === "VIDEO_EDITOR_EXPORT_CANCELLED") throw error;
      audioChunks.length = 0;
      audioTrack = null;
      state.failure = null;
      const message =
        "Audio could not be encoded on the fast path, so this export has no audio track.";
      warnings.push(message);
      input.onWarning?.(message);
    }

    const mime = mp4 ? "video/mp4" : "video/webm";
    let parts: Uint8Array[];
    if (mp4) {
      // No avcC means the encoder gave nothing a player could decode: use the recorder.
      if (!avcC) throw new Error("VIDEO_EDITOR_EXPORT_RECORDER");
      const muxer = new Mp4Muxer(
        { width: canvas.width, height: canvas.height, avcC },
        audioTrack
          ? {
              codec: audioTrack.codec,
              sampleRate: audioTrack.sampleRate,
              channels: audioTrack.channels,
              config: audioTrack.codecPrivate,
            }
          : null,
      );
      for (const chunk of muxChunks) muxer.addVideo(chunk.data, chunk.time, chunk.key);
      if (audioTrack)
        for (const chunk of audioChunks) muxer.addAudio(chunk.data, chunk.time, chunk.micros);
      parts = muxer.finish(duration);
    } else {
      const muxer = new WebmMuxer(
        { codec: input.plan.mux, width: canvas.width, height: canvas.height },
        audioTrack
          ? {
              codecPrivate: audioTrack.codecPrivate,
              sampleRate: audioTrack.sampleRate,
              channels: audioTrack.channels,
            }
          : null,
      );
      for (const chunk of muxChunks) muxer.addVideo(chunk.data, chunk.time, chunk.key);
      if (audioTrack) for (const chunk of audioChunks) muxer.addAudio(chunk.data, chunk.time);
      parts = muxer.finish(duration);
    }
    const blob = new browser.Blob(
      parts.map(
        (part) =>
          (part.byteOffset === 0 && part.byteLength === part.buffer.byteLength
            ? part.buffer
            : part.slice().buffer) as ArrayBuffer,
      ),
      { type: mime },
    );
    input.onProgress?.(1);
    return { blob, mime, duration, warnings };
  } finally {
    try {
      encoder?.close();
      audioEncoder?.close();
    } catch {
      // already closed
    }
    engine.pause();
    engine.dispose();
    canvas.remove();
  }
}
