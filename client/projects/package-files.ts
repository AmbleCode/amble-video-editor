import type { DomFile } from "../dom";
import type { ZipEntry, ZipSource } from "../../shared/zip";

/** A ZIP source backed by a file the user picked: reads are slices, nothing is loaded whole. */
export function fileZipSource(file: DomFile): ZipSource {
  return {
    size: file.size,
    read: async (offset, length) =>
      new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
  };
}

/**
 * One archive entry as a file, so the normal chunked upload can send it. `start`/`end`
 * select a byte range of the entry; the data is read from the archive on demand.
 */
export function zipEntryFile(
  source: ZipSource,
  entry: ZipEntry,
  name: string,
  type: string,
  start = 0,
  end = entry.size,
): DomFile {
  return {
    name,
    type,
    size: end - start,
    arrayBuffer: async () => {
      const bytes = await source.read(entry.dataOffset + start, end - start);
      return bytes.slice().buffer as ArrayBuffer;
    },
    slice: (from, to) =>
      zipEntryFile(source, entry, name, type, start + from, Math.min(end, start + to)),
  };
}

/** An ArrayBuffer holding exactly these bytes (a view into a larger buffer is copied). */
export function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer);
}
