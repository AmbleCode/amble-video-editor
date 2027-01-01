import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  CAPTION_MODEL,
  CAPTION_RUNTIME_FILES,
  captionInstallName,
  type CaptionModelFile,
  type CaptionModelState,
} from "../shared/captions";
import type { CaptionStatus } from "../shared/actions/captions";

// The optional speech model on disk, and the shipped runtime files, for local auto-captions.
//
// Download: only with consent (the RPC refuses anything else), only from the one pinned
// host/repository/revision, each file checked against its pinned size and SHA-256 before it
// is moved into place, so a file that exists in the model folder is a verified one. A
// failed or cancelled download leaves no partial file; verified files are kept so a retry
// continues. Nothing is fetched unless `start()` is called.

export interface CaptionStoreManifest {
  id: string;
  title: string;
  repository: string;
  revision: string;
  host: string;
  licence: string;
  language: string;
  files: readonly CaptionModelFile[];
}

export interface CaptionStoreOptions {
  dataDirectory: string;
  /** Where the package was installed from (holds vendor/). Undefined on older hosts. */
  pluginDirectory?: string | undefined;
  fetch?: typeof fetch;
  manifest?: CaptionStoreManifest;
}

const failCode = (code: string): never => {
  throw new Error(code);
};

export class CaptionModelStore {
  private readonly manifest: CaptionStoreManifest;
  private readonly fetchImpl: typeof fetch;
  private readonly directory: string;
  private state: CaptionModelState;
  private controller: AbortController | null = null;
  private running: Promise<void> | null = null;
  private runtimeChecked: { ok: boolean; reason: string | null } | null = null;

  /** Resolves when the model files that arrived with the add-on are in place. */
  private readonly adopted: Promise<void>;

  constructor(private readonly options: CaptionStoreOptions) {
    this.manifest = options.manifest ?? CAPTION_MODEL;
    this.fetchImpl = options.fetch ?? fetch;
    this.directory = path.join(
      options.dataDirectory,
      "captions",
      this.manifest.id,
      this.manifest.revision,
    );
    this.state = {
      status: "missing",
      bytesDone: 0,
      bytesTotal: this.total(),
      file: null,
      error: null,
    };
    this.adopted = this.adopt().catch(() => undefined);
  }

