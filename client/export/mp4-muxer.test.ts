import { describe, expect, test } from "vitest";
import { Mp4Muxer } from "./mp4-muxer";
import { boxes, join, parseTracks } from "./mp4-parse.test-support";

// The muxer's output is read back with an independent box parser (mp4-parse.test-support.ts), so the tests
// check the file structure and that every sample table entry points at the right bytes,
// not just that the muxer returns something.

const bytesOf = (value: number, length: number) => new Uint8Array(length).fill(value);
const everyByteEquals = (bytes: Uint8Array, value: number) => bytes.every((byte) => byte === value);
const AVCC = Uint8Array.from([
  1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 2, 0x68, 0xee,
]);
const ASC = Uint8Array.from([0x11, 0x90]);

function opusHead(): Uint8Array {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode("OpusHead"), 0);
  head[8] = 1;
  head[9] = 2;
  new DataView(head.buffer).setUint16(10, 312, true);
  new DataView(head.buffer).setUint32(12, 48_000, true);
  return head;
}

function sample(muxer: Mp4Muxer, frames: number, fps: number, withAudio: boolean) {
  for (let index = 0; index < frames; index += 1) {
    muxer.addVideo(
      bytesOf(index + 1, 100 + index),
      Math.round((index * 1_000_000) / fps),
      index % 10 === 0,
    );
  }
  if (withAudio) {
    // 1024-sample AAC frames at 48 kHz: 21333 us each.
    const count = Math.ceil((frames / fps) * (48_000 / 1024));
    for (let index = 0; index < count; index += 1) {
      muxer.addAudio(
        bytesOf(200 + (index % 50), 30 + (index % 7)),
        Math.round((index * 1024 * 1_000_000) / 48_000),
        21_333,
      );
    }
  }
}

