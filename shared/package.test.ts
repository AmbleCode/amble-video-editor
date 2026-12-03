import { describe, expect, test } from "vitest";
import { defaultEditorDocument, type EditorDocument, type VideoAsset } from "./editor";
import {
  PACKAGE_PROJECT_ENTRY,
  buildProjectPackage,
  packageDownloadName,
  packageFileName,
  parseProjectPackage,
  verifyPackageMedia,
} from "./package";
import {
  DEFAULT_ZIP_LIMITS,
  ZipWriter,
  bytesSource,
  concatBytes,
  crc32,
  isSafeZipName,
  readZipDirectory,
  readZipEntryBytes,
  type ZipLimits,
} from "./zip";

const NOW = "2026-11-02T10:00:00.000Z";
const text = (value: string) => new TextEncoder().encode(value);

function asset(id: string, name: string, bytes: number): VideoAsset {
  return {
    id,
    kind: "video",
    name,
    mime: "video/mp4",
    bytes,
    duration: 4,
    width: 640,
    height: 360,
    missing: false,
    source: { kind: "store", key: `assets/${id}/${name}` },
  };
}

function documentWith(assets: VideoAsset[]): EditorDocument {
  const base = defaultEditorDocument(NOW);
  return {
    ...base,
    title: "Package me",
    assets,
    clips: assets.map((entry, index) => ({
      id: `clip${index}`,
      kind: "media" as const,
      trackId: "V1",
      assetId: entry.id,
      start: index * 4,
      duration: 4,
      inPoint: 0,
      opacity: 1,
      volume: 1,
      muted: false,
    })),
  };
}

function archive(files: Array<[string, Uint8Array]>, limits?: ZipLimits): Uint8Array {
  const writer = new ZipWriter(limits);
  for (const [name, bytes] of files) writer.add(name, [bytes]);
  return concatBytes(writer.finish());
}

