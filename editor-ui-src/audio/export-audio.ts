// The editor's audio-only export. Upstream writes WAV data for AAC, FLAC and OGG and has no MP3
// encoder; changes.mjs sends every format but WAV and Dolby here.
import type { AudioExportSettings } from "@openreel/core/export/types";

type Library = typeof import("mediabunny");
/** The editor's codec probe, which registers its software AAC encoder where the system has none. */
type AacProbe = (
  library: Library,
  settings: { format: "mp4"; audioSettings: AudioExportSettings },
  codecs: "aac"[],
) => Promise<{ codec: string; bitrate: number } | null>;

// MP3 is LAME (LGPL) and FLAC is libFLAC. Each is loaded on first use from a file of its own.
let mp3: Promise<void> | undefined;
let flac: Promise<void> | undefined;
const loadMp3 = () =>
  (mp3 ??= import("@mediabunny/mp3-encoder")
    .then(({ registerMp3Encoder }) => registerMp3Encoder())
    .catch((error: unknown) => {
      mp3 = undefined;
      throw error;
    }));
const loadFlac = () =>
  (flac ??= import("@mediabunny/flac-encoder")
    .then(({ registerFlacEncoder }) => registerFlacEncoder())
    .catch((error: unknown) => {
      flac = undefined;
      throw error;
    }));

/** The mix in at most two channels, at a sample rate the format can carry. */
async function prepare(source: AudioBuffer, channels: number, rate: number) {
  const available = Math.min(2, source.numberOfChannels);
  const count = Math.max(1, Math.min(available, channels));
  if (rate === source.sampleRate && count === available) {
    return Array.from({ length: count }, (_, channel) => source.getChannelData(channel));
  }
  const context = new OfflineAudioContext(
    count,
    Math.max(1, Math.round((source.length * rate) / source.sampleRate)),
    rate,
  );
  const node = context.createBufferSource();
  node.buffer = source;
  node.connect(context.destination);
  node.start();
  const rendered = await context.startRendering();
  return Array.from({ length: count }, (_, channel) => rendered.getChannelData(channel));
}

async function write(
  library: Library,
  format: InstanceType<Library["OutputFormat"]>,
  codec: "mp3" | "flac" | "aac" | "opus",
  planes: Float32Array[],
  sampleRate: number,
  bitrate: number,
  sixteenBit = false,
): Promise<ArrayBuffer> {
  const target = new library.BufferTarget();
  const output = new library.Output({ format, target });
  const source = new library.AudioSampleSource({ codec, bitrate });
  output.addAudioTrack(source);
  await output.start();
  const length = planes[0]!.length;
  for (let at = 0; at < length; at += sampleRate) {
    const count = Math.min(sampleRate, length - at);
    // The FLAC encoder takes its bit depth from the samples: 16 from s16, 24 from f32.
    const data = sixteenBit
      ? new Int16Array(count * planes.length)
      : new Float32Array(count * planes.length);
    planes.forEach((plane, channel) => {
      for (let i = 0; i < count; i++) {
        const value = Math.max(-1, Math.min(1, plane[at + i]!));
        data[channel * count + i] = sixteenBit ? Math.round(value * 32767) : value;
      }
    });
    const sample = new library.AudioSample({
      data,
      format: sixteenBit ? "s16-planar" : "f32-planar",
      numberOfChannels: planes.length,
      sampleRate,
      timestamp: at / sampleRate,
    });
    try {
      await source.add(sample);
    } finally {
      sample.close();
    }
  }
  source.close();
  await output.finalize();
  if (!target.buffer) throw new Error("Audio encoding failed");
  return target.buffer;
}

export async function encodeAudioFile(
  library: Library,
  probeAac: AacProbe,
  buffer: AudioBuffer,
  settings: AudioExportSettings,
): Promise<Blob> {
  const at = (rate: number) => prepare(buffer, settings.channels, rate);
  // The editor's presets give kilobits a second; its agent exports give bits a second.
  const asked = settings.bitrate || 192;
  const kbps = asked >= 1000 ? Math.round(asked / 1000) : asked;
  const usual = buffer.sampleRate === 44100 ? 44100 : 48000;
  const blob = (file: ArrayBuffer, type: string) => new Blob([file], { type });
  switch (settings.format) {
    case "mp3": {
      await loadMp3();
      const format = new library.Mp3OutputFormat();
      const planes = await at(usual);
      return blob(await write(library, format, "mp3", planes, usual, kbps * 1000), "audio/mpeg");
    }
    case "flac": {
      await loadFlac();
      const format = new library.FlacOutputFormat();
      const rate = [44100, 48000, 96000].includes(buffer.sampleRate) ? buffer.sampleRate : 48000;
      const file = await write(
        library,
        format,
        "flac",
        await at(rate),
        rate,
        // FLAC is lossless and ignores this; mediabunny 1.25.3 refuses a compressed codec without it.
        rate * 16,
        settings.bitDepth === 16,
      );
      return blob(file, "audio/flac");
    }
    case "aac": {
      const planes = await at(usual);
      const found = await probeAac(
        library,
        {
          format: "mp4",
          audioSettings: {
            ...settings,
            bitrate: kbps,
            channels: planes.length as 1 | 2,
            sampleRate: usual,
          },
        },
        ["aac"],
      );
      if (!found) throw new Error("This computer has no AAC encoder");
      const format = new library.AdtsOutputFormat();
      return blob(await write(library, format, "aac", planes, usual, found.bitrate), "audio/aac");
    }
    case "ogg": {
      // Opus runs at 48 kHz.
      const format = new library.OggOutputFormat();
      const planes = await at(48000);
      return blob(await write(library, format, "opus", planes, 48000, kbps * 1000), "audio/ogg");
    }
    default:
      throw new Error(`Audio export to ${settings.format} is not available`);
  }
}
