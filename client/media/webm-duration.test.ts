import { describe, expect, test } from "vitest";
import { patchWebmDuration } from "./webm-duration";

function vint(value: number, width = 0): number[] {
  const length = width || (value < 0x7f ? 1 : value < 0x3fff ? 2 : value < 0x1fffff ? 3 : 4);
  const out: number[] = [];
  let rest = value;
  for (let index = 0; index < length; index += 1) {
    out.unshift(rest % 256);
    rest = Math.floor(rest / 256);
  }
  out[0] = out[0]! | (0x80 >> (length - 1));
  return out;
}

function id(value: number): number[] {
  const bytes: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return bytes;
}

function element(elementId: number, payload: number[], sizeWidth = 0): number[] {
  return [...id(elementId), ...vint(payload.length, sizeWidth), ...payload];
}

const UNKNOWN_SIZE = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

function info(extra: number[] = []): number[] {
  return element(0x1549a966, [
    ...element(0x2ad7b1, [0x0f, 0x42, 0x40]), // TimecodeScale 1_000_000
    ...element(0x4d80, [...Buffer.from("muxer")]),
    ...extra,
  ]);
}

const EBML_HEADER = element(0x1a45dfa3, element(0x4282, [...Buffer.from("webm")]));
const TRACKS = element(0x1654ae6b, element(0xae, [1, 2, 3, 4]));
const CLUSTER = element(0x1f43b675, element(0xe7, [0]));

function liveFile(): Uint8Array {
  return Uint8Array.from([
    ...EBML_HEADER,
    ...id(0x18538067),
    ...UNKNOWN_SIZE,
    ...info(),
    ...TRACKS,
    ...CLUSTER,
  ]);
}

function findFloat(bytes: Uint8Array): number | null {
  for (let index = 0; index + 11 <= bytes.length; index += 1) {
    if (bytes[index] === 0x44 && bytes[index + 1] === 0x89 && bytes[index + 2] === 0x88) {
      return new DataView(bytes.buffer, bytes.byteOffset + index + 3, 8).getFloat64(0, false);
    }
  }
  return null;
}

describe("patchWebmDuration", () => {
  test("adds a Duration to a live-stream header and leaves the clusters alone", () => {
    const file = liveFile();
    const patch = patchWebmDuration(file, 12.5);
    expect(patch).not.toBeNull();
    const rebuilt = Uint8Array.from([...patch!.head, ...file.subarray(patch!.replaceUntil)]);
    expect(findFloat(rebuilt)).toBe(12500);
    // Tracks and the cluster follow unchanged.
    expect(Array.from(rebuilt.subarray(rebuilt.length - (TRACKS.length + CLUSTER.length)))).toEqual(
      [...TRACKS, ...CLUSTER],
    );
    // The EBML header and Segment start are unchanged.
    expect(Array.from(rebuilt.subarray(0, EBML_HEADER.length + 4 + 8))).toEqual(
      Array.from(file.subarray(0, EBML_HEADER.length + 4 + 8)),
    );
  });

  test("honours a different timecode scale", () => {
    const scaled = Uint8Array.from([
      ...EBML_HEADER,
      ...id(0x18538067),
      ...UNKNOWN_SIZE,
      ...element(0x1549a966, element(0x2ad7b1, [0x3b, 0x9a, 0xca, 0x00])), // 1_000_000_000 ns
      ...CLUSTER,
    ]);
    const patch = patchWebmDuration(scaled, 4)!;
    expect(findFloat(patch.head)).toBe(4);
  });

  test("grows a stated Segment size by the bytes it inserts", () => {
    const body = [...info(), ...TRACKS, ...CLUSTER];
    const file = Uint8Array.from([
      ...EBML_HEADER,
      ...id(0x18538067),
      ...vint(body.length, 4),
      ...body,
    ]);
    const patch = patchWebmDuration(file, 3)!;
    const rebuilt = Uint8Array.from([...patch.head, ...file.subarray(patch.replaceUntil)]);
    const sizeAt = EBML_HEADER.length + 4;
    const size =
      ((rebuilt[sizeAt]! & 0x0f) << 24) |
      (rebuilt[sizeAt + 1]! << 16) |
      (rebuilt[sizeAt + 2]! << 8) |
      rebuilt[sizeAt + 3]!;
    expect(size).toBe(rebuilt.length - sizeAt - 4);
  });

  test("moves SeekHead positions that point after Info", () => {
    const seek = (target: number, position: number) =>
      element(0x4dbb, [
        ...element(0x53ab, id(target)),
        ...element(0x53ac, [position >> 8, position & 0xff]),
      ]);
    // Position values are relative to the Segment data start.
    const seekHeadSize = element(0x114d9b74, [
      ...seek(0x1654ae6b, 0),
      ...seek(0x1f43b675, 0),
    ]).length;
    const infoBytes = info();
    const tracksAt = seekHeadSize + infoBytes.length;
    const clusterAt = tracksAt + TRACKS.length;
    const seekHead = element(0x114d9b74, [
      ...seek(0x1654ae6b, tracksAt),
      ...seek(0x1f43b675, clusterAt),
    ]);
    const file = Uint8Array.from([
      ...EBML_HEADER,
      ...id(0x18538067),
      ...UNKNOWN_SIZE,
      ...seekHead,
      ...infoBytes,
      ...TRACKS,
      ...CLUSTER,
    ]);
    const patch = patchWebmDuration(file, 2)!;
    const rebuilt = Uint8Array.from([...patch.head, ...file.subarray(patch.replaceUntil)]);
    const segmentData = EBML_HEADER.length + 4 + 8;
    const added = rebuilt.length - file.length;
    const positions: number[] = [];
    for (let index = segmentData; index < segmentData + seekHead.length; index += 1) {
      if (rebuilt[index] === 0x53 && rebuilt[index + 1] === 0xac) {
        positions.push((rebuilt[index + 3]! << 8) | rebuilt[index + 4]!);
      }
    }
    expect(positions).toEqual([tracksAt + added, clusterAt + added]);
    // And the element each position names really is there.
    expect(
      Array.from(rebuilt.subarray(segmentData + positions[0]!, segmentData + positions[0]! + 4)),
    ).toEqual(id(0x1654ae6b));
    expect(
      Array.from(rebuilt.subarray(segmentData + positions[1]!, segmentData + positions[1]! + 4)),
    ).toEqual(id(0x1f43b675));
  });

  test("leaves files alone that already have a duration, have Cues, or are not WebM", () => {
    const withDuration = Uint8Array.from([
      ...EBML_HEADER,
      ...id(0x18538067),
      ...UNKNOWN_SIZE,
      ...info(element(0x4489, [0x40, 0x28, 0, 0, 0, 0, 0, 0])),
      ...CLUSTER,
    ]);
    expect(patchWebmDuration(withDuration, 5)).toBeNull();
    const cues = Uint8Array.from([
      ...EBML_HEADER,
      ...id(0x18538067),
      ...UNKNOWN_SIZE,
      ...element(0x1c53bb6b, [1, 2]),
      ...info(),
    ]);
    expect(patchWebmDuration(cues, 5)).toBeNull();
    expect(patchWebmDuration(new Uint8Array(40), 5)).toBeNull();
    expect(patchWebmDuration(liveFile(), 0)).toBeNull();
    expect(patchWebmDuration(liveFile().subarray(0, 30), 5)).toBeNull();
  });
});
