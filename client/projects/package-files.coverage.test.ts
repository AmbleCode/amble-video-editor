import { describe, expect, test } from "vitest";
import type { DomFile } from "../dom";
import { bytesSource, type ZipEntry } from "../../shared/zip";
import { exactBuffer, fileZipSource, zipEntryFile } from "./package-files";

function fakeFile(bytes: Uint8Array): DomFile {
  const file = (data: Uint8Array): DomFile => ({
    name: "p.zip",
    type: "application/zip",
    size: data.length,
    arrayBuffer: async () => data.slice().buffer as ArrayBuffer,
    slice: (start, end) => file(data.slice(start, end)),
  });
  return file(bytes);
}

describe("package files", () => {
  test("fileZipSource reads slices of the picked file", async () => {
    const source = fileZipSource(fakeFile(Uint8Array.from([1, 2, 3, 4, 5, 6])));
    expect(source.size).toBe(6);
    expect([...(await source.read(2, 3))]).toEqual([3, 4, 5]);
  });

  test("zipEntryFile exposes an entry as a sliceable file", async () => {
    const archive = Uint8Array.from([9, 9, 10, 11, 12, 13, 14, 9]);
    const entry: ZipEntry = { name: "a.bin", size: 5, crc32: 0, dataOffset: 2, directory: false };
    const file = zipEntryFile(bytesSource(archive), entry, "a.bin", "video/mp4");
    expect(file).toMatchObject({ name: "a.bin", type: "video/mp4", size: 5 });
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([10, 11, 12, 13, 14]);
    const middle = file.slice(1, 4);
    expect(middle.size).toBe(3);
    expect([...new Uint8Array(await middle.arrayBuffer())]).toEqual([11, 12, 13]);
    // A slice of a slice, and a slice past the end, stay inside the entry.
    expect([...new Uint8Array(await middle.slice(1, 99).arrayBuffer())]).toEqual([12, 13]);
    expect([...new Uint8Array(await file.slice(3, 99).arrayBuffer())]).toEqual([13, 14]);
  });

  test("exactBuffer copies a view and passes a whole buffer through", () => {
    const whole = Uint8Array.from([1, 2, 3]);
    expect(exactBuffer(whole)).toBe(whole.buffer);
    const view = whole.subarray(1);
    const copy = exactBuffer(view);
    expect(copy).not.toBe(whole.buffer);
    expect([...new Uint8Array(copy)]).toEqual([2, 3]);
  });
});
