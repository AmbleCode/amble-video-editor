// A small, dependency-free ZIP implementation for project packages.
//
// Writer: STORE only (no compression), CRC-32, UTF-8 names, no ZIP64. Reader: validates
// the end record, the central directory and every local header before it hands out a byte,
// and rejects anything it cannot prove safe: unsafe paths (zip slip), duplicate names,
// symlinks, encryption, compression, ZIP64, overlapping or out-of-range entries, entry
// and archive size beyond the caller's limits, and a CRC-32 that does not match.
//
// Pure TypeScript over Uint8Array so it runs unchanged in the browser panel and in node.

export const ZIP_ERROR_INVALID = "VIDEO_EDITOR_PACKAGE_INVALID";
export const ZIP_ERROR_UNSAFE = "VIDEO_EDITOR_PACKAGE_UNSAFE_PATH";
export const ZIP_ERROR_LIMIT = "VIDEO_EDITOR_PACKAGE_LIMIT";
export const ZIP_ERROR_CRC = "VIDEO_EDITOR_PACKAGE_CRC";
export const ZIP_ERROR_UNSUPPORTED = "VIDEO_EDITOR_PACKAGE_UNSUPPORTED";

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxNameBytes: number;
  maxDirectoryBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 400,
  maxEntryBytes: 512 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxNameBytes: 240,
  maxDirectoryBytes: 256 * 1024,
};

const U32 = 0xffffffff;
const U16 = 0xffff;
const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const END_FIXED = 22;
const MAX_COMMENT = 0xffff;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
// Strong encryption (0x40) and patched data (0x20) change how the data must be read.
const FLAG_REJECT = FLAG_ENCRYPTED | 0x0020 | 0x0040;

// ---------------------------------------------------------------------------------------
// CRC-32 (IEEE 802.3, the polynomial every ZIP tool uses)

let crcTable: Uint32Array | null = null;
function table(): Uint32Array {
  if (crcTable) return crcTable;
  const next = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    next[index] = value >>> 0;
  }
  crcTable = next;
  return next;
}

/** Continues a CRC-32. Start from 0; feed the previous result back in for the next chunk. */
export function crc32(bytes: Uint8Array, previous = 0): number {
  const lookup = table();
  let crc = (previous ^ U32) >>> 0;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = lookup[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ U32) >>> 0;
}

// ---------------------------------------------------------------------------------------
// Names

const encoder = new TextEncoder();

/**
 * True when `name` is a relative, forward-slash path with no way to leave the extraction
 * root: no absolute or drive paths, no `.`/`..`/empty segments, no backslashes, no control
 * characters, no colon (Windows streams, drive letters).
 */
export function isSafeZipName(name: string, maxBytes = DEFAULT_ZIP_LIMITS.maxNameBytes): boolean {
  if (name.length === 0 || encoder.encode(name).byteLength > maxBytes) return false;
  if (name.startsWith("/") || name.includes("\\") || name.includes(":")) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  const body = name.endsWith("/") ? name.slice(0, -1) : name;
  if (body.length === 0) return false;
  const segments = body.split("/");
  if (segments.length > 6) return false;
  return segments.every(
    (segment) =>
      segment.length > 0 && segment !== "." && segment !== ".." && !/[. ]$/.test(segment),
  );
}

// ---------------------------------------------------------------------------------------
// Writer

export interface ZipWriteEntry {
  name: string;
  size: number;
  crc32: number;
  offset: number;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

export class ZipWriter {
  private readonly parts: Uint8Array[] = [];
  private readonly entries: ZipWriteEntry[] = [];
  private readonly names = new Set<string>();
  private readonly stamp: { time: number; date: number };
  private offset = 0;

  constructor(
    private readonly limits: ZipLimits = DEFAULT_ZIP_LIMITS,
    modified: Date = new Date(),
  ) {
    this.stamp = dosDateTime(modified);
  }

  get size(): number {
    return this.offset;
  }

