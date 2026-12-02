// A small MP4 (ISO base media file) muxer, written for this editor from ISO/IEC 14496-12
// and 14496-14. It takes H.264 video and AAC (or Opus) audio from WebCodecs encoders and
// writes a complete, seekable, "fast start" file: ftyp, moov (sample tables), then mdat
// with the two tracks interleaved in about one-second chunks. Everything is held in memory,
// so every size and offset is known and no fragmenting is needed.
//
// Limits: video must come out of the encoder in presentation order (no B-frame reordering),
// which is what browser encoders produce today; if the timestamps ever go backwards the
// muxer refuses (`VIDEO_EDITOR_EXPORT_RECORDER`) and the export falls back to the recorder.
// No edit list is written, so AAC's encoder delay (about 21 ms) is not hidden.

export interface Mp4VideoTrack {
  width: number;
  height: number;
  /** The AVCDecoderConfigurationRecord (`description` of the encoder's decoderConfig). */
  avcC: Uint8Array;
}

export interface Mp4AudioTrack {
  codec: "aac" | "opus";
  sampleRate: number;
  channels: number;
  /** AAC: the AudioSpecificConfig. Opus: the OpusHead identification header. */
  config: Uint8Array;
}

interface Sample {
  data: Uint8Array;
  /** Decode time in the track's timescale. */
  time: number;
  key: boolean;
  /** Duration the encoder reported, in microseconds, when it did. */
  micros?: number;
}

const VIDEO_TIMESCALE = 90_000;
const MOVIE_TIMESCALE = 1000;
const CHUNK_SECONDS = 1;
const TEXT = new TextEncoder();

function u8(value: number): number[] {
  return [value & 0xff];
}
function u16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}
function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}
function fourcc(text: string): number[] {
  return Array.from(TEXT.encode(text));
}
function zeros(count: number): number[] {
  return Array.from({ length: count }, () => 0);
}

type Part = number[] | Uint8Array;