  /**
   * Moves the model Amble downloaded with the add-on into the model folder, each file only after
   * its size and SHA-256 match the pin. Anything missing or different is left for `start()`.
   */
  private async adopt(): Promise<void> {
    const source = this.options.pluginDirectory;
    if (!source) return;
    let complete = true;
    for (const file of this.manifest.files) {
      const target = this.filePath(file.name);
      if (await this.hasFile(target, file.bytes)) continue;
      const arrived = path.join(source, "installed-files", captionInstallName(file.name));
      if (!(await this.hasFile(arrived, file.bytes)) || (await sha256(arrived)) !== file.sha256) {
        complete = false;
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      await rename(arrived, target).catch(() => copyFile(arrived, target));
    }
    if (complete) await this.writeMarker();
  }

  private async writeMarker(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await writeFile(
      path.join(this.directory, "ready.json"),
      JSON.stringify({ revision: this.manifest.revision, at: new Date().toISOString() }),
    );
  }

  private total(): number {
    return this.manifest.files.reduce((sum, file) => sum + file.bytes, 0);
  }

  private filePath(name: string): string {
    return path.join(this.directory, ...name.split("/"));
  }

  /** Verified files already in place (existence implies verification, see the header). */
  private async present(): Promise<number> {
    let bytes = 0;
    for (const file of this.manifest.files) {
      try {
        const info = await stat(this.filePath(file.name));
        if (info.isFile() && info.size === file.bytes) bytes += file.bytes;
      } catch {
        // not there yet
      }
    }
    return bytes;
  }

  private async runtime(): Promise<{ ok: boolean; reason: string | null }> {
    if (this.runtimeChecked) return this.runtimeChecked;
    const directory = this.options.pluginDirectory;
    let result: { ok: boolean; reason: string | null };
    if (!directory) result = { ok: false, reason: "VIDEO_EDITOR_CAPTION_HOST_OLD" };
    else {
      try {
        const provenance = JSON.parse(
          await readFile(path.join(directory, "vendor", "PROVENANCE.json"), "utf8"),
        ) as { files?: Record<string, { bytes: number; sha256: string }> };
        let ok = true;
        for (const name of CAPTION_RUNTIME_FILES) {
          const expected = provenance.files?.[name];
          const file = path.join(directory, "vendor", name);
          if (
            !expected ||
            (await stat(file)).size !== expected.bytes ||
            (await sha256(file)) !== expected.sha256
          ) {
            ok = false;
            break;
          }
        }
        result = ok ? { ok, reason: null } : { ok, reason: "VIDEO_EDITOR_CAPTION_RUNTIME_DAMAGED" };
      } catch {
        result = { ok: false, reason: "VIDEO_EDITOR_CAPTION_RUNTIME_MISSING" };
      }
    }
    this.runtimeChecked = result;
    return result;
  }

  async status(): Promise<CaptionStatus> {
    await this.adopted;
    if (this.state.status !== "downloading") {
      const bytes = await this.present();
      const ready = bytes === this.total() && (await this.marker());
      if (ready)
        this.state = {
          status: "ready",
          bytesDone: bytes,
          bytesTotal: bytes,
          file: null,
          error: null,
        };
      else if (this.state.status === "ready")
        this.state = {
          status: "missing",
          bytesDone: bytes,
          bytesTotal: this.total(),
          file: null,
          error: null,
        };
      else if (this.state.status !== "failed")
        this.state = { ...this.state, bytesDone: bytes, bytesTotal: this.total() };
    }
    const runtime = await this.runtime();
    return {
      model: {
        id: this.manifest.id,
        title: this.manifest.title,
        repository: this.manifest.repository,
        revision: this.manifest.revision,
        host: this.manifest.host,
        licence: this.manifest.licence,
        language: this.manifest.language,
        bytes: this.total(),
      },
      state: { ...this.state },
      runtime: runtime.ok ? "ready" : "unavailable",
      runtimeReason: runtime.reason,
    };
  }

  private async marker(): Promise<boolean> {
    try {
      const text = await readFile(path.join(this.directory, "ready.json"), "utf8");
      return (JSON.parse(text) as { revision?: string }).revision === this.manifest.revision;
    } catch {
      return false;
    }
  }

  /** Begins the download and returns at once; poll `status()` for progress. */
  async start(): Promise<CaptionStatus> {
    if (this.state.status === "downloading") return this.status();
    if ((await this.status()).state.status === "ready") return this.status();
    this.controller = new AbortController();
    const done = await this.present();
    this.state = {
      status: "downloading",
      bytesDone: done,
      bytesTotal: this.total(),
      file: null,
      error: null,
    };
    this.running = this.download(this.controller.signal).finally(() => {
      this.controller = null;
      this.running = null;
    });
    return this.status();
  }

  /** Resolves when the running download (if any) has finished. For tests and shutdown. */
  async settled(): Promise<void> {
    await this.running;
  }

  private async download(signal: AbortSignal): Promise<void> {
    try {
      await mkdir(this.directory, { recursive: true });
      let finished = 0;
      for (const file of this.manifest.files) {
        const target = this.filePath(file.name);
        if (await this.hasFile(target, file.bytes)) {
          finished += file.bytes;
          this.state = { ...this.state, bytesDone: finished };
          continue;
        }
        this.state = { ...this.state, file: file.name, bytesDone: finished };
        await mkdir(path.dirname(target), { recursive: true });
        await this.fetchFile(file, target, signal, (loaded) => {
          this.state = { ...this.state, bytesDone: finished + loaded };
        });
        finished += file.bytes;
      }
      await this.writeMarker();
      this.state = {
        status: "ready",
        bytesDone: finished,
        bytesTotal: finished,
        file: null,
        error: null,
      };
    } catch (error) {
      const cancelled = signal.aborted;
      const code = cancelled
        ? "VIDEO_EDITOR_CAPTION_CANCELLED"
        : error instanceof Error && /^VIDEO_EDITOR_CAPTION_[A-Z_]+$/.test(error.message)
          ? error.message
          : "VIDEO_EDITOR_CAPTION_DOWNLOAD";
      const bytes = await this.present();
      this.state = cancelled
        ? { status: "missing", bytesDone: bytes, bytesTotal: this.total(), file: null, error: null }
        : { status: "failed", bytesDone: bytes, bytesTotal: this.total(), file: null, error: code };
    }
  }

  private async hasFile(target: string, bytes: number): Promise<boolean> {
    try {
      const info = await stat(target);
      return info.isFile() && info.size === bytes;
    } catch {
      return false;
    }
  }

  private async fetchFile(
    file: CaptionModelFile,
    target: string,
    signal: AbortSignal,
    progress: (loaded: number) => void,
  ): Promise<void> {
    const url = `${this.manifest.host}/${this.manifest.repository}/resolve/${this.manifest.revision}/${file.name}`;
    const part = `${target}.part`;
    try {
      const response = await this.fetchImpl(url, { signal, redirect: "follow" });
      const body = response.ok ? response.body : null;
      if (!body) return failCode("VIDEO_EDITOR_CAPTION_DOWNLOAD");
      const hash = createHash("sha256");
      let loaded = 0;
      const reader = body.getReader();
      const sink = createWriteStream(part);
      const chunks = (async function* () {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          hash.update(value);
          loaded += value.length;
          if (loaded > file.bytes) failCode("VIDEO_EDITOR_CAPTION_CHECKSUM");
          progress(loaded);
          yield value;
        }
      })();
      await pipeline(chunks, sink, { signal });
      if (loaded !== file.bytes || hash.digest("hex") !== file.sha256)
        failCode("VIDEO_EDITOR_CAPTION_CHECKSUM");
      await rename(part, target);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
  }

  async cancel(): Promise<CaptionStatus> {
    this.controller?.abort();
    await this.running;
    return this.status();
  }

  /** Removes the downloaded model. A running download is cancelled first. */
  async delete(): Promise<CaptionStatus> {
    await this.adopted;
    await this.cancel();
    await rm(path.join(this.options.dataDirectory, "captions", this.manifest.id), {
      recursive: true,
      force: true,
    });
    this.state = {
      status: "missing",
      bytesDone: 0,
      bytesTotal: this.total(),
      file: null,
      error: null,
    };
    return this.status();
  }

  /** A bounded base64 slice of a model file (once ready) or a shipped runtime file. */
  async readChunk(
    kind: "model" | "runtime",
    name: string,
    offset: number,
    length: number,
  ): Promise<{ data: string; offset: number; length: number; eof: boolean }> {
    let file: string;
    if (kind === "model") {
      if (!this.manifest.files.some((candidate) => candidate.name === name))
        failCode("VIDEO_EDITOR_CAPTION_ASSET");
      if ((await this.status()).state.status !== "ready")
        failCode("VIDEO_EDITOR_CAPTION_MODEL_MISSING");
      file = this.filePath(name);
    } else {
      if (!(CAPTION_RUNTIME_FILES as readonly string[]).includes(name))
        failCode("VIDEO_EDITOR_CAPTION_ASSET");
      const runtime = await this.runtime();
      if (!runtime.ok) failCode(runtime.reason ?? "VIDEO_EDITOR_CAPTION_RUNTIME_MISSING");
      file = path.join(this.options.pluginDirectory!, "vendor", name);
    }
    const handle = await open(file, "r");
    try {
      const size = (await handle.stat()).size;
      const want = Math.max(0, Math.min(length, size - offset));
      const buffer = Buffer.alloc(want);
      if (want > 0) await handle.read(buffer, 0, want, offset);
      return { data: buffer.toString("base64"), offset, length: want, eof: offset + want >= size };
    } finally {
      await handle.close();
    }
  }
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}