  /** Adds one stored file. `parts` are concatenated; they are not copied. */
  add(name: string, parts: readonly Uint8Array[]): ZipWriteEntry {
    if (!isSafeZipName(name, this.limits.maxNameBytes) || name.endsWith("/"))
      throw new Error(ZIP_ERROR_UNSAFE);
    const key = name.normalize("NFC").toLowerCase();
    if (this.names.has(key)) throw new Error(ZIP_ERROR_INVALID);
    if (this.entries.length >= this.limits.maxEntries) throw new Error(ZIP_ERROR_LIMIT);
    let size = 0;
    let crc = 0;
    for (const part of parts) {
      size += part.byteLength;
      crc = crc32(part, crc);
    }
    if (size > this.limits.maxEntryBytes) throw new Error(ZIP_ERROR_LIMIT);
    const nameBytes = encoder.encode(name);
    const header = new Uint8Array(30 + nameBytes.byteLength);
    const headerView = new DataView(header.buffer);
    headerView.setUint32(0, LOCAL_SIGNATURE, true);
    headerView.setUint16(4, 20, true);
    headerView.setUint16(6, FLAG_UTF8, true);
    headerView.setUint16(8, 0, true);
    headerView.setUint16(10, this.stamp.time, true);
    headerView.setUint16(12, this.stamp.date, true);
    headerView.setUint32(14, crc, true);
    headerView.setUint32(18, size, true);
    headerView.setUint32(22, size, true);
    headerView.setUint16(26, nameBytes.byteLength, true);
    headerView.setUint16(28, 0, true);
    header.set(nameBytes, 30);
    const entry: ZipWriteEntry = { name, size, crc32: crc, offset: this.offset };
    const total = this.offset + header.byteLength + size;
    if (total > this.limits.maxTotalBytes || total >= U32) throw new Error(ZIP_ERROR_LIMIT);
    this.parts.push(header);
    for (const part of parts) if (part.byteLength > 0) this.parts.push(part);
    this.offset = total;
    this.entries.push(entry);
    this.names.add(key);
    return entry;
  }

