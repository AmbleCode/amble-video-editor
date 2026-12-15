import { z } from "zod";
import {
  editorDocumentSchema,
  validateEditorDocument,
  type EditorDocument,
  type VideoAsset,
} from "./editor";
import { identifier } from "./features/common";
import { migrateDocument } from "./migrations";
import {
  DEFAULT_ZIP_LIMITS,
  ZIP_ERROR_INVALID,
  ZIP_ERROR_LIMIT,
  ZIP_ERROR_UNSAFE,
  ZipWriter,
  readZipDirectory,
  readZipEntryBytes,
  verifyZipEntry,
  type ZipEntry,
  type ZipSource,
} from "./zip";

// A project package is a STORE-only ZIP: `project.json` (the document plus a media index)
// and one `media/<assetId>/<name>` entry per asset whose bytes were available.

export const PACKAGE_FORMAT = "amble-video-project";
export const PACKAGE_FORMAT_VERSION = 1;
export const PACKAGE_PROJECT_ENTRY = "project.json";
export const PACKAGE_MAX_PROJECT_JSON_BYTES = 16 * 1024 * 1024;
export const PACKAGE_MAX_BYTES = DEFAULT_ZIP_LIMITS.maxTotalBytes;
export const PACKAGE_FILE_EXTENSION = ".lyrevideo.zip";

const MEDIA_ENTRY = /^media\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9._ -]{1,140})$/;

const packageMediaSchema = z
  .strictObject({
    assetId: identifier,
    entry: z.string().min(1).max(240).nullable(),
    bytes: z
      .number()
      .int()
      .min(0)
      .max(512 * 1024 * 1024),
    crc32: z.number().int().min(0).max(0xffffffff),
  })
  .strict();
export type PackageMedia = z.infer<typeof packageMediaSchema>;

const packageProjectSchema = z
  .strictObject({
    format: z.literal(PACKAGE_FORMAT),
    formatVersion: z.literal(PACKAGE_FORMAT_VERSION),
    exportedAt: z.string().min(1).max(40),
    document: z.unknown(),
    media: z.array(packageMediaSchema).max(100),
  })
  .strict();

/** A file name that survives any file system: the same alphabet the media store accepts. */
export function packageFileName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._ -]+/g, "_")
    .replace(/^[. ]+/, "")
    .slice(-120)
    .replace(/[. ]+$/, "");
  return /^[A-Za-z0-9._ -]{1,140}$/.test(cleaned) ? cleaned : "media";
}

export function packageDownloadName(title: string): string {
  const stem = packageFileName(title).replace(/\.[A-Za-z0-9]{1,6}$/, "") || "video-project";
  return `${stem}${PACKAGE_FILE_EXTENSION}`;
}

export interface PackageMediaInput {
  asset: VideoAsset;
  /** The asset's bytes as ordered parts, or null when the original is missing. */
  parts: readonly Uint8Array[] | null;
}

export interface BuiltPackage {
  parts: Uint8Array[];
  bytes: number;
  /** Asset ids whose media was not available; they import as "missing, relink". */
  omitted: string[];
}

/** Writes a project package. Pure: the caller supplies the media bytes. */
export function buildProjectPackage(input: {
  document: EditorDocument;
  exportedAt: string;
  media: readonly PackageMediaInput[];
}): BuiltPackage {
  const writer = new ZipWriter(DEFAULT_ZIP_LIMITS, new Date(input.exportedAt));
  const index: PackageMedia[] = [];
  const omitted: string[] = [];
  for (const item of input.media) {
    if (!item.parts) {
      omitted.push(item.asset.id);
      index.push({ assetId: item.asset.id, entry: null, bytes: 0, crc32: 0 });
      continue;
    }
    const entry = writer.add(
      `media/${item.asset.id}/${packageFileName(item.asset.name)}`,
      item.parts,
    );
    index.push({
      assetId: item.asset.id,
      entry: entry.name,
      bytes: entry.size,
      crc32: entry.crc32,
    });
  }
  const json = new TextEncoder().encode(
    `${JSON.stringify(
      {
        format: PACKAGE_FORMAT,
        formatVersion: PACKAGE_FORMAT_VERSION,
        exportedAt: input.exportedAt,
        document: input.document,
        media: index,
      },
      null,
      2,
    )}\n`,
  );
  if (json.byteLength > PACKAGE_MAX_PROJECT_JSON_BYTES) throw new Error(ZIP_ERROR_LIMIT);
  writer.add(PACKAGE_PROJECT_ENTRY, [json]);
  const parts = writer.finish();
  return { parts, bytes: parts.reduce((total, part) => total + part.byteLength, 0), omitted };
}