describe("crc32", () => {
  test("matches the standard check value and is incremental", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
    expect(crc32(text("6789"), crc32(text("12345")))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe("zip round trip", () => {
  test("writes a stored archive that reads back byte for byte", async () => {
    const body = new Uint8Array(3000).map((_, index) => index % 251);
    const zip = archive([
      ["a.txt", text("hello")],
      ["dir/b.bin", body],
      ["empty.txt", new Uint8Array()],
    ]);
    const source = bytesSource(zip);
    const entries = await readZipDirectory(source);
    expect(entries.map((entry) => entry.name)).toEqual(["a.txt", "dir/b.bin", "empty.txt"]);
    const read = await readZipEntryBytes(source, entries[1]!, 10_000);
    expect(Array.from(read)).toEqual(Array.from(body));
    expect(await readZipEntryBytes(source, entries[2]!, 10)).toHaveLength(0);
  });

  test("a Windows-1252 reader sees UTF-8 names through the language flag", async () => {
    const zip = archive([["media/élan/clip é.mp4", text("x")]]);
    const [entry] = await readZipDirectory(bytesSource(zip));
    expect(entry?.name).toBe("media/élan/clip é.mp4");
  });
});

describe("hostile archives", () => {
  const good = () => archive([["a.txt", text("hello world")]]);

  test.each([
    "../evil.txt",
    "/abs.txt",
    "a/../../evil.txt",
    "a\\b.txt",
    "C:/win.txt",
    "con/./x",
    "a//b",
    "trail.",
    "",
    "x/\u0000y",
  ])("the writer refuses the unsafe name %j", (name) => {
    expect(isSafeZipName(name)).toBe(false);
    expect(() => new ZipWriter().add(name, [text("x")])).toThrow(
      /VIDEO_EDITOR_PACKAGE_UNSAFE_PATH/,
    );
  });

  test("a central directory name that escapes the root is rejected on read", async () => {
    // Build a good archive, then rewrite the name in both headers to the same-length "../a.txt".
    const zip = good();
    const bytes = new Uint8Array(zip);
    const original = text("a.txt");
    const hostile = text("../ab");
    let replaced = 0;
    for (let index = 0; index + original.length <= bytes.length; index += 1) {
      if (original.every((value, offset) => bytes[index + offset] === value)) {
        bytes.set(hostile, index);
        replaced += 1;
      }
    }
    expect(replaced).toBe(2);
    await expect(readZipDirectory(bytesSource(bytes))).rejects.toThrow(/UNSAFE_PATH/);
  });

  test("duplicate names (case-insensitive) are rejected", async () => {
    const writer = new ZipWriter();
    writer.add("a.txt", [text("1")]);
    expect(() => writer.add("A.TXT", [text("2")])).toThrow(/PACKAGE_INVALID/);
  });

  test("a bad CRC is found when the entry is read", async () => {
    const zip = good();
    const bytes = new Uint8Array(zip);
    const at = bytes.findIndex(
      (_, index) => String.fromCharCode(...bytes.subarray(index, index + 11)) === "hello world",
    );
    bytes[at] = 0x48; // "Hello world"
    const source = bytesSource(bytes);
    const [entry] = await readZipDirectory(source);
    await expect(readZipEntryBytes(source, entry!, 100)).rejects.toThrow(/PACKAGE_CRC/);
  });

  test("an oversize entry or archive is refused by declared size", async () => {
    const small: ZipLimits = { ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 5, maxTotalBytes: 100 };
    await expect(readZipDirectory(bytesSource(good()), small)).rejects.toThrow(/PACKAGE_LIMIT/);
    expect(() => archive([["a.txt", text("hello world")]], small)).toThrow(/PACKAGE_LIMIT/);
    const tight: ZipLimits = { ...DEFAULT_ZIP_LIMITS, maxEntries: 1 };
    await expect(
      readZipDirectory(
        bytesSource(
          archive([
            ["a", text("1")],
            ["b", text("2")],
          ]),
        ),
        tight,
      ),
    ).rejects.toThrow(/PACKAGE_LIMIT/);
  });

  test("a declared size larger than the file is rejected without reading it", async () => {
    const zip = new Uint8Array(good());
    const view = new DataView(zip.buffer);
    // Central directory starts after the local entry: bump its uncompressed size field.
    const central = zip.findIndex(
      (_, index) => view.getUint32(index, true) === 0x02014b50 && index + 46 <= zip.length,
    );
    view.setUint32(central + 20, 0x7fffffff, true);
    view.setUint32(central + 24, 0x7fffffff, true);
    await expect(readZipDirectory(bytesSource(zip))).rejects.toThrow(/PACKAGE_(LIMIT|INVALID)/);
  });

  test("compression, encryption, symlinks, zip64 markers and truncation are refused", async () => {
    const mutate = (
      change: (zip: Uint8Array, view: DataView, central: number, end: number) => void,
    ) => {
      const zip = new Uint8Array(good());
      const view = new DataView(zip.buffer);
      const central = zip.findIndex(
        (_, index) => index + 4 <= zip.length && view.getUint32(index, true) === 0x02014b50,
      );
      const end = zip.length - 22;
      change(zip, view, central, end);
      return zip;
    };
    await expect(
      readZipDirectory(
        bytesSource(mutate((_z, view, central) => view.setUint16(central + 10, 8, true))),
      ),
    ).rejects.toThrow(/UNSUPPORTED/);
    await expect(
      readZipDirectory(
        bytesSource(mutate((_z, view, central) => view.setUint16(central + 8, 1, true))),
      ),
    ).rejects.toThrow(/UNSUPPORTED/);
    await expect(
      readZipDirectory(
        bytesSource(
          mutate((_z, view, central) => view.setUint32(central + 38, (0o120777 << 16) >>> 0, true)),
        ),
      ),
    ).rejects.toThrow(/UNSAFE_PATH/);
    await expect(
      readZipDirectory(
        bytesSource(mutate((_z, view, _c, end) => view.setUint16(end + 10, 0xffff, true))),
      ),
    ).rejects.toThrow(/UNSUPPORTED/);
    await expect(readZipDirectory(bytesSource(good().subarray(0, 30)))).rejects.toThrow(
      /PACKAGE_INVALID/,
    );
    await expect(readZipDirectory(bytesSource(new Uint8Array(100)))).rejects.toThrow(
      /PACKAGE_INVALID/,
    );
  });

  test("two entries that share bytes are rejected", async () => {
    const zip = archive([
      ["a.txt", text("hello")],
      ["b.txt", text("hello")],
    ]);
    const bytes = new Uint8Array(zip);
    const view = new DataView(bytes.buffer);
    const centrals: number[] = [];
    for (let index = 0; index + 4 <= bytes.length; index += 1) {
      if (view.getUint32(index, true) === 0x02014b50) centrals.push(index);
    }
    // Point entry two at entry one's local header.
    view.setUint32(centrals[1]! + 42, view.getUint32(centrals[0]! + 42, true), true);
    await expect(readZipDirectory(bytesSource(bytes))).rejects.toThrow(/PACKAGE_INVALID/);
  });
});

describe("project package", () => {
  const clipBytes = new Uint8Array(5000).map((_, index) => (index * 7) % 256);

  function build() {
    const media = [
      asset("assetA", "My Clip.mp4", clipBytes.length),
      asset("assetB", "gone.mp4", 10),
    ];
    return buildProjectPackage({
      document: documentWith(media),
      exportedAt: NOW,
      media: [
        { asset: media[0]!, parts: [clipBytes.subarray(0, 2000), clipBytes.subarray(2000)] },
        { asset: media[1]!, parts: null },
      ],
    });
  }

  test("round trips the document and media and reports omitted media", async () => {
    const built = build();
    expect(built.omitted).toEqual(["assetB"]);
    const bytes = concatBytes(built.parts);
    expect(bytes.byteLength).toBe(built.bytes);
    const parsed = await parseProjectPackage(bytesSource(bytes));
    expect(parsed.document.title).toBe("Package me");
    expect(parsed.media.map((item) => item.entry?.name ?? null)).toEqual([
      "media/assetA/My Clip.mp4",
      null,
    ]);
    await verifyPackageMedia(parsed);
    const first = parsed.media[0]!.entry!;
    expect(Array.from(await readZipEntryBytes(parsed.source, first, 100_000))).toEqual(
      Array.from(clipBytes),
    );
  });

  test("a corrupted media byte fails verification before anything is uploaded", async () => {
    const bytes = concatBytes(build().parts);
    const at = bytes.findIndex(
      (_, index) =>
        index > 100 &&
        bytes[index] === clipBytes[3000] &&
        bytes[index + 1] === clipBytes[3001] &&
        bytes[index + 2] === clipBytes[3002],
    );
    bytes[at] ^= 0xff;
    const parsed = await parseProjectPackage(bytesSource(bytes));
    await expect(verifyPackageMedia(parsed)).rejects.toThrow(/PACKAGE_CRC/);
  });

  test("migrates a version 1 document inside a package", async () => {
    const legacy = { ...documentWith([]), schemaVersion: 1 };
    const json = text(
      JSON.stringify({
        format: "amble-video-project",
        formatVersion: 1,
        exportedAt: NOW,
        document: legacy,
        media: [],
      }),
    );
    const parsed = await parseProjectPackage(bytesSource(archive([[PACKAGE_PROJECT_ENTRY, json]])));
    expect(parsed.document.schemaVersion).toBe(2);
  });

  test("rejects unexpected entries, missing project.json, extra media and bad documents", async () => {
    await expect(
      parseProjectPackage(bytesSource(archive([["readme.txt", text("x")]]))),
    ).rejects.toThrow(/PACKAGE_INVALID/);
    const built = build();
    const withExtra = concatBytes(built.parts);
    const zip = new ZipWriter();
    zip.add("project.json", [text("{}")]);
    await expect(parseProjectPackage(bytesSource(concatBytes(zip.finish())))).rejects.toThrow(
      /PACKAGE_INVALID/,
    );
    const stray = archive([
      [
        PACKAGE_PROJECT_ENTRY,
        text(
          JSON.stringify({
            format: "amble-video-project",
            formatVersion: 1,
            exportedAt: NOW,
            document: documentWith([]),
            media: [],
          }),
        ),
      ],
      ["media/zzz/extra.bin", text("surprise")],
    ]);
    await expect(parseProjectPackage(bytesSource(stray))).rejects.toThrow(/PACKAGE_INVALID/);
    await expect(
      parseProjectPackage(bytesSource(archive([[PACKAGE_PROJECT_ENTRY, text("not json")]]))),
    ).rejects.toThrow(/PACKAGE_INVALID/);
    expect(withExtra.byteLength).toBeGreaterThan(0);
  });

  test("an entry whose recorded size or CRC disagrees with the index is rejected", async () => {
    const media = [asset("assetA", "c.mp4", 4)];
    const writer = new ZipWriter();
    writer.add("media/assetA/c.mp4", [text("data")]);
    writer.add(PACKAGE_PROJECT_ENTRY, [
      text(
        JSON.stringify({
          format: "amble-video-project",
          formatVersion: 1,
          exportedAt: NOW,
          document: documentWith(media),
          media: [{ assetId: "assetA", entry: "media/assetA/c.mp4", bytes: 4, crc32: 123 }],
        }),
      ),
    ]);
    await expect(parseProjectPackage(bytesSource(concatBytes(writer.finish())))).rejects.toThrow(
      /PACKAGE_INVALID/,
    );
  });

  test("names are made portable", () => {
    expect(packageFileName("..\\..\\evil/../a b.mp4")).toBe("a b.mp4");
    expect(packageFileName("***")).toBe("_");
    expect(packageDownloadName("My: Film?")).toBe("My_ Film_.lyrevideo.zip");
  });
});