  /** Writes the central directory and end record and returns every byte as ordered parts. */
  finish(): Uint8Array[] {
    const directoryOffset = this.offset;
    const records: Uint8Array[] = [];
    let directorySize = 0;
    for (const entry of this.entries) {
      const nameBytes = encoder.encode(entry.name);
      const record = new Uint8Array(46 + nameBytes.byteLength);
      const centralView = new DataView(record.buffer);
      centralView.setUint32(0, CENTRAL_SIGNATURE, true);
      centralView.setUint16(4, (3 << 8) | 20, true);
      centralView.setUint16(6, 20, true);
      centralView.setUint16(8, FLAG_UTF8, true);
      centralView.setUint16(10, 0, true);
      centralView.setUint16(12, this.stamp.time, true);
      centralView.setUint16(14, this.stamp.date, true);
      centralView.setUint32(16, entry.crc32, true);
      centralView.setUint32(20, entry.size, true);
      centralView.setUint32(24, entry.size, true);
      centralView.setUint16(28, nameBytes.byteLength, true);
      centralView.setUint32(38, (0o100644 << 16) >>> 0, true);
      centralView.setUint32(42, entry.offset, true);
      record.set(nameBytes, 46);
      records.push(record);
      directorySize += record.byteLength;
    }
    const end = new Uint8Array(END_FIXED);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, END_SIGNATURE, true);
    endView.setUint16(8, this.entries.length, true);
    endView.setUint16(10, this.entries.length, true);
    endView.setUint32(12, directorySize, true);
    endView.setUint32(16, directoryOffset, true);
    if (directoryOffset + directorySize + END_FIXED >= U32) throw new Error(ZIP_ERROR_LIMIT);
    return [...this.parts, ...records, end];
  }
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Reader

/** Random-access bytes: a Blob in the panel, an in-memory buffer or file handle in node. */
export interface ZipSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function bytesSource(bytes: Uint8Array): ZipSource {
  return {
    size: bytes.byteLength,
    read: async (offset, length) => bytes.subarray(offset, offset + length),
  };
}

export interface ZipEntry {
  name: string;
  size: number;
  crc32: number;
  /** Absolute offset of the first data byte. */
  dataOffset: number;
  directory: boolean;
}

async function readExact(source: ZipSource, offset: number, length: number): Promise<Uint8Array> {
  if (offset < 0 || length < 0 || offset + length > source.size) throw new Error(ZIP_ERROR_INVALID);
  const bytes = await source.read(offset, length);
  if (bytes.byteLength !== length) throw new Error(ZIP_ERROR_INVALID);
  return bytes;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** Reads and validates the whole directory. Nothing outside the returned entries is trusted. */
export async function readZipDirectory(
  source: ZipSource,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<ZipEntry[]> {
  if (source.size < END_FIXED) throw new Error(ZIP_ERROR_INVALID);
  if (source.size > limits.maxTotalBytes + limits.maxDirectoryBytes + 1024)
    throw new Error(ZIP_ERROR_LIMIT);
  const tailLength = Math.min(source.size, END_FIXED + MAX_COMMENT);
  const tailOffset = source.size - tailLength;
  const tail = await readExact(source, tailOffset, tailLength);
  const tailView = view(tail);
  let endAt = -1;
  for (let index = tail.byteLength - END_FIXED; index >= 0; index -= 1) {
    if (tailView.getUint32(index, true) !== END_SIGNATURE) continue;
    // The comment must run exactly to the end of the file, so a second end record hidden
    // in a comment or trailing junk cannot make two readers disagree.
    if (index + END_FIXED + tailView.getUint16(index + 20, true) === tail.byteLength) {
      endAt = index;
      break;
    }
  }
  if (endAt < 0) throw new Error(ZIP_ERROR_INVALID);
  const endView = view(tail.subarray(endAt, endAt + END_FIXED));
  const disk = endView.getUint16(4, true);
  const directoryDisk = endView.getUint16(6, true);
  const countHere = endView.getUint16(8, true);
  const count = endView.getUint16(10, true);
  const directorySize = endView.getUint32(12, true);
  const directoryOffset = endView.getUint32(16, true);
  if (count === U16 || directorySize === U32 || directoryOffset === U32 || countHere === U16)
    throw new Error(ZIP_ERROR_UNSUPPORTED);
  if (disk !== 0 || directoryDisk !== 0 || countHere !== count)
    throw new Error(ZIP_ERROR_UNSUPPORTED);
  if (count > limits.maxEntries) throw new Error(ZIP_ERROR_LIMIT);
  if (directorySize > limits.maxDirectoryBytes) throw new Error(ZIP_ERROR_LIMIT);
  const endOffset = tailOffset + endAt;
  if (directoryOffset + directorySize !== endOffset) throw new Error(ZIP_ERROR_INVALID);

  const directory = await readExact(source, directoryOffset, directorySize);
  const directoryView = view(directory);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  const spans: Array<{ start: number; end: number }> = [];
  let total = 0;
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > directory.byteLength) throw new Error(ZIP_ERROR_INVALID);
    if (directoryView.getUint32(cursor, true) !== CENTRAL_SIGNATURE)
      throw new Error(ZIP_ERROR_INVALID);
    const flags = directoryView.getUint16(cursor + 8, true);
    const method = directoryView.getUint16(cursor + 10, true);
    const crc = directoryView.getUint32(cursor + 16, true);
    const compressed = directoryView.getUint32(cursor + 20, true);
    const size = directoryView.getUint32(cursor + 24, true);
    const nameLength = directoryView.getUint16(cursor + 28, true);
    const extraLength = directoryView.getUint16(cursor + 30, true);
    const commentLength = directoryView.getUint16(cursor + 32, true);
    const startDisk = directoryView.getUint16(cursor + 34, true);
    const attributes = directoryView.getUint32(cursor + 38, true);
    const headerOffset = directoryView.getUint32(cursor + 42, true);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > directory.byteLength) throw new Error(ZIP_ERROR_INVALID);
    if (flags & FLAG_REJECT) throw new Error(ZIP_ERROR_UNSUPPORTED);
    if (method !== 0) throw new Error(ZIP_ERROR_UNSUPPORTED);
    if (startDisk !== 0) throw new Error(ZIP_ERROR_UNSUPPORTED);
    if (compressed === U32 || size === U32 || headerOffset === U32)
      throw new Error(ZIP_ERROR_UNSUPPORTED);
    if (compressed !== size) throw new Error(ZIP_ERROR_INVALID);
    if (size > limits.maxEntryBytes) throw new Error(ZIP_ERROR_LIMIT);
    total += size;
    if (total > limits.maxTotalBytes) throw new Error(ZIP_ERROR_LIMIT);
    // A symbolic link is a name that points somewhere else: never extract one.
    if (((attributes >>> 16) & 0xf000) === 0xa000) throw new Error(ZIP_ERROR_UNSAFE);
    const nameBytes = directory.subarray(cursor + 46, cursor + 46 + nameLength);
    let name: string;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      throw new Error(ZIP_ERROR_UNSAFE);
    }
    if (!isSafeZipName(name, limits.maxNameBytes)) throw new Error(ZIP_ERROR_UNSAFE);
    const key = name.normalize("NFC").toLowerCase().replace(/\/$/, "");
    if (seen.has(key)) throw new Error(ZIP_ERROR_INVALID);
    seen.add(key);
    const directoryEntry = name.endsWith("/");
    if (directoryEntry && size !== 0) throw new Error(ZIP_ERROR_INVALID);

