import { describe, expect, test } from "vitest";
import { hasAudioTrack } from "./audio-track";

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type: string, body: number[]) => [...u32(body.length + 8), ...ascii(type), ...body];
const trak = (handler: string) =>
  box("trak", box("mdia", box("hdlr", [...u32(0), ...u32(0), ...ascii(handler), 0])));
const buffer = (bytes: number[]) => Uint8Array.from(bytes).buffer;
const mp4 = (...handlers: string[]) =>
  buffer([
    ...box("ftyp", ascii("isom")),
    ...box("mdat", [1, 2, 3]),
    ...box("moov", handlers.flatMap(trak)),
  ]);

const element = (id: number[], body: number[]) => [...id, 0x80 | body.length, ...body];
const entry = (type: number) => element([0xae], element([0x83], [type]));
/** A Segment of unknown size, as MediaRecorder writes it, followed by a Cluster. */
const webm = (...types: number[]) =>
  buffer([
    ...element([0x1a, 0x45, 0xdf, 0xa3], []),
    ...[0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
    ...element([0x16, 0x54, 0xae, 0x6b], types.flatMap(entry)),
    ...[0x1f, 0x43, 0xb6, 0x75, 0xff],
  ]);

describe("hasAudioTrack", () => {
  test("MP4 and MOV", () => {
    expect(hasAudioTrack(mp4("vide"))).toBe(false);
    expect(hasAudioTrack(mp4("vide", "soun"))).toBe(true);
  });

  test("WebM and MKV", () => {
    expect(hasAudioTrack(webm(1))).toBe(false);
    expect(hasAudioTrack(webm(1, 2))).toBe(true);
  });

  test("does not guess about a file it cannot read", () => {
    expect(hasAudioTrack(new ArrayBuffer(0))).toBeNull();
    expect(hasAudioTrack(new ArrayBuffer(64))).toBeNull();
    expect(hasAudioTrack(buffer(ascii("OggS and then some more bytes")))).toBeNull();
    expect(hasAudioTrack(mp4("vide").slice(0, 30))).toBeNull();
  });
});
