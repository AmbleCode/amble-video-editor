import type { VideoAsset } from "../../shared/editor";

export type BinKindFilter = "all" | VideoAsset["kind"];
export type BinSort = "newest" | "oldest" | "name" | "length" | "size";

export const BIN_SORTS: ReadonlyArray<{ id: BinSort; label: string }> = [
  { id: "newest", label: "Newest" },
  { id: "name", label: "Name" },
  { id: "length", label: "Length" },
  { id: "size", label: "Size" },
];

export const BIN_KINDS: ReadonlyArray<{ id: BinKindFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Audio" },
  { id: "image", label: "Image" },
];

/** Filters by kind and a case-insensitive name search, then sorts. Import order is array order. */
export function visibleAssets(
  assets: readonly VideoAsset[],
  options: { query: string; kind: BinKindFilter; sort: BinSort },
): VideoAsset[] {
  const query = options.query.trim().toLowerCase();
  const indexed = assets.map((asset, index) => ({ asset, index }));
  const matched = indexed.filter(
    ({ asset }) =>
      (options.kind === "all" || asset.kind === options.kind) &&
      (query === "" || asset.name.toLowerCase().includes(query)),
  );
  type Entry = (typeof matched)[number];
  const compare: Record<BinSort, (a: Entry, b: Entry) => number> = {
    newest: (a, b) => b.index - a.index,
    oldest: (a, b) => a.index - b.index,
    name: (a, b) =>
      a.asset.name.localeCompare(b.asset.name, undefined, { numeric: true, sensitivity: "base" }),
    length: (a, b) => (b.asset.duration ?? -1) - (a.asset.duration ?? -1) || a.index - b.index,
    size: (a, b) => b.asset.bytes - a.asset.bytes || a.index - b.index,
  };
  return matched.sort(compare[options.sort]).map((entry) => entry.asset);
}

export function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

/** m:ss for a badge; empty when the length is unknown. */
export function lengthBadge(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "";
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
