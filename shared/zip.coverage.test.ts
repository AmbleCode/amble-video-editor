import { describe, expect, test } from "vitest";
import {
  DEFAULT_ZIP_LIMITS,
  ZIP_ERROR_CRC,
  ZIP_ERROR_INVALID,
  ZIP_ERROR_LIMIT,
  ZIP_ERROR_UNSAFE,
  ZipWriter,
  bytesSource,
  concatBytes,
  crc32,
  isSafeZipName,
  readZipDirectory,
  readZipEntry,
  readZipEntryBytes,
  verifyZipEntry,
  type ZipLimits,
} from "./zip";

const text = (value: string) => new TextEncoder().encode(value);
const build = (files: Array<[string, Uint8Array[]]>, limits?: ZipLimits) => {
  const writer = new ZipWriter(limits, new Date("2026-12-21T10:20:30Z"));
  for (const [name, parts] of files) writer.add(name, parts);
  return concatBytes(writer.finish());
};

describe("isSafeZipName", () => {
  test("accepts ordinary nested names and directory entries", () => {
    for (const name of ["a", "a.txt", "media/clip one.mp4", "a/b/c/d/e/f.txt", "dir/", "é/ü.txt"])
      expect(isSafeZipName(name), name).toBe(true);
  });
  test("refuses traversal, absolute and drive paths, backslashes, controls and odd segments", () => {
    for (const name of ["", "/", "/etc/passwd", "../x", "a/../x", "./x", "a//b", "a\\b", "C:/x", "a:b", "a\u0000b", "a\nb", "a\u007f", "trail.", "trail /x", "x/ ", "a/b/c/d/e/f/g.txt"])
      expect(isSafeZipName(name), JSON.stringify(name)).toBe(false);
  });
  test("honours the byte limit in UTF-8 bytes, not characters", () => {
    expect(isSafeZipName("a".repeat(240))).toBe(true);
    expect(isSafeZipName("a".repeat(241))).toBe(false);
    expect(isSafeZipName("é".repeat(120))).toBe(true);
    expect(isSafeZipName("é".repeat(121))).toBe(false);
    expect(isSafeZipName("abc", 2)).toBe(false);
  });
});

describe("crc32", () => {
  test("known vectors, empty input and incremental equals whole", () => {
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
    expect(crc32(text("a"))).toBe(0xe8b7be43);
    const whole = crc32(text("hello world"));
    expect(crc32(text(" world"), crc32(text("hello")))).toBe(whole);
    expect(whole).toBeGreaterThanOrEqual(0);
  });
});