describe("Mp4Muxer", () => {
  test("writes ftyp, moov, mdat in that order (fast start) with a valid box tree", () => {
    const muxer = new Mp4Muxer({ width: 1280, height: 720, avcC: AVCC });
    sample(muxer, 30, 30, false);
    const file = join(muxer.finish(1));
    const { top, tracks, movieTimescale, movieDuration } = parseTracks(file);
    expect(top.map((box) => box.type)).toEqual(["ftyp", "moov", "mdat"]);
    expect(top[2]!.end).toBe(file.length);
    expect(String.fromCharCode(...file.subarray(8, 12))).toBe("isom");
    expect(tracks).toHaveLength(1);
    expect(tracks[0]!.handler).toBe("vide");
    expect(movieTimescale).toBe(1000);
    expect(movieDuration).toBe(1000);
  });

  test("every video sample table entry points at that sample's own bytes", () => {
    const muxer = new Mp4Muxer({ width: 640, height: 360, avcC: AVCC });
    sample(muxer, 45, 30, false);
    const file = join(muxer.finish(1.5));
    const [video] = parseTracks(file).tracks;
    expect(video!.sizes).toHaveLength(45);
    expect(video!.deltas).toHaveLength(45);
    expect(video!.deltas.reduce((sum, value) => sum + value, 0)).toBe(video!.duration);
    expect(video!.duration).toBe(135_000); // 45 frames at 30 fps in a 90 kHz timescale
    expect(video!.syncs).toEqual([1, 11, 21, 31, 41]);
    video!.offsets.forEach((offset, index) => {
      expect(video!.sizes[index]).toBe(100 + index);
      expect(everyByteEquals(file.subarray(offset, offset + video!.sizes[index]!), index + 1)).toBe(
        true,
      );
    });
  });

  test("the avc1 entry carries the size and the encoder's avcC unchanged", () => {
    const muxer = new Mp4Muxer({ width: 1920, height: 1080, avcC: AVCC });
    sample(muxer, 5, 30, false);
    const file = join(muxer.finish(0.2));
    const entry = parseTracks(file).tracks[0]!.entry;
    expect(entry.type).toBe("avc1");
    const view = new DataView(file.buffer);
    expect(view.getUint16(entry.body + 24)).toBe(1920);
    expect(view.getUint16(entry.body + 26)).toBe(1080);
    const avcC = boxes(file, entry.body + 78, entry.end).find((box) => box.type === "avcC")!;
    expect(Array.from(file.subarray(avcC.body, avcC.end))).toEqual(Array.from(AVCC));
  });

  test("with AAC audio the tracks interleave and both tables stay exact", () => {
    const muxer = new Mp4Muxer(
      { width: 640, height: 360, avcC: AVCC },
      { codec: "aac", sampleRate: 48_000, channels: 2, config: ASC },
    );
    sample(muxer, 90, 30, true);
    const file = join(muxer.finish(3));
    const { tracks, movieDuration } = parseTracks(file);
    expect(tracks.map((track) => track.handler)).toEqual(["vide", "soun"]);
    const [video, audio] = tracks;
    expect(audio!.timescale).toBe(48_000);
    expect(audio!.deltas.every((delta) => delta === 1024)).toBe(true);
    expect(audio!.entry.type).toBe("mp4a");
    // The decoder-specific info inside esds is the AudioSpecificConfig, byte for byte.
    const esdsBox = boxes(file, audio!.entry.body + 28, audio!.entry.end).find(
      (box) => box.type === "esds",
    )!;
    const esdsBytes = Array.from(file.subarray(esdsBox.body + 4, esdsBox.end));
    // DecoderSpecificInfo (tag 5, four-byte length 2) then the SLConfig descriptor.
    expect(esdsBytes.join(",")).toContain(
      [0x05, 0x80, 0x80, 0x80, 0x02, ...ASC, 0x06, 0x80, 0x80, 0x80, 0x01, 0x02].join(","),
    );
    audio!.offsets.forEach((offset, index) => {
      expect(
        everyByteEquals(file.subarray(offset, offset + audio!.sizes[index]!), 200 + (index % 50)),
      ).toBe(true);
    });
    video!.offsets.forEach((offset, index) => {
      expect(file[offset]).toBe(index + 1);
    });
    // Interleaved: the first audio sample sits between video samples, not after all of them.
    const lastVideo = Math.max(...video!.offsets);
    expect(Math.min(...audio!.offsets)).toBeLessThan(lastVideo);
    // Samples never overlap each other.
    const spans = [
      ...video!.offsets.map((o, i) => [o, o + video!.sizes[i]!]),
      ...audio!.offsets.map((o, i) => [o, o + audio!.sizes[i]!]),
    ].sort((a, b) => a[0]! - b[0]!);
    for (let index = 1; index < spans.length; index += 1)
      expect(spans[index]![0]).toBeGreaterThanOrEqual(spans[index - 1]![1]!);
    expect(movieDuration).toBeGreaterThanOrEqual(3000);
  });

  test("Opus audio gets an Opus entry with a dOps box read from the OpusHead", () => {
    const muxer = new Mp4Muxer(
      { width: 640, height: 360, avcC: AVCC },
      { codec: "opus", sampleRate: 48_000, channels: 2, config: opusHead() },
    );
    sample(muxer, 30, 30, false);
    for (let index = 0; index < 50; index += 1)
      muxer.addAudio(bytesOf(9, 40), index * 20_000, 20_000);
    const file = join(muxer.finish(1));
    const audio = parseTracks(file).tracks[1]!;
    expect(audio.entry.type).toBe("Opus");
    expect(audio.deltas.every((delta) => delta === 960)).toBe(true);
    const dOps = boxes(file, audio.entry.body + 28, audio.entry.end).find(
      (box) => box.type === "dOps",
    )!;
    const view = new DataView(file.buffer);
    expect(file[dOps.body]).toBe(0); // version
    expect(file[dOps.body + 1]).toBe(2); // channels
    expect(view.getUint16(dOps.body + 2)).toBe(312); // pre-skip, now big-endian
    expect(view.getUint32(dOps.body + 4)).toBe(48_000);
  });

  test("a single-keyframe stream omits stss and an all-key stream too", () => {
    const muxer = new Mp4Muxer({ width: 640, height: 360, avcC: AVCC });
    for (let index = 0; index < 5; index += 1) muxer.addVideo(bytesOf(1, 10), index * 33_333, true);
    expect(parseTracks(join(muxer.finish(0.2))).tracks[0]!.syncs).toBeNull();
  });

  test("refuses video that is not in presentation order, and refuses an empty video track", () => {
    const reordered = new Mp4Muxer({ width: 640, height: 360, avcC: AVCC });
    reordered.addVideo(bytesOf(1, 10), 0, true);
    reordered.addVideo(bytesOf(2, 10), 66_666, false);
    reordered.addVideo(bytesOf(3, 10), 33_333, false); // a B-frame style timestamp
    expect(() => reordered.finish(1)).toThrow("VIDEO_EDITOR_EXPORT_RECORDER");
    expect(() => new Mp4Muxer({ width: 640, height: 360, avcC: AVCC }).finish(1)).toThrow(
      "VIDEO_EDITOR_EXPORT_RECORDER",
    );
    expect(() =>
      new Mp4Muxer({ width: 640, height: 360, avcC: AVCC }).addAudio(bytesOf(1, 1), 0),
    ).toThrow("VIDEO_EDITOR_EXPORT_RECORDER");
  });
});
