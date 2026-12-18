import type { VideoAsset } from "../shared/editor";
import {
  base64ToBytes,
  bytesToBase64,
  type BrowserWindow,
  type DomBlob,
  type DomFile,
  type DomVideo,
} from "./dom";

const CHUNK_BYTES = 768 * 1024;
const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  opus: "audio/opus",
  flac: "audio/flac",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

function fileMime(file: DomFile): string {
  if (file.type) return file.type;
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

export interface MediaChunkReader {
  (input: {
    projectId: string;
    workspaceId: string;
    key: string;
    offset: number;
    length: number;
  }): Promise<{ data: string; offset: number; length: number; eof: boolean }>;
}

/**
 * The media behind each object URL createAssetUrls made. The desktop app's content policy refuses
 * fetching a `blob:` address (connect-src has no blob:), so audio decoding reads these Blobs
 * directly (see assetBlob). Players may still use the address itself: media-src allows blob:.
 * An entry lives exactly as long as its URL.
 */
const assetBlobs = new Map<string, DomBlob>();

/** The media behind a URL from createAssetUrls, or null for any other address. */
export function assetBlob(url: string): DomBlob | null {
  return assetBlobs.get(url) ?? null;
}

function revokeAssetUrl(browser: BrowserWindow, url: string): void {
  assetBlobs.delete(url);
  browser.URL.revokeObjectURL(url);
}

export interface AssetUrls {
  resolve(asset: VideoAsset): Promise<string>;
  dispose(): void;
}

export function createAssetUrls(input: {
  browser: BrowserWindow;
  scope: { projectId: string; workspaceId: string };
  read: MediaChunkReader;
}): AssetUrls {
  const cache = new Map<string, { key: string; url: string }>();
  const pending = new Map<string, Promise<string>>();
  let disposed = false;
  const load = async (asset: VideoAsset): Promise<string> => {
    if (asset.source.kind !== "store") throw new Error("VIDEO_EDITOR_MEDIA_SOURCE");
    const existing = cache.get(asset.id);
    if (existing?.key === asset.source.key) return existing.url;
    const chunks: ArrayBuffer[] = [];
    let offset = 0;
    for (;;) {
      const chunk = await input.read({
        ...input.scope,
        key: asset.source.key,
        offset,
        length: CHUNK_BYTES,
      });
      if (chunk.length > 0) {
        const bytes = base64ToBytes(chunk.data, input.browser);
        chunks.push(bytes.slice().buffer as ArrayBuffer);
      }
      offset += chunk.length;
      if (chunk.eof) break;
    }
    const blob = new input.browser.Blob(chunks, { type: asset.mime });
    if (existing) revokeAssetUrl(input.browser, existing.url);
    const url = input.browser.URL.createObjectURL(blob);
    assetBlobs.set(url, blob);
    if (disposed) {
      revokeAssetUrl(input.browser, url);
      throw new Error("VIDEO_EDITOR_MEDIA_DISPOSED");
    }
    cache.set(asset.id, { key: asset.source.key, url });
    return url;
  };
  return {
    async resolve(asset) {
      const current = pending.get(asset.id);
      if (current) return current;
      const operation = load(asset);
      pending.set(asset.id, operation);
      try {
        return await operation;
      } finally {
        if (pending.get(asset.id) === operation) pending.delete(asset.id);
      }
    },
    dispose() {
      disposed = true;
      for (const entry of cache.values()) revokeAssetUrl(input.browser, entry.url);
      cache.clear();
      pending.clear();
    },
  };
}

export interface ImportResult {
  uploadId: string;
  asset: VideoAsset;
  /** Revision of the project after this import, for the next queued file. */
  revision: number;
}

export async function uploadSelectedFile(input: {
  browser: BrowserWindow;
  file: DomFile;
  scope: { projectId: string; workspaceId: string };
  assetId?: string;
  expectedRevision: number;
  /** Skip reading metadata from the file (a fresh recording knows its own length). */
  metadata?: { duration: number | null; width: number | null; height: number | null };
  begin: (input: {
    projectId: string;
    workspaceId: string;
    name: string;
    mime: string;
    bytes: number;
    assetId?: string;
  }) => Promise<{ uploadId: string; offset: number }>;
  append: (input: {
    projectId: string;
    workspaceId: string;
    uploadId: string;
    data: string;
  }) => Promise<{ received: number }>;
  finish: (input: {
    projectId: string;
    workspaceId: string;
    uploadId: string;
    expectedRevision: number;
    mime?: string;
    duration?: number | null;
    width?: number | null;
    height?: number | null;
  }) => Promise<{ snapshot: { document: { revision: number } }; asset: VideoAsset }>;
  cancel: (input: {
    projectId: string;
    workspaceId: string;
    uploadId: string;
  }) => Promise<{ cancelled: boolean }>;
  onProgress?: (progress: number) => void;
}): Promise<ImportResult> {
  if (input.file.size < 1 || input.file.size > 512 * 1024 * 1024)
    throw new Error("VIDEO_EDITOR_IMPORT_LIMIT");
  const mime = fileMime(input.file);
  const metadata =
    input.metadata ??
    (await inspectFile(input.browser, input.file, mime).catch(() => ({
      duration: null,
      width: null,
      height: null,
    })));
  if (metadata.duration !== null && metadata.duration > 3_600)
    throw new Error("VIDEO_EDITOR_DURATION_LIMIT");
  const begun = await input.begin({
    ...input.scope,
    name: input.file.name,
    mime,
    bytes: input.file.size,
    ...(input.assetId ? { assetId: input.assetId } : {}),
  });
  try {
    let offset = begun.offset;
    while (offset < input.file.size) {
      const end = Math.min(input.file.size, offset + CHUNK_BYTES);
      const bytes = new Uint8Array(await input.file.slice(offset, end).arrayBuffer());
      await input.append({
        ...input.scope,
        uploadId: begun.uploadId,
        data: bytesToBase64(bytes, input.browser),
      });
      offset = end;
      input.onProgress?.(offset / input.file.size);
    }
    const { asset, snapshot } = await input.finish({
      ...input.scope,
      uploadId: begun.uploadId,
      expectedRevision: input.expectedRevision,
      mime,
      ...metadata,
    });
    return { uploadId: begun.uploadId, asset, revision: snapshot.document.revision };
  } catch (error) {
    await input.cancel({ ...input.scope, uploadId: begun.uploadId }).catch(() => undefined);
    throw error;
  }
}

async function inspectFile(
  browser: BrowserWindow,
  file: DomFile,
  mime: string,
): Promise<{ duration: number | null; width: number | null; height: number | null }> {
  const url = browser.URL.createObjectURL(file);
  if (mime.startsWith("image/")) {
    try {
      const image = new browser.Image();
      image.src = url;
      await new Promise<void>((resolve, reject) => {
        image.addEventListener("load", () => resolve());
        image.addEventListener("error", () => reject(new Error("VIDEO_EDITOR_MEDIA_FAILED")));
      });
      return { duration: null, width: image.naturalWidth, height: image.naturalHeight };
    } finally {
      browser.URL.revokeObjectURL(url);
    }
  }
  try {
    return await probeMediaElement(browser, url);
  } finally {
    browser.URL.revokeObjectURL(url);
  }
}

/** Reads length and size from a playable URL through a media element's metadata. */
export async function probeMediaElement(
  browser: BrowserWindow,
  url: string,
): Promise<{ duration: number | null; width: number | null; height: number | null }> {
  const video = browser.document.createElement("video");
  try {
    video.preload = "metadata";
    video.src = url;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("VIDEO_EDITOR_MEDIA_TIMEOUT")), 8_000);
      video.addEventListener("loadedmetadata", () => {
        clearTimeout(timer);
        resolve();
      });
      video.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("VIDEO_EDITOR_MEDIA_FAILED"));
      });
    });
    return {
      duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null,
      width: video.videoWidth || null,
      height: video.videoHeight || null,
    };
  } finally {
    video.remove();
  }
}