describe("ZipWriter and reader", () => {
  test("an empty archive is valid and has no entries", async () => {
    const bytes = build([]);
    expect(bytes.byteLength).toBe(22);
    expect(await readZipDirectory(bytesSource(bytes))).toEqual([]);
  });

  test("multi-part entries, empty files and unicode names round trip in order", async () => {
    const bytes = build([
      ["b.txt", [text("he"), new Uint8Array(), text("llo")]],
      ["empty", []],
      ["naïve/ünï.txt", [text("x")]],
    ]);
    const source = bytesSource(bytes);
    const entries = await readZipDirectory(source);
    expect(entries.map((entry) => entry.name)).toEqual(["b.txt", "empty", "naïve/ünï.txt"]);
    expect(entries.map((entry) => entry.size)).toEqual([5, 0, 1]);
    expect(new TextDecoder().decode(await readZipEntryBytes(source, entries[0]!, 100))).toBe("hello");
    expect((await readZipEntryBytes(source, entries[1]!, 0)).byteLength).toBe(0);
    await verifyZipEntry(source, entries[1]!);
    expect(entries.every((entry) => !entry.directory)).toBe(true);
  });

  test("large entries stream in the chunk size asked for and join to the original", async () => {
    const data = new Uint8Array(1_000_003).map((_, index) => (index * 31) % 255);
    const bytes = build([["big.bin", [data]]]);
    const source = bytesSource(bytes);
    const [entry] = await readZipDirectory(source);
    const chunks: number[] = [];
    const parts: Uint8Array[] = [];
    for await (const chunk of readZipEntry(source, entry!, 300_000)) {
      chunks.push(chunk.byteLength);
      parts.push(chunk.slice());
    }
    expect(chunks).toEqual([300_000, 300_000, 300_000, 100_003]);
    expect(Buffer.from(concatBytes(parts)).equals(Buffer.from(data))).toBe(true);
  });

  test("readZipEntryBytes enforces its memory guard before reading", async () => {
    const source = bytesSource(build([["a", [text("12345")]]]));
    const [entry] = await readZipDirectory(source);
    await expect(readZipEntryBytes(source, entry!, 4)).rejects.toThrow(ZIP_ERROR_LIMIT);
  });

  test("a flipped data byte fails the CRC only when the entry is read", async () => {
    const bytes = build([["a", [text("payload")]], ["b", [text("fine")]]]);
    const source = bytesSource(bytes);
    const entries = await readZipDirectory(source);
    const damaged = bytes.slice();
    damaged[entries[0]!.dataOffset] ^= 0xff;
    const damagedSource = bytesSource(damaged);
    const again = await readZipDirectory(damagedSource);
    await expect(verifyZipEntry(damagedSource, again[0]!)).rejects.toThrow(ZIP_ERROR_CRC);
    await expect(verifyZipEntry(damagedSource, again[1]!)).resolves.toBeUndefined();
  });

  test("writer refuses unsafe, directory, duplicate (any case, any normalisation) and over-limit entries", () => {
    const writer = new ZipWriter({ ...DEFAULT_ZIP_LIMITS, maxEntries: 2, maxEntryBytes: 4, maxTotalBytes: 1000 });
    expect(() => writer.add("../x", [text("a")])).toThrow(ZIP_ERROR_UNSAFE);
    expect(() => writer.add("dir/", [])).toThrow(ZIP_ERROR_UNSAFE);
    writer.add("A.txt", [text("a")]);
    expect(() => writer.add("a.TXT", [text("a")])).toThrow(ZIP_ERROR_INVALID);
    expect(() => writer.add("big", [text("12345")])).toThrow(ZIP_ERROR_LIMIT);
    writer.add("b", [text("b")]);
    expect(() => writer.add("c", [text("c")])).toThrow(ZIP_ERROR_LIMIT);
    expect(writer.size).toBeGreaterThan(0);
  });

  test("the total size limit applies to headers and data together", () => {
    const writer = new ZipWriter({ ...DEFAULT_ZIP_LIMITS, maxTotalBytes: 60 });
    writer.add("a", [new Uint8Array(20)]);
    expect(() => writer.add("b", [new Uint8Array(20)])).toThrow(ZIP_ERROR_LIMIT);
  });

  test("a failed add leaves the writer usable and does not reserve the name", () => {
    const writer = new ZipWriter({ ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 3 });
    expect(() => writer.add("a", [text("toolong")])).toThrow(ZIP_ERROR_LIMIT);
    expect(() => writer.add("a", [text("ok")])).not.toThrow();
  });

  test("the reader applies the limits it is given", async () => {
    const bytes = build([["a", [text("1234")]], ["b", [text("5678")]]]);
    await expect(readZipDirectory(bytesSource(bytes), { ...DEFAULT_ZIP_LIMITS, maxEntries: 1 })).rejects.toThrow(ZIP_ERROR_LIMIT);
    await expect(readZipDirectory(bytesSource(bytes), { ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 3 })).rejects.toThrow(ZIP_ERROR_LIMIT);
    await expect(readZipDirectory(bytesSource(bytes), { ...DEFAULT_ZIP_LIMITS, maxTotalBytes: 7 })).rejects.toThrow(ZIP_ERROR_LIMIT);
    await expect(readZipDirectory(bytesSource(bytes), { ...DEFAULT_ZIP_LIMITS, maxDirectoryBytes: 10 })).rejects.toThrow(ZIP_ERROR_LIMIT);
  });

  test("truncation at every length is rejected, never read past the end", async () => {
    const bytes = build([["a.txt", [text("hello")]], ["b.txt", [text("world")]]]);
    for (let length = 0; length < bytes.byteLength; length += 1) {
      await expect(readZipDirectory(bytesSource(bytes.slice(0, length))), `length ${length}`).rejects.toThrow();
    }
  });

  test("garbage and appended junk are rejected", async () => {
    await expect(readZipDirectory(bytesSource(new Uint8Array(100)))).rejects.toThrow(ZIP_ERROR_INVALID);
    await expect(readZipDirectory(bytesSource(text("PK\u0005\u0006 not really a zip file at all...")))).rejects.toThrow();
    const bytes = build([["a", [text("x")]]]);
    await expect(readZipDirectory(bytesSource(concatBytes([bytes, text("junk")])))).rejects.toThrow();
  });

  test("a source that returns the wrong number of bytes is an invalid archive", async () => {
    const bytes = build([["a", [text("x")]]]);
    const source = { size: bytes.byteLength, read: async (offset: number, length: number) => bytes.subarray(offset, offset + Math.max(0, length - 1)) };
    await expect(readZipDirectory(source)).rejects.toThrow(ZIP_ERROR_INVALID);
  });
});
