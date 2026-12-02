// Reads MP4 files back for tests: an independent box parser that returns the sample tables,
// so a test can check the structure and that every entry points at the right bytes.
// Test-only (excluded from the package by the *.test-support.ts rule in package.json).

export interface Box {
  type: string;
  start: number;
  size: number;
  body: number;
  end: number;
}

export function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function boxes(bytes: Uint8Array, from = 0, to = bytes.length): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: Box[] = [];
  let position = from;
  while (position < to) {
    const size = view.getUint32(position);
    const type = String.fromCharCode(...bytes.subarray(position + 4, position + 8));
    if (size < 8 || position + size > to) throw new Error(`bad box ${type} at ${position}`);
    found.push({ type, start: position, size, body: position + 8, end: position + size });
    position += size;
  }
  return found;
}

export const child = (bytes: Uint8Array, parent: Box, type: string, skip = 0): Box | undefined =>
  boxes(bytes, parent.body + skip, parent.end).find((candidate) => candidate.type === type);

export interface ParsedTrack {
  handler: string;
  timescale: number;
  duration: number;
  sizes: number[];
  deltas: number[];
  syncs: number[] | null;
  /** Absolute byte offset of every sample, from stsc + stco. */
  offsets: number[];
  entry: Box;
}

export function parseTracks(bytes: Uint8Array): {
  tracks: ParsedTrack[];
  top: Box[];
  movieTimescale: number;
  movieDuration: number;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = boxes(bytes);
  const moov = top.find((candidate) => candidate.type === "moov")!;
  const mvhd = child(bytes, moov, "mvhd")!;
  const tracks: ParsedTrack[] = boxes(bytes, moov.body, moov.end)
    .filter((candidate) => candidate.type === "trak")
    .map((trak) => {
      const mdia = child(bytes, trak, "mdia")!;
      const mdhd = child(bytes, mdia, "mdhd")!;
      const hdlr = child(bytes, mdia, "hdlr")!;
      const minf = child(bytes, mdia, "minf")!;
      const stbl = child(bytes, minf, "stbl")!;
      const table = (type: string) => child(bytes, stbl, type);
      const stsz = table("stsz")!;
      const count = view.getUint32(stsz.body + 8);
      const sizes = Array.from({ length: count }, (_, index) =>
        view.getUint32(stsz.body + 12 + index * 4),
      );
      const stts = table("stts")!;
      const deltas: number[] = [];
      for (let entry = 0; entry < view.getUint32(stts.body + 4); entry += 1) {
        const runCount = view.getUint32(stts.body + 8 + entry * 8);
        const delta = view.getUint32(stts.body + 12 + entry * 8);
        for (let index = 0; index < runCount; index += 1) deltas.push(delta);
      }
      const stss = table("stss");
      const syncs = stss
        ? Array.from({ length: view.getUint32(stss.body + 4) }, (_, index) =>
            view.getUint32(stss.body + 8 + index * 4),
          )
        : null;
      const stsc = table("stsc")!;
      const runs = Array.from({ length: view.getUint32(stsc.body + 4) }, (_, index) => ({
        first: view.getUint32(stsc.body + 8 + index * 12),
        per: view.getUint32(stsc.body + 12 + index * 12),
      }));
      const stco = table("stco")!;
      const chunkOffsets = Array.from({ length: view.getUint32(stco.body + 4) }, (_, index) =>
        view.getUint32(stco.body + 8 + index * 4),
      );
      const offsets: number[] = [];
      let sample = 0;
      chunkOffsets.forEach((chunkOffset, chunkIndex) => {
        const run = runs.toReversed().find((candidate) => candidate.first <= chunkIndex + 1)!;
        let at = chunkOffset;
        for (let index = 0; index < run.per; index += 1) {
          offsets.push(at);
          at += sizes[sample++]!;
        }
      });
      const stsd = table("stsd")!;
      return {
        handler: String.fromCharCode(...bytes.subarray(hdlr.body + 8, hdlr.body + 12)),
        timescale: view.getUint32(mdhd.body + 12),
        duration: view.getUint32(mdhd.body + 16),
        sizes,
        deltas,
        syncs,
        offsets,
        entry: boxes(bytes, stsd.body + 8, stsd.end)[0]!,
      };
    });
  return {
    tracks,
    top,
    movieTimescale: view.getUint32(mvhd.body + 12),
    movieDuration: view.getUint32(mvhd.body + 16),
  };
}