/**
 * The real length of a stored asset whose length was never recorded (the workspace import
 * path runs on the server, which has no media probe). Null when it cannot be read; callers
 * must not substitute a default.
 */
export async function probeAssetDuration(
  browser: BrowserWindow,
  assetUrls: AssetUrls,
  asset: VideoAsset,
): Promise<number | null> {
  if (asset.duration !== null) return asset.duration;
  return (await probeAssetMetadata(browser, assetUrls, asset))?.duration ?? null;
}

/** Measured length and size of a stored asset; null when it cannot be read. */
export async function probeAssetMetadata(
  browser: BrowserWindow,
  assetUrls: AssetUrls,
  asset: VideoAsset,
): Promise<{ duration: number | null; width: number | null; height: number | null } | null> {
  if (asset.kind === "image") return null;
  try {
    return await probeMediaElement(browser, await assetUrls.resolve(asset));
  } catch {
    return null;
  }
}

export async function uploadExportBlob(input: {
  browser: BrowserWindow;
  blob: DomBlob;
  name: string;
  mime: string;
  duration: number;
  scope: { projectId: string; workspaceId: string };
  jobId: string;
  rendererId: string;
  begin: (input: {
    projectId: string;
    workspaceId: string;
    jobId: string;
    rendererId: string;
    name: string;
    mime: string;
    bytes: number;
    duration: number;
  }) => Promise<{ uploadId: string }>;
  append: (input: {
    projectId: string;
    workspaceId: string;
    uploadId: string;
    data: string;
  }) => Promise<{ received: number }>;
  finish: (input: {
    projectId: string;
    workspaceId: string;
    uploadId: string;
    rendererId: string;
  }) => Promise<unknown>;
  cancel?: (input: {
    projectId: string;
    workspaceId: string;
    uploadId: string;
  }) => Promise<unknown>;
  onProgress?: (progress: number) => void;
}): Promise<void> {
  const { uploadId } = await input.begin({
    ...input.scope,
    jobId: input.jobId,
    rendererId: input.rendererId,
    name: input.name,
    mime: input.mime,
    bytes: input.blob.size,
    duration: input.duration,
  });
  try {
    let offset = 0;
    while (offset < input.blob.size) {
      const end = Math.min(input.blob.size, offset + CHUNK_BYTES);
      const bytes = new Uint8Array(await input.blob.slice(offset, end).arrayBuffer());
      await input.append({
        ...input.scope,
        uploadId,
        data: bytesToBase64(bytes, input.browser),
      });
      offset = end;
      input.onProgress?.(offset / input.blob.size);
    }
    await input.finish({
      ...input.scope,
      uploadId,
      rendererId: input.rendererId,
    });
  } catch (error) {
    await input.cancel?.({ ...input.scope, uploadId }).catch(() => undefined);
    throw error;
  }
}

