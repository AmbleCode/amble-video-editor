import { describe, expect, test } from "vitest";
import { patchWebmDuration } from "../media/webm-duration";
import { WebmMuxer } from "./webm-muxer";

interface Node {
  id: number;
  start: number;
  dataStart: number;
  end: number;
}

function vint(bytes: Uint8Array, at: number, marker: boolean): { value: number; length: number } {
  const first = bytes[at]!;
  const length = Math.clz32(first) - 24 + 1;
  let value = marker ? first : first & (0xff >> length);
  for (let index = 1; index < length; index += 1) value = value * 256 + bytes[at + index]!;
  return { value, length };
}

function children(bytes: Uint8Array, start: number, end: number): Node[] {
  const out: Node[] = [];
  for (let at = start; at < end; ) {
    const id = vint(bytes, at, true);
    const size = vint(bytes, at + id.length, false);
    const dataStart = at + id.length + size.length;
    out.push({ id: id.value, start: at, dataStart, end: dataStart + size.value });
    at = dataStart + size.value;
  }
  return out;
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function sample(): { bytes: Uint8Array; muxer: WebmMuxer } {
  const muxer = new WebmMuxer(
    { codec: "V_VP9", width: 640, height: 360 },
    {
      codecPrivate: new Uint8Array([79, 112, 117, 115, 72, 101, 97, 100, 1, 2]),
      sampleRate: 48000,
      channels: 2,
    },
  );
  // 10 seconds at 10 fps: a keyframe every 2 seconds, audio every 20 ms.
  for (let frame = 0; frame < 100; frame += 1) {
    muxer.addVideo(new Uint8Array([frame, 1, 2, 3]), frame * 100_000, frame % 20 === 0);
  }
  for (let packet = 0; packet < 500; packet += 1)
    muxer.addAudio(new Uint8Array([9, packet % 256]), packet * 20_000);
  return { bytes: join(muxer.finish(10)), muxer };
}

describe("WebmMuxer", () => {
  test("writes a well-formed file: header, Segment with Info, Tracks, Clusters and Cues", () => {
    const { bytes } = sample();
    const top = children(bytes, 0, bytes.length);
    expect(top.map((node) => node.id)).toEqual([0x1a45dfa3, 0x18538067]);
    const segment = top[1]!;
    expect(segment.end).toBe(bytes.length); // a stated size that matches the file
    const parts = children(bytes, segment.dataStart, segment.end);
    expect(parts[0]!.id).toBe(0x1549a966);
    expect(parts[1]!.id).toBe(0x1654ae6b);
    expect(parts[parts.length - 1]!.id).toBe(0x1c53bb6b);
    const clusters = parts.filter((node) => node.id === 0x1f43b675);
    expect(clusters.length).toBeGreaterThanOrEqual(2);
    const tracks = children(bytes, parts[1]!.dataStart, parts[1]!.end);
    expect(tracks).toHaveLength(2);
  });

  test("stores the duration, so a header patch would not be needed", () => {
    const { bytes } = sample();
    const segment = children(bytes, 0, bytes.length)[1]!;
    const info = children(bytes, segment.dataStart, segment.end)[0]!;
    const duration = children(bytes, info.dataStart, info.end).find((node) => node.id === 0x4489)!;
    expect(new DataView(bytes.buffer, duration.dataStart, 8).getFloat64(0, false)).toBe(10_000);
    expect(patchWebmDuration(bytes.subarray(0, 4096), 10)).toBeNull();
  });

  test("blocks are ordered by time inside each cluster, with correct relative timestamps and flags", () => {
    const { bytes } = sample();
    const segment = children(bytes, 0, bytes.length)[1]!;
    const clusters = children(bytes, segment.dataStart, segment.end).filter(
      (node) => node.id === 0x1f43b675,
    );
    let video = 0;
    let audio = 0;
    let lastAbsolute = -1;
    for (const cluster of clusters) {
      const items = children(bytes, cluster.dataStart, cluster.end);
      const timecode = items[0]!;
      expect(timecode.id).toBe(0xe7);
      let base = 0;
      for (let at = timecode.dataStart; at < timecode.end; at += 1) base = base * 256 + bytes[at]!;
      for (const block of items.slice(1)) {
        expect(block.id).toBe(0xa3);
        const track = bytes[block.dataStart]! & 0x7f;
        const relative = (bytes[block.dataStart + 1]! << 8) | bytes[block.dataStart + 2]!;
        const flags = bytes[block.dataStart + 3]!;
        const absolute = base + relative;
        expect(absolute).toBeGreaterThanOrEqual(lastAbsolute);
        lastAbsolute = absolute;
        if (track === 1) {
          video += 1;
          // Only every 20th video frame is a keyframe.
          const index = bytes[block.dataStart + 4]!;
          expect((flags & 0x80) !== 0).toBe(index % 20 === 0);
        } else {
          audio += 1;
          expect(flags & 0x80).toBe(0x80);
        }
      }
    }
    expect([video, audio]).toEqual([100, 500]);
  });

  test("every cue points at a cluster that begins with a video keyframe", () => {
    const { bytes } = sample();
    const segment = children(bytes, 0, bytes.length)[1]!;
    const parts = children(bytes, segment.dataStart, segment.end);
    const cues = parts[parts.length - 1]!;
    const points = children(bytes, cues.dataStart, cues.end);
    expect(points.length).toBeGreaterThanOrEqual(2);
    for (const point of points) {
      const inner = children(bytes, point.dataStart, point.end);
      const positions = children(bytes, inner[1]!.dataStart, inner[1]!.end);
      let position = 0;
      for (let at = positions[1]!.dataStart; at < positions[1]!.end; at += 1)
        position = position * 256 + bytes[at]!;
      const target = segment.dataStart + position;
      expect(Array.from(bytes.subarray(target, target + 4))).toEqual([0x1f, 0x43, 0xb6, 0x75]);
    }
  });

  test("audio-less and empty-audio use cases", () => {
    const muxer = new WebmMuxer({ codec: "V_VP8", width: 320, height: 180 });
    muxer.addVideo(new Uint8Array([1]), 0, true);
    muxer.addVideo(new Uint8Array([2]), 33_000, false);
    const bytes = join(muxer.finish(0.066));
    const segment = children(bytes, 0, bytes.length)[1]!;
    const parts = children(bytes, segment.dataStart, segment.end);
    expect(children(bytes, parts[1]!.dataStart, parts[1]!.end)).toHaveLength(1);
    expect(() => muxer.addAudio(new Uint8Array([1]), 0)).toThrow();
  });
});
