import { randomUUID } from "node:crypto";
import { appendFile, mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export interface MediaStoreDependencies {
  root: string;
  now?: () => number;
  id?: () => string;
  maxAssetBytes?: number;
  maxExportBytes?: number;
}

interface PendingUpload {
  id: string;
  scopeKey: string;
  targetKey: string;
  temporary: string;
  expected: number;
  received: number;
  expiresAt: number;
}

const SAFE_NAME = /^[A-Za-z0-9._ -]{1,140}$/;
const RESERVED_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const KEY = /^(assets|exports)\/[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9._ -]{1,140}$/;

export class MediaStore {
  readonly root: string;
  private readonly now: () => number;
  private readonly id: () => string;
  private readonly maxAssetBytes: number;
  private readonly maxExportBytes: number;
  private readonly pending = new Map<string, PendingUpload>();
  /** Keys finished since this process started, by the scope that sent them. */
  private readonly finished = new Map<string, string>();
  private disposed = false;

  constructor(dependencies: MediaStoreDependencies) {
    this.root = path.join(dependencies.root, "media");
    this.now = dependencies.now ?? Date.now;
    this.id = dependencies.id ?? randomUUID;
    this.maxAssetBytes = dependencies.maxAssetBytes ?? 512 * 1024 * 1024;
    this.maxExportBytes = dependencies.maxExportBytes ?? 1024 * 1024 * 1024;
  }

  static safeName(name: string): string {
    const base = path.basename(name.replace(/\\/g, "/"));
    const normalized = base
      .normalize("NFKD")
      .replace(/[^A-Za-z0-9._ -]+/g, "_")
      .replace(/^[. ]+/, "")
      .slice(-120)
      .replace(/[. ]+$/, "");
    // Windows treats device names (CON.mp4, NUL, COM1...) as devices, not files.
    const safe = RESERVED_DEVICE.test(normalized) ? `_${normalized}` : normalized;
    return SAFE_NAME.test(safe) ? safe : "media";
  }

  private target(key: string): string {
    if (!KEY.test(key)) throw new Error("VIDEO_EDITOR_MEDIA_KEY");
    const target = path.resolve(this.root, ...key.split("/"));
    const root = path.resolve(this.root) + path.sep;
    if (!target.startsWith(root)) throw new Error("VIDEO_EDITOR_MEDIA_KEY");
    return target;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, upload] of this.pending) {
      if (upload.expiresAt <= now) {
        this.pending.delete(id);
        void rm(upload.temporary, { force: true });
      }
    }
  }

  private async begin(input: {
    scopeKey: string;
    key: string;
    bytes: number;
    maximum: number;
  }): Promise<{ uploadId: string; offset: number }> {
    this.sweep();
    if (this.disposed) throw new Error("VIDEO_EDITOR_DISABLED");
    if (!Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > input.maximum)
      throw new Error("VIDEO_EDITOR_IMPORT_LIMIT");
    if (this.pending.size >= 4) throw new Error("VIDEO_EDITOR_IMPORT_BUSY");
    this.target(input.key);
    const uploadId = this.id();
    const directory = path.join(this.root, ".uploads");
    await mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `${uploadId}.part`);
    await writeFile(temporary, Buffer.alloc(0), { flag: "wx" });
    this.pending.set(uploadId, {
      id: uploadId,
      scopeKey: input.scopeKey,
      targetKey: input.key,
      temporary,
      expected: input.bytes,
      received: 0,
      expiresAt: this.now() + 10 * 60_000,
    });
    return { uploadId, offset: 0 };
  }

  async beginAsset(input: {
    scopeKey: string;
    assetId: string;
    name: string;
    bytes: number;
  }): Promise<{ uploadId: string; offset: number; key: string }> {
    const name = MediaStore.safeName(input.name);
    const key = `assets/${input.assetId}/${name}`;
    const result = await this.begin({
      scopeKey: input.scopeKey,
      key,
      bytes: input.bytes,
      maximum: this.maxAssetBytes,
    });
    return { ...result, key };
  }

  async beginRelink(input: {
    scopeKey: string;
    key: string;
    name: string;
    bytes: number;
  }): Promise<{ uploadId: string; offset: number; key: string }> {
    this.target(input.key);
    const result = await this.begin({
      scopeKey: input.scopeKey,
      key: input.key,
      bytes: input.bytes,
      maximum: this.maxAssetBytes,
    });
    return { ...result, key: input.key };
  }

  async beginExport(input: {
    scopeKey: string;
    jobId: string;
    name: string;
    bytes: number;
  }): Promise<{ uploadId: string; offset: number; key: string }> {
    const name = MediaStore.safeName(input.name);
    const key = `exports/${input.jobId}/${name}`;
    const result = await this.begin({
      scopeKey: input.scopeKey,
      key,
      bytes: input.bytes,
      maximum: this.maxExportBytes,
    });
    return { ...result, key };
  }

  async append(input: { scopeKey: string; uploadId: string; data: string }): Promise<number> {
    this.sweep();
    const upload = this.pending.get(input.uploadId);
    if (!upload || upload.scopeKey !== input.scopeKey)
      throw new Error("VIDEO_EDITOR_IMPORT_EXPIRED");
    if (this.disposed) throw new Error("VIDEO_EDITOR_DISABLED");
    const bytes = Buffer.from(input.data, "base64");
    if (bytes.byteLength === 0 || bytes.byteLength > 1024 * 1024)
      throw new Error("VIDEO_EDITOR_IMPORT_CHUNK");
    if (upload.received + bytes.byteLength > upload.expected)
      throw new Error("VIDEO_EDITOR_IMPORT_LIMIT");
    await appendFile(upload.temporary, bytes);
    upload.received += bytes.byteLength;
    upload.expiresAt = this.now() + 10 * 60_000;
    return upload.received;
  }

  async finish(input: {
    scopeKey: string;
    uploadId: string;
  }): Promise<{ key: string; bytes: number }> {
    const upload = this.pending.get(input.uploadId);
    if (!upload || upload.scopeKey !== input.scopeKey)
      throw new Error("VIDEO_EDITOR_IMPORT_EXPIRED");
    if (this.disposed) throw new Error("VIDEO_EDITOR_DISABLED");
    const details = await stat(upload.temporary);
    if (details.size !== upload.expected || upload.received !== upload.expected) {
      await this.cancel(input);
      throw new Error("VIDEO_EDITOR_IMPORT_INCOMPLETE");
    }
    const target = this.target(upload.targetKey);
    await mkdir(path.dirname(target), { recursive: true });
    await rm(target, { force: true });
    await rename(upload.temporary, target);
    this.pending.delete(upload.id);
    this.finished.set(upload.targetKey, input.scopeKey);
    return { key: upload.targetKey, bytes: upload.expected };
  }

  async cancel(input: { scopeKey: string; uploadId: string }): Promise<boolean> {
    const upload = this.pending.get(input.uploadId);
    if (!upload || upload.scopeKey !== input.scopeKey) return false;
    this.pending.delete(input.uploadId);
    await rm(upload.temporary, { force: true });
    return true;
  }

  uploadedBy(scopeKey: string, key: string): boolean {
    return this.finished.get(key) === scopeKey;
  }

  async size(key: string): Promise<number> {
    return (await stat(this.target(key))).size;
  }

  async has(key: string): Promise<boolean> {
    try {
      return (await stat(this.target(key))).isFile();
    } catch {
      return false;
    }
  }

  async write(key: string, bytes: Uint8Array): Promise<void> {
    if (this.disposed) throw new Error("VIDEO_EDITOR_DISABLED");
    const target = this.target(key);
    if (bytes.byteLength > this.maxAssetBytes) throw new Error("VIDEO_EDITOR_IMPORT_LIMIT");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }

  async readChunk(
    key: string,
    offset: number,
    length: number,
  ): Promise<{ data: string; offset: number; length: number; eof: boolean }> {
    if (this.disposed) throw new Error("VIDEO_EDITOR_DISABLED");
    const target = this.target(key);
    const file = await open(target, "r");
    try {
      const details = await file.stat();
      if (offset > details.size) throw new Error("VIDEO_EDITOR_MEDIA_RANGE");
      const clamped = Math.min(length, details.size - offset);
      const buffer = Buffer.alloc(clamped);
      const result = clamped === 0 ? { bytesRead: 0 } : await file.read(buffer, 0, clamped, offset);
      return {
        data: buffer.subarray(0, result.bytesRead).toString("base64"),
        offset,
        length: result.bytesRead,
        eof: offset + result.bytesRead >= details.size,
      };
    } finally {
      await file.close();
    }
  }

  async remove(key: string): Promise<void> {
    await rm(this.target(key), { force: true });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const uploads = [...this.pending.values()];
    this.pending.clear();
    await Promise.all(uploads.map((upload) => rm(upload.temporary, { force: true })));
  }
}