export interface ParsedPackage {
  document: EditorDocument;
  exportedAt: string;
  media: Array<{ asset: VideoAsset; entry: ZipEntry | null; record: PackageMedia }>;
  totalMediaBytes: number;
  source: ZipSource;
}

/**
 * Reads and validates a package. Throws a VIDEO_EDITOR_PACKAGE_* code for a hostile or
 * damaged archive. Media bytes are not read here; call `verifyPackageMedia` before use.
 */
export async function parseProjectPackage(source: ZipSource): Promise<ParsedPackage> {
  const entries = await readZipDirectory(source);
  const files = entries.filter((entry) => !entry.directory);
  const projectEntry = files.find((entry) => entry.name === PACKAGE_PROJECT_ENTRY);
  if (!projectEntry) throw new Error(ZIP_ERROR_INVALID);
  const byName = new Map<string, ZipEntry>();
  for (const entry of files) {
    if (entry.name !== PACKAGE_PROJECT_ENTRY && !MEDIA_ENTRY.test(entry.name))
      throw new Error(ZIP_ERROR_UNSAFE);
    byName.set(entry.name, entry);
  }
  let parsedJson: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await readZipEntryBytes(source, projectEntry, PACKAGE_MAX_PROJECT_JSON_BYTES),
    );
    parsedJson = JSON.parse(text);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code.startsWith("VIDEO_EDITOR_PACKAGE_")) throw error;
    throw new Error(ZIP_ERROR_INVALID, { cause: error });
  }
  const project = packageProjectSchema.safeParse(parsedJson);
  if (!project.success) throw new Error(ZIP_ERROR_INVALID);
  const document = parsePackageDocument(project.data.document);
  const records = new Map<string, PackageMedia>();
  for (const record of project.data.media) {
    if (records.has(record.assetId)) throw new Error(ZIP_ERROR_INVALID);
    records.set(record.assetId, record);
  }
  const used = new Set<string>();
  let totalMediaBytes = 0;
  const media: ParsedPackage["media"] = [];
  for (const asset of document.assets) {
    const record = records.get(asset.id);
    if (!record) throw new Error(ZIP_ERROR_INVALID);
    if (record.entry === null) {
      media.push({ asset, entry: null, record });
      continue;
    }
    const match = MEDIA_ENTRY.exec(record.entry);
    const entry = byName.get(record.entry);
    if (!match || match[1] !== asset.id || !entry || used.has(record.entry))
      throw new Error(ZIP_ERROR_INVALID);
    if (entry.size !== record.bytes || entry.crc32 !== record.crc32)
      throw new Error(ZIP_ERROR_INVALID);
    used.add(record.entry);
    totalMediaBytes += entry.size;
    media.push({ asset, entry, record });
  }
  if (records.size !== document.assets.length) throw new Error(ZIP_ERROR_INVALID);
  // A media entry nothing refers to is either damage or a smuggled payload.
  for (const name of byName.keys()) {
    if (name !== PACKAGE_PROJECT_ENTRY && !used.has(name)) throw new Error(ZIP_ERROR_INVALID);
  }
  return { document, exportedAt: project.data.exportedAt, media, totalMediaBytes, source };
}

/** Migrates an older document shape and validates it against the current schema. */
export function parsePackageDocument(raw: unknown): EditorDocument {
  const migrated = migrateDocument(raw);
  const parsed = editorDocumentSchema.safeParse(migrated);
  if (!parsed.success) throw new Error(ZIP_ERROR_INVALID);
  try {
    validateEditorDocument(parsed.data);
  } catch {
    throw new Error(ZIP_ERROR_INVALID);
  }
  return parsed.data;
}

/** Streams every media entry once to check its CRC-32 before any byte is uploaded. */
export async function verifyPackageMedia(
  parsed: ParsedPackage,
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  let done = 0;
  for (const item of parsed.media) {
    if (!item.entry) continue;
    await verifyZipEntry(parsed.source, item.entry);
    done += item.entry.size;
    onProgress?.(done, parsed.totalMediaBytes);
  }
}
