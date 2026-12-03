// A small WebM (Matroska subset) muxer, written for this editor. It takes encoded VP8/VP9
// video and Opus audio (from WebCodecs encoders) and writes a complete, seekable file:
// EBML header, Info with Duration, Tracks, Clusters of SimpleBlocks, and Cues for the
// video keyframes. Everything is held in memory, so every size is known and no element
// needs the "unknown size" form that live MediaRecorder output uses.

export interface WebmVideoTrack {
  codec: "V_VP8" | "V_VP9";
  width: number;
  height: number;
}

export interface WebmAudioTrack {
  /** Opus identification header (`description` from the encoder's decoderConfig). */
  codecPrivate: Uint8Array;
  sampleRate: number;
  channels: number;
}

interface Block {
  track: number;
  /** Milliseconds from the start of the file. */
  time: number;
  key: boolean;
  data: Uint8Array;
}

const TEXT = new TextEncoder();

function idBytes(id: number): number[] {
  const out: number[] = [];
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) out.unshift(rest % 256);
  return out;
}

function sizeBytes(size: number): number[] {
  // Smallest vint that holds `size` (the all-ones pattern is reserved for "unknown").
  for (let width = 1; width <= 8; width += 1) {
    if (size < 2 ** (7 * width) - 1) {
      const out: number[] = [];
      let rest = size;
      for (let index = 0; index < width; index += 1) {
        out.unshift(rest % 256);
        rest = Math.floor(rest / 256);
      }
      out[0] = out[0]! | (0x80 >> (width - 1));
      return out;
    }
  }
  throw new Error("VIDEO_EDITOR_EXPORT_RECORDER");
}

function concat(parts: ReadonlyArray<Uint8Array | number[]>): Uint8Array {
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

function element(id: number, payload: Uint8Array | number[]): Uint8Array {
  return concat([idBytes(id), sizeBytes(payload.length), payload]);
}

function master(id: number, children: ReadonlyArray<Uint8Array>): Uint8Array {
  return element(id, concat(children));
}

function uint(id: number, value: number): Uint8Array {
  const bytes: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return element(id, bytes.length > 0 ? bytes : [0]);
}

function float64(id: number, value: number): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value, false);
  return element(id, bytes);
}

function text(id: number, value: string): Uint8Array {
  return element(id, TEXT.encode(value));
}

const CLUSTER_MS = 4000;
const MAX_CLUSTER_MS = 30_000;

export class WebmMuxer {
  private readonly blocks: Block[] = [];

  constructor(
    private readonly video: WebmVideoTrack,
    private readonly audio: WebmAudioTrack | null = null,
  ) {}

  addVideo(data: Uint8Array, timestampMicros: number, key: boolean): void {
    this.blocks.push({
      track: 1,
      time: Math.max(0, Math.round(timestampMicros / 1000)),
      key,
      data,
    });
  }

  addAudio(data: Uint8Array, timestampMicros: number): void {
    if (!this.audio) throw new Error("VIDEO_EDITOR_EXPORT_RECORDER");
    this.blocks.push({
      track: 2,
      time: Math.max(0, Math.round(timestampMicros / 1000)),
      key: true,
      data,
    });
  }

  /** Writes the file. `durationSeconds` is stored in Info.Duration. */
  finish(durationSeconds: number): Uint8Array[] {
    const header = master(0x1a45dfa3, [
      uint(0x4286, 1),
      uint(0x42f7, 1),
      uint(0x42f2, 4),
      uint(0x42f3, 8),
      text(0x4282, "webm"),
      uint(0x4287, 4),
      uint(0x4285, 2),
    ]);
    const info = master(0x1549a966, [
      uint(0x2ad7b1, 1_000_000),
      float64(0x4489, Math.max(0, durationSeconds) * 1000),
      text(0x4d80, "Amble video editor"),
      text(0x5741, "Amble video editor"),
    ]);
    const entries: Uint8Array[] = [
      master(0xae, [
        uint(0xd7, 1),
        uint(0x73c5, 1),
        uint(0x83, 1),
        text(0x86, this.video.codec),
        master(0xe0, [uint(0xb0, this.video.width), uint(0xba, this.video.height)]),
      ]),
    ];
    if (this.audio) {
      entries.push(
        master(0xae, [
          uint(0xd7, 2),
          uint(0x73c5, 2),
          uint(0x83, 2),
          text(0x86, "A_OPUS"),
          uint(0x56aa, 6_500_000),
          uint(0x56bb, 80_000_000),
          element(0x63a2, this.audio.codecPrivate),
          master(0xe1, [float64(0xb5, this.audio.sampleRate), uint(0x9f, this.audio.channels)]),
        ]),
      );
    }
    const tracks = master(0x1654ae6b, entries);

    // Interleave by time (stable), then group into clusters.
    const ordered = this.blocks
      .map((block, index) => ({ block, index }))
      .sort((a, b) => a.block.time - b.block.time || a.index - b.index)
      .map((entry) => entry.block);
    const clusters: Array<{
      time: number;
      parts: Uint8Array[];
      size: number;
      firstKeyTime: number | null;
    }> = [];
    let current: (typeof clusters)[number] | null = null;
    const closeCluster = () => {
      if (current) clusters.push(current);
      current = null;
    };
    for (const block of ordered) {
      const since = current ? block.time - current.time : 0;
      const wantsNew =
        !current ||
        since >= MAX_CLUSTER_MS ||
        since >= CLUSTER_MS ||
        (block.track === 1 && block.key && since >= 1000);
      if (wantsNew) {
        closeCluster();
        current = { time: block.time, parts: [], size: 0, firstKeyTime: null };
      }
      const active = current!;
      const relative = block.time - active.time;
      const prefix = new Uint8Array([
        0x80 | block.track,
        (relative >> 8) & 0xff,
        relative & 0xff,
        block.key ? 0x80 : 0,
      ]);
      const blockHeader = concat([
        idBytes(0xa3),
        sizeBytes(prefix.length + block.data.length),
        prefix,
      ]);
      active.parts.push(blockHeader, block.data);
      active.size += blockHeader.length + block.data.length;
      if (block.track === 1 && block.key && active.firstKeyTime === null)
        active.firstKeyTime = block.time;
    }
    closeCluster();

    const clusterParts: Uint8Array[] = [];
    const cuePoints: Uint8Array[] = [];
    let position = info.length + tracks.length; // relative to the start of the Segment data
    for (const cluster of clusters) {
      const timecode = uint(0xe7, cluster.time);
      const head = concat([
        idBytes(0x1f43b675),
        sizeBytes(timecode.length + cluster.size),
        timecode,
      ]);
      if (cluster.firstKeyTime !== null) {
        cuePoints.push(
          master(0xbb, [
            uint(0xb3, cluster.firstKeyTime),
            master(0xb7, [uint(0xf7, 1), uint(0xf1, position)]),
          ]),
        );
      }
      clusterParts.push(head, ...cluster.parts);
      position += head.length + cluster.size;
    }
    const cues = cuePoints.length > 0 ? master(0x1c53bb6b, cuePoints) : new Uint8Array();
    const segmentSize =
      info.length + tracks.length + (position - info.length - tracks.length) + cues.length;
    return [
      header,
      concat([idBytes(0x18538067), sizeBytes(segmentSize)]),
      info,
      tracks,
      ...clusterParts,
      cues,
    ].filter((part) => part.length > 0);
  }
}