export function pickFile(browser: BrowserWindow, accept: string): Promise<DomFile | null> {
  return new Promise((resolve) => {
    const input = browser.document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = false;
    browser.document.body.appendChild(input);
    input.addEventListener("change", () => {
      const file = input.files?.item(0) ?? null;
      input.remove();
      resolve(file);
    });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve(null);
    });
    input.click();
  });
}

/** Like `pickFile`, but the user may choose several files at once (stream F: import queue). */
export function pickFiles(browser: BrowserWindow, accept: string): Promise<DomFile[]> {
  return new Promise((resolve) => {
    const input = browser.document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = true;
    browser.document.body.appendChild(input);
    input.addEventListener("change", () => {
      const files: DomFile[] = [];
      for (let index = 0; input.files && index < input.files.length; index += 1) {
        const file = input.files.item(index);
        if (file) files.push(file);
      }
      input.remove();
      resolve(files);
    });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve([]);
    });
    input.click();
  });
}

/** Wraps a blob so the upload path (which wants a file) can send it. */
export function blobAsFile(blob: DomBlob, name: string, type: string): DomFile {
  return {
    name,
    type,
    size: blob.size,
    arrayBuffer: () => blob.arrayBuffer(),
    slice: (start, end) => blobAsFile(blob.slice(start, end), name, type),
  };
}

/** True for a file the editor can import, judged by type or extension (drops carry no filter). */
export function looksImportable(file: DomFile): boolean {
  const mime = file.type;
  if (mime.startsWith("video/") || mime.startsWith("audio/") || mime.startsWith("image/"))
    return true;
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  return extension in MIME_BY_EXTENSION;
}

export function pickSave(browser: BrowserWindow, blob: DomBlob, name: string): void {
  const anchor = browser.document.createElement("a");
  anchor.href = browser.URL.createObjectURL(blob);
  anchor.download = name;
  anchor.click();
  anchor.remove();
  setTimeout(() => browser.URL.revokeObjectURL(anchor.href), 30_000);
}

export function blobFromBytes(browser: BrowserWindow, bytes: Uint8Array, type: string): DomBlob {
  return new browser.Blob([bytes.slice().buffer as ArrayBuffer], { type });
}

export type { DomVideo };