    const local = await readExact(source, headerOffset, 30);
    const localView = view(local);
    if (localView.getUint32(0, true) !== LOCAL_SIGNATURE) throw new Error(ZIP_ERROR_INVALID);
    const localFlags = localView.getUint16(6, true);
    if (localFlags & FLAG_REJECT) throw new Error(ZIP_ERROR_UNSUPPORTED);
    if (localView.getUint16(8, true) !== 0) throw new Error(ZIP_ERROR_UNSUPPORTED);
    const localNameLength = localView.getUint16(26, true);
    const localExtraLength = localView.getUint16(28, true);
    if (localNameLength !== nameLength) throw new Error(ZIP_ERROR_INVALID);
    const localName = await readExact(source, headerOffset + 30, localNameLength);
    if (!sameBytes(localName, nameBytes)) throw new Error(ZIP_ERROR_INVALID);
    if (!(localFlags & FLAG_DATA_DESCRIPTOR)) {
      if (
        localView.getUint32(14, true) !== crc ||
        localView.getUint32(18, true) !== size ||
        localView.getUint32(22, true) !== size
      )
        throw new Error(ZIP_ERROR_INVALID);
    }
    const dataOffset = headerOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + size;
    // Data must sit before the directory, and no two entries may share bytes.
    if (dataEnd > directoryOffset) throw new Error(ZIP_ERROR_INVALID);
    spans.push({ start: headerOffset, end: dataEnd });
    entries.push({ name, size, crc32: crc, dataOffset, directory: directoryEntry });
    cursor = next;
  }
  if (cursor !== directory.byteLength) throw new Error(ZIP_ERROR_INVALID);
  spans.sort((left, right) => left.start - right.start);
  for (let index = 1; index < spans.length; index += 1) {
    if (spans[index]!.start < spans[index - 1]!.end) throw new Error(ZIP_ERROR_INVALID);
  }
  return entries;
}

/** Streams an entry in chunks; the CRC-32 is checked after the last chunk. */
export async function* readZipEntry(
  source: ZipSource,
  entry: ZipEntry,
  chunkBytes = 768 * 1024,
): AsyncGenerator<Uint8Array, void, void> {
  let crc = 0;
  let offset = 0;
  while (offset < entry.size) {
    const length = Math.min(chunkBytes, entry.size - offset);
    const bytes = await readExact(source, entry.dataOffset + offset, length);
    crc = crc32(bytes, crc);
    offset += length;
    if (offset >= entry.size && crc !== entry.crc32) throw new Error(ZIP_ERROR_CRC);
    yield bytes;
  }
  if (entry.size === 0 && entry.crc32 !== 0) throw new Error(ZIP_ERROR_CRC);
}

/** Checks the CRC-32 of an entry without keeping its bytes. */
export async function verifyZipEntry(source: ZipSource, entry: ZipEntry): Promise<void> {
  for await (const chunk of readZipEntry(source, entry)) void chunk;
}

/** Reads a small entry fully. `maxBytes` guards memory. */
export async function readZipEntryBytes(
  source: ZipSource,
  entry: ZipEntry,
  maxBytes: number,
): Promise<Uint8Array> {
  if (entry.size > maxBytes) throw new Error(ZIP_ERROR_LIMIT);
  const parts: Uint8Array[] = [];
  for await (const chunk of readZipEntry(source, entry)) parts.push(chunk);
  return concatBytes(parts);
}
