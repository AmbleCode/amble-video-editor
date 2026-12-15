import type { BrowserWindow, DomBlob } from "../dom";

// MediaRecorder writes WebM as a live stream: the Info element has no Duration, so the file
// reports an infinite length and cannot be seeked reliably. A recording used as editing
// material has to be seekable, so this writes the missing Duration into the Info element.
//
// Only the header is read and rewritten (a few hundred bytes); the clusters that follow are
// copied as they are. If the layout is not one this can patch safely it returns null and the
// caller keeps the original bytes.

const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_SEEK_HEAD = 0x114d9b74;
const ID_SEEK = 0x4dbb;
const ID_SEEK_POSITION = 0x53ac;
const ID_CUES = 0x1c53bb6b;
const ID_CLUSTER = 0x1f43b675;

interface Vint {
  value: number;
  length: number;
  unknown: boolean;
}

function readVint(bytes: Uint8Array, position: number, keepMarker: boolean): Vint | null {
  const first = bytes[position];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 24 + 1;
  if (position + length > bytes.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = (first & (0xff >> length)) === 0xff >> length;
  for (let index = 1; index < length; index += 1) {
    const byte = bytes[position + index]!;
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

interface Element {
  id: number;
  start: number;
  dataStart: number;
  /** End of the data, or -1 for an element of unknown size. */
  end: number;
  sizeLength: number;
}

function readElement(bytes: Uint8Array, position: number): Element | null {
  const id = readVint(bytes, position, true);
  if (!id) return null;
  const size = readVint(bytes, position + id.length, false);
  if (!size) return null;
  const dataStart = position + id.length + size.length;
  return {
    id: id.value,
    start: position,
    dataStart,
    end: size.unknown ? -1 : dataStart + size.value,
    sizeLength: size.length,
  };
}

function writeVint(value: number, width: number): Uint8Array | null {
  if (width < 1 || width > 8 || value >= 2 ** (7 * width) - 1) return null;
  const out = new Uint8Array(width);
  let rest = value;
  for (let index = width - 1; index >= 0; index -= 1) {
    out[index] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  out[0] = out[0]! | (0x80 >> (width - 1));
  return out;
}

function idBytes(id: number): number[] {
  const bytes: number[] = [];
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return bytes;
}

function readUint(bytes: Uint8Array, start: number, end: number): number {
  let value = 0;
  for (let index = start; index < end; index += 1) value = value * 256 + bytes[index]!;
  return value;
}

export interface WebmPatch {
  /** Replaces bytes `[0, replaceUntil)` of the original file. */
  head: Uint8Array;
  replaceUntil: number;
}

/**
 * Computes the patched header for a WebM whose Info has no Duration. `prefix` is the start
 * of the file and must include the whole Info element. Returns null when the file already
 * has a duration, is not WebM, or has a layout this cannot patch safely.
 */
export function patchWebmDuration(prefix: Uint8Array, seconds: number): WebmPatch | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const header = readElement(prefix, 0);
  if (!header || header.id !== 0x1a45dfa3 || header.end < 0) return null;
  const segment = readElement(prefix, header.end);
  if (!segment || segment.id !== ID_SEGMENT) return null;
  // Walk the Segment's children up to the Info element; stop at the first cluster.
  let position = segment.dataStart;
  let info: Element | null = null;
  const seekHeads: Element[] = [];
  while (position < prefix.length) {
    const element = readElement(prefix, position);
    if (!element || element.end < 0) return null;
    if (element.id === ID_CLUSTER || element.id === ID_CUES) {
      if (element.id === ID_CUES) return null;
      break;
    }
    if (element.id === ID_SEEK_HEAD) seekHeads.push(element);
    if (element.id === ID_INFO) {
      info = element;
      break;
    }
    position = element.end;
  }
  if (!info || info.end > prefix.length) return null;

  let timecodeScale = 1_000_000;
  for (let child = info.dataStart; child < info.end; ) {
    const element = readElement(prefix, child);
    if (!element || element.end < 0 || element.end > info.end) return null;
    if (element.id === ID_TIMECODE_SCALE) {
      timecodeScale = readUint(prefix, element.dataStart, element.end) || timecodeScale;
    }
    if (element.id === ID_DURATION) return null;
    child = element.end;
  }
  const durationValue = (seconds * 1_000_000_000) / timecodeScale;
  const duration = new Uint8Array(3 + 8 + 0);
  duration.set(idBytes(ID_DURATION), 0);
  duration[2] = 0x88; // size 8
  new DataView(duration.buffer).setFloat64(3, durationValue, false);

  const children = prefix.subarray(info.dataStart, info.end);
  const infoSize = writeVint(children.length + duration.length, Math.max(info.sizeLength, 2));
  if (!infoSize) return null;
  const infoBytes = [...idBytes(ID_INFO), ...infoSize, ...children, ...duration];
  const delta = infoBytes.length - (info.end - info.start);

  // Everything between the Segment start and Info stays; anything after Info shifts by
  // `delta`, so absolute positions recorded in a SeekHead must follow.
  const before = prefix.slice(0, info.start);
  const patchSeekPosition = (part: { dataStart: number; end: number }): boolean => {
    const width = part.end - part.dataStart;
    const absolute = readUint(before, part.dataStart, part.end) + segment.dataStart;
    if (absolute < info.end) return true;
    const moved = readUint(before, part.dataStart, part.end) + delta;
    if (moved >= 2 ** (8 * width)) return false;
    let rest = moved;
    for (let index = part.end - 1; index >= part.dataStart; index -= 1) {
      before[index] = rest % 256;
      rest = Math.floor(rest / 256);
    }
    return true;
  };
  const patchSeekHead = (head: { dataStart: number; end: number }): boolean => {
    for (let seek = head.dataStart; seek < head.end; ) {
      const entry = readElement(before, seek);
      if (!entry || entry.end < 0) return false;
      if (entry.id === ID_SEEK) {
        for (let field = entry.dataStart; field < entry.end; ) {
          const part = readElement(before, field);
          if (!part || part.end < 0) return false;
          if (part.id === ID_SEEK_POSITION && !patchSeekPosition(part)) return false;
          field = part.end;
        }
      }
      seek = entry.end;
    }
    return true;
  };
  for (const head of seekHeads) if (!patchSeekHead(head)) return null;
  // A Segment with a stated size has to grow with it.
  if (segment.end >= 0) {
    const sizeStart = segment.start + idBytes(ID_SEGMENT).length;
    const resized = writeVint(segment.end - segment.dataStart + delta, segment.sizeLength);
    if (!resized) return null;
    before.set(resized, sizeStart);
  }
  const head = new Uint8Array(before.length + infoBytes.length);
  head.set(before, 0);
  head.set(infoBytes, before.length);
  return { head, replaceUntil: info.end };
}

const PREFIX_BYTES = 64 * 1024;

/** Returns a blob with the duration written, or the original if it cannot be patched. */
export async function fixWebmDuration(
  browser: BrowserWindow,
  blob: DomBlob,
  seconds: number,
): Promise<DomBlob> {
  try {
    const prefix = new Uint8Array(
      await blob.slice(0, Math.min(blob.size, PREFIX_BYTES)).arrayBuffer(),
    );
    const patch = patchWebmDuration(prefix, seconds);
    if (!patch) return blob;
    return new browser.Blob(
      [patch.head.slice().buffer as ArrayBuffer, blob.slice(patch.replaceUntil, blob.size)],
      { type: blob.type },
    );
  } catch {
    return blob;
  }
}