function concat(parts: readonly Part[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function box(type: string, ...payload: Part[]): Uint8Array {
  const body = concat(payload);
  return concat([u32(8 + body.length), fourcc(type), body]);
}

function fullBox(type: string, version: number, flags: number, ...payload: Part[]): Uint8Array {
  return box(
    type,
    u8(version),
    [(flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff],
    ...payload,
  );
}

const MATRIX = [
  ...u32(0x00010000),
  ...zeros(12),
  ...u32(0x00010000),
  ...zeros(12),
  ...u32(0x40000000),
];

/** MPEG-4 descriptor with a four-byte length, which every parser accepts. */
function descriptor(tag: number, ...payload: Part[]): Uint8Array {
  const body = concat(payload);
  return concat([
    u8(tag),
    [
      0x80 | ((body.length >>> 21) & 0x7f),
      0x80 | ((body.length >>> 14) & 0x7f),
      0x80 | ((body.length >>> 7) & 0x7f),
      body.length & 0x7f,
    ],
    body,
  ]);
}

function esds(config: Uint8Array): Uint8Array {
  const decoderSpecific = descriptor(0x05, config);
  const decoderConfig = descriptor(
    0x04,
    u8(0x40), // MPEG-4 audio
    u8(0x15), // audio stream, upstream flag unset, reserved bit set
    [0, 0, 0],
    u32(0),
    u32(0),
    decoderSpecific,
  );
  const slConfig = descriptor(0x06, u8(0x02));
  return fullBox("esds", 0, 0, descriptor(0x03, u16(1), u8(0), decoderConfig, slConfig));
}

/** `dOps` from the OpusHead the encoder returns (which is little-endian). */
function dops(head: Uint8Array): Uint8Array {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const channels = head.length > 9 ? head[9]! : 2;
  const preSkip = head.length > 11 ? view.getUint16(10, true) : 312;
  const rate = head.length > 15 ? view.getUint32(12, true) : 48_000;
  const gain = head.length > 17 ? view.getInt16(16, true) : 0;
  const family = head.length > 18 ? head[18]! : 0;
  return box("dOps", u8(0), u8(channels), u16(preSkip), u32(rate), u16(gain & 0xffff), u8(family));
}

function videoEntry(track: Mp4VideoTrack): Uint8Array {
  return box(
    "avc1",
    zeros(6),
    u16(1),
    zeros(16),
    u16(track.width),
    u16(track.height),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1),
    zeros(32),
    u16(0x0018),
    u16(0xffff),
    box("avcC", track.avcC),
  );
}

function audioEntry(track: Mp4AudioTrack): Uint8Array {
  return box(
    track.codec === "aac" ? "mp4a" : "Opus",
    zeros(6),
    u16(1),
    zeros(8),
    u16(track.channels),
    u16(16),
    u16(0),
    u16(0),
    // 16.16 fixed point; rates above 65535 Hz are carried by the media header alone.
    u32(track.sampleRate <= 0xffff ? track.sampleRate * 65536 : 0),
    track.codec === "aac" ? esds(track.config) : dops(track.config),
  );
}

interface Chunk {
  track: 0 | 1;
  /** Index of the first sample in the track and how many the chunk holds. */
  first: number;
  count: number;
  /** Start time in seconds, for interleaving. */
  at: number;
  bytes: number;
}

function runLengths(values: readonly number[]): Array<[count: number, value: number]> {
  const runs: Array<[number, number]> = [];
  for (const value of values) {
    const last = runs[runs.length - 1];
    if (last && last[1] === value) last[0] += 1;
    else runs.push([1, value]);
  }
  return runs;
}

export class Mp4Muxer {
  private readonly video: Sample[] = [];
  private readonly audio: Sample[] = [];

  constructor(
    private readonly videoTrack: Mp4VideoTrack,
    private readonly audioTrack: Mp4AudioTrack | null = null,
  ) {}

  addVideo(data: Uint8Array, timestampMicros: number, key: boolean): void {
    this.video.push({
      data,
      time: Math.max(0, Math.round((timestampMicros * VIDEO_TIMESCALE) / 1_000_000)),
      key,
    });
  }

  addAudio(data: Uint8Array, timestampMicros: number, durationMicros?: number): void {
    if (!this.audioTrack) throw new Error("VIDEO_EDITOR_EXPORT_RECORDER");
    this.audio.push({
      data,
      time: Math.max(0, Math.round((timestampMicros * this.audioTrack.sampleRate) / 1_000_000)),
      key: true,
      ...(durationMicros ? { micros: durationMicros } : {}),
    });
  }

  /**
   * Per-sample durations in the track's timescale. Samples that carry a reported duration
   * (audio frames) use it, which avoids rounding jitter from microsecond timestamps; the
   * rest use the gap to the next sample, and the last one repeats the one before.
   */
  private durations(samples: Sample[], timescale: number, fallback: number): number[] {
    const out: number[] = [];
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index]!;
      const next = samples[index + 1];
      if (next && next.time <= sample.time) throw new Error("VIDEO_EDITOR_EXPORT_RECORDER");
      if (sample.micros) out.push(Math.max(1, Math.round((sample.micros * timescale) / 1_000_000)));
      else if (next) out.push(next.time - sample.time);
      else out.push(out[out.length - 1] ?? fallback);
    }
    return out;
  }

  /** Writes the file as parts to hand to a Blob. */
  finish(durationSeconds: number): Uint8Array[] {
    if (this.video.length === 0) throw new Error("VIDEO_EDITOR_EXPORT_RECORDER");
    const videoDurations = this.durations(
      this.video,
      VIDEO_TIMESCALE,
      Math.round(VIDEO_TIMESCALE / 30),
    );
    const audioRate = this.audioTrack?.sampleRate ?? 48_000;
    const audioDurations = this.audioTrack ? this.durations(this.audio, audioRate, 1024) : [];
    const tracks = [
      { samples: this.video, durations: videoDurations, timescale: VIDEO_TIMESCALE },
      ...(this.audioTrack
        ? [{ samples: this.audio, durations: audioDurations, timescale: audioRate }]
        : []),
    ];

    // Chunks of about a second per track, then ordered by time so the file interleaves.
    const chunks: Chunk[] = [];
    tracks.forEach((track, trackIndex) => {
      let first = 0;
      let bytes = 0;
      for (let index = 0; index < track.samples.length; index += 1) {
        const start = track.samples[first]!.time / track.timescale;
        bytes += track.samples[index]!.data.length;
        const next = track.samples[index + 1];
        if (!next || next.time / track.timescale - start >= CHUNK_SECONDS) {
          chunks.push({
            track: trackIndex as 0 | 1,
            first,
            count: index - first + 1,
            at: start,
            bytes,
          });
          first = index + 1;
          bytes = 0;
        }
      }
    });
    chunks.sort((a, b) => a.at - b.at || a.track - b.track);

    const build = (mdatStart: number): { moov: Uint8Array; offsets: number[][] } => {
      const offsets: number[][] = tracks.map(() => []);
      let position = mdatStart;
      for (const chunk of chunks) {
        offsets[chunk.track]!.push(position);
        position += chunk.bytes;
      }
      const movieSeconds = Math.max(
        durationSeconds,
        ...tracks.map(
          (track) => track.durations.reduce((sum, value) => sum + value, 0) / track.timescale,
        ),
      );
      const movieDuration = Math.round(movieSeconds * MOVIE_TIMESCALE);
      const traks = tracks.map((track, trackIndex) => {
        const isVideo = trackIndex === 0;
        const mediaDuration = track.durations.reduce((sum, value) => sum + value, 0);
        const trackChunks = chunks.filter((chunk) => chunk.track === trackIndex);
        const stsc: number[] = [];
        let entries = 0;
        let previousCount = -1;
        trackChunks.forEach((chunk, index) => {
          if (chunk.count !== previousCount) {
            stsc.push(...u32(index + 1), ...u32(chunk.count), ...u32(1));
            entries += 1;
            previousCount = chunk.count;
          }
        });
        const keyNumbers = track.samples.flatMap((sample, index) =>
          sample.key ? [index + 1] : [],
        );
        const allKey = keyNumbers.length === track.samples.length;
        const stts = runLengths(track.durations).flatMap(([count, delta]) => [
          ...u32(count),
          ...u32(delta),
        ]);
        const sizes = track.samples.flatMap((sample) => u32(sample.data.length));
        const stbl = box(
          "stbl",
          fullBox("stsd", 0, 0, u32(1), isVideoEntry(isVideo, this.videoTrack, this.audioTrack)),
          fullBox("stts", 0, 0, u32(runLengths(track.durations).length), stts),
          ...(isVideo && !allKey
            ? [
                fullBox(
                  "stss",
                  0,
                  0,
                  u32(keyNumbers.length),
                  keyNumbers.flatMap((value) => u32(value)),
                ),
              ]
            : []),
          fullBox("stsc", 0, 0, u32(entries), stsc),
          fullBox("stsz", 0, 0, u32(0), u32(track.samples.length), sizes),
          fullBox(
            "stco",
            0,
            0,
            u32(offsets[trackIndex]!.length),
            offsets[trackIndex]!.flatMap((value) => u32(value)),
          ),
        );
        const trackDurationMovie = Math.round((mediaDuration / track.timescale) * MOVIE_TIMESCALE);
        return box(
          "trak",
          fullBox(
            "tkhd",
            0,
            3,
            u32(0),
            u32(0),
            u32(trackIndex + 1),
            u32(0),
            u32(trackDurationMovie),
            zeros(8),
            u16(0),
            u16(0),
            u16(isVideo ? 0 : 0x0100),
            u16(0),
            MATRIX,
            u32(isVideo ? this.videoTrack.width * 65536 : 0),
            u32(isVideo ? this.videoTrack.height * 65536 : 0),
          ),
          box(
            "mdia",
            fullBox(
              "mdhd",
              0,
              0,
              u32(0),
              u32(0),
              u32(track.timescale),
              u32(mediaDuration),
              u16(0x55c4),
              u16(0),
            ),
            fullBox(
              "hdlr",
              0,
              0,
              u32(0),
              fourcc(isVideo ? "vide" : "soun"),
              zeros(12),
              fourcc(isVideo ? "VideoHandler" : "SoundHandler"),
              u8(0),
            ),
            box(
              "minf",
              isVideo
                ? fullBox("vmhd", 0, 1, u16(0), zeros(6))
                : fullBox("smhd", 0, 0, u16(0), u16(0)),
              box("dinf", fullBox("dref", 0, 0, u32(1), fullBox("url ", 0, 1))),
              stbl,
            ),
          ),
        );
      });
      const moov = box(
        "moov",
        fullBox(
          "mvhd",
          0,
          0,
          u32(0),
          u32(0),
          u32(MOVIE_TIMESCALE),
          u32(movieDuration),
          u32(0x00010000),
          u16(0x0100),
          zeros(10),
          MATRIX,
          zeros(24),
          u32(tracks.length + 1),
        ),
        ...traks,
      );
      return { moov, offsets };
    };

    const ftyp = box(
      "ftyp",
      fourcc("isom"),
      u32(512),
      fourcc("isom"),
      fourcc("iso2"),
      fourcc("avc1"),
      fourcc("mp41"),
    );
    // The chunk offsets live inside moov, whose size does not depend on their values.
    const size = build(0).moov.length;
    const mdatSize = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
    const mdatStart = ftyp.length + size + 8;
    if (mdatStart + mdatSize > 0xffff_ffff) throw new Error("VIDEO_EDITOR_EXPORT_RECORDER");
    const { moov } = build(mdatStart);
    const body: Uint8Array[] = [];
    for (const chunk of chunks) {
      const samples = tracks[chunk.track]!.samples;
      for (let index = 0; index < chunk.count; index += 1) {
        body.push(samples[chunk.first + index]!.data);
      }
    }
    return [ftyp, moov, concat([u32(8 + mdatSize), fourcc("mdat")]), ...body];
  }
}

function isVideoEntry(
  isVideo: boolean,
  video: Mp4VideoTrack,
  audio: Mp4AudioTrack | null,
): Uint8Array {
  return isVideo ? videoEntry(video) : audioEntry(audio!);
}
