// Whether a media file has a sound stream, read from its container. decodeAudioData rejects a
// video without one (a screen recording with no microphone) exactly like a broken file, so
// this tells the two apart. Reads the track list of MP4/MOV and WebM/MKV only.

/** false: tracks are listed and none is audio. null: not a container this can read. */
export function hasAudioTrack(data: ArrayBuffer): boolean | null {
  const bytes = new Uint8Array(data);
  const kinds = readUint(bytes, 0, 4) === 0x1a45dfa3 ? webmTracks(bytes) : mp4Tracks(bytes);
  return kinds.length === 0 ? null : kinds.includes("audio");
}

type TrackKind = "audio" | "other";

function readUint(bytes: Uint8Array, offset: number, length: number): number {
  let value = 0;
  for (let index = 0; index < length; index += 1)
    value = value * 256 + (bytes[offset + index] ?? 0);
  return value;
}

/** One entry per `hdlr` box under moov/trak/mdia. */
function mp4Tracks(bytes: Uint8Array): TrackKind[] {
  const kinds: TrackKind[] = [];
  const walk = (from: number, to: number) => {
    let offset = from;
    while (offset + 8 <= to) {
      let size = readUint(bytes, offset, 4);
      let header = 8;
      if (size === 1) {
        size = readUint(bytes, offset + 8, 8);
        header = 16;
      } else if (size === 0) size = to - offset;
      if (size < header || offset + size > to) return;
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      if (type === "moov" || type === "trak" || type === "mdia") {
        walk(offset + header, offset + size);
      } else if (type === "hdlr") {
        // Version and flags, then a reserved word, then the handler type.
        const handler = String.fromCharCode(
          ...bytes.subarray(offset + header + 8, offset + header + 12),
        );
        kinds.push(handler === "soun" ? "audio" : "other");
      }
      offset += size;
    }
  };
  walk(0, bytes.length);
  return kinds;
}

const EBML_SEGMENT = 0x18538067;
const EBML_TRACKS = 0x1654ae6b;
const EBML_TRACK_ENTRY = 0xae;
const EBML_TRACK_TYPE = 0x83;
const EBML_CLUSTER = 0x1f43b675;
const WEBM_AUDIO = 2;

/** A variable-length integer: element ids keep the marker bit, sizes drop it. */
function vint(bytes: Uint8Array, offset: number, keepMarker: boolean) {
  const first = bytes[offset];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (offset + length > bytes.length) return null;
  const mask = keepMarker ? 0xff : 0xff >> length;
  let value = first & mask;
  let unknown = value === mask;
  for (let index = 1; index < length; index += 1) {
    value = value * 256 + bytes[offset + index]!;
    unknown = unknown && bytes[offset + index] === 0xff;
  }
  return { value, length, unknown };
}

/** One entry per TrackType in Segment/Tracks, which comes before the first Cluster. */
function webmTracks(bytes: Uint8Array): TrackKind[] {
  const kinds: TrackKind[] = [];
  const walk = (from: number, to: number) => {
    let offset = from;
    while (offset < to) {
      const id = vint(bytes, offset, true);
      const size = id && vint(bytes, offset + id.length, false);
      if (!id || !size || id.value === EBML_CLUSTER) return;
      const start = offset + id.length + size.length;
      // A live recording (MediaRecorder) leaves the Segment size unknown.
      const end = size.unknown ? to : start + size.value;
      if (end > to && id.value !== EBML_SEGMENT) return;
      if (id.value === EBML_SEGMENT || id.value === EBML_TRACKS || id.value === EBML_TRACK_ENTRY) {
        walk(start, Math.min(end, to));
      } else if (id.value === EBML_TRACK_TYPE) {
        kinds.push(readUint(bytes, start, end - start) === WEBM_AUDIO ? "audio" : "other");
      }
      offset = end;
    }
  };
  walk(0, bytes.length);
  return kinds;
}
