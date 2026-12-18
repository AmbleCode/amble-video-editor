// The local recognition engine for auto-captions.
//
// The model files the person downloaded come from the host through `read` (bounded chunks), are
// held in memory and are given to the runtime through a custom cache. The runtime files (this
// package's vendor folder) are loaded as code. The desktop app serves them from its own origin
// (/addon-runtime/video-editor/, checked against PROVENANCE.json), because its content policy
// does not run code from blob: addresses. Elsewhere, such as a browser, they come from the host
// through `read` and run from object URLs. The runtime is told its "remote" host is a dead address, so a file it cannot find
// fails locally instead of reaching the network, and the audio is only ever passed to the
// model in this process. Dispose revokes everything.

import {
  CAPTION_MODEL,
  CAPTION_RUNTIME_FILES,
  CAPTION_SAMPLE_RATE,
  type CaptionRuntimeFile,
} from "../../shared/captions";
import { base64ToBytes, type BrowserWindow } from "../dom";
import { planWindows, type SpeechChunk } from "./cues";

export type CaptionAssetRead = (input: {
  kind: "model" | "runtime";
  name: string;
  offset: number;
  length: number;
}) => Promise<{ data: string; offset: number; length: number; eof: boolean }>;

const CHUNK_BYTES = 1024 * 1024;

/** The slice of the transformers.js module surface this file uses. */
interface TransformersModule {
  env: {
    allowRemoteModels: boolean;
    allowLocalModels: boolean;
    useBrowserCache: boolean;
    useCustomCache: boolean;
    remoteHost: string;
    customCache: unknown;
    backends: {
      onnx: {
        wasm: { wasmPaths: unknown; wasmBinary?: ArrayBuffer; numThreads: number; proxy?: boolean };
      };
    };
  };
  pipeline(
    task: string,
    model: string,
    options: { dtype: string; device: string },
  ): Promise<Recogniser>;
}
type Recogniser = (
  audio: Float32Array,
  options: Record<string, unknown>,
) => Promise<{ text: string; chunks?: SpeechChunk[] }> & { dispose?: never };

export interface CaptionEngineProgress {
  phase: "runtime" | "model" | "starting";
  /** 0 to 1 within the phase. */
  fraction: number;
}

export interface CaptionEngine {
  load(onProgress?: (progress: CaptionEngineProgress) => void, signal?: AbortSignal): Promise<void>;
  /** Recognises 16 kHz mono audio. `onProgress` is an estimate from the chunks finished. */
  transcribe(
    audio: Float32Array,
    options?: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
  ): Promise<SpeechChunk[]>;
  readonly loaded: boolean;
  dispose(): void;
}

/** Support the engine needs from the browser, or the reason it cannot run. */
export function captionSupport(
  browser: BrowserWindow | null,
): { ok: true } | { ok: false; reason: string } {
  if (!browser) return { ok: false, reason: "VIDEO_EDITOR_CAPTION_UNSUPPORTED" };
  const scope = globalThis as { WebAssembly?: unknown };
  if (!scope.WebAssembly) return { ok: false, reason: "VIDEO_EDITOR_CAPTION_UNSUPPORTED" };
  if (!browser.OfflineAudioContext || !browser.fetch)
    return { ok: false, reason: "VIDEO_EDITOR_CAPTION_UNSUPPORTED" };
  return { ok: true };
}

async function readAll(
  read: CaptionAssetRead,
  kind: "model" | "runtime",
  name: string,
  browser: BrowserWindow,
  onBytes: (count: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (;;) {
    if (signal?.aborted) throw new Error("VIDEO_EDITOR_CAPTION_CANCELLED");
    const chunk = await read({ kind, name, offset, length: CHUNK_BYTES });
    if (chunk.length > 0) parts.push(base64ToBytes(chunk.data, browser));
    offset += chunk.length;
    onBytes(chunk.length);
    if (chunk.eof || chunk.length === 0) break;
  }
  const out = new Uint8Array(offset);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Where the desktop app serves this package's runtime files from its own origin. */
export const SHIPPED_CAPTION_RUNTIME_PATH = "/addon-runtime/video-editor/";

/**
 * The address of the runtime files the app serves from its own origin, or null where it does not
 * (a browser, the development server). Only a JavaScript answer counts: a web app answers unknown
 * paths with its HTML page.
 */
export async function findShippedCaptionRuntime(
  browser: BrowserWindow,
  path: string = SHIPPED_CAPTION_RUNTIME_PATH,
): Promise<string | null> {
  const href = browser.location?.href;
  if (!href || !browser.fetch) return null;
  try {
    const base = new URL(path, href).href;
    const probe = await browser.fetch(`${base}transformers-lyre.js`, { method: "HEAD" });
    const type = probe.headers?.get("content-type") ?? "";
    return probe.ok && type.includes("javascript") ? base : null;
  } catch {
    return null;
  }
}

export function createCaptionEngine(input: {
  browser: BrowserWindow;
  read: CaptionAssetRead;
  /** Loads the runtime module from an object URL. Injected so tests need no real runtime. */
  importModule?: (url: string) => Promise<TransformersModule>;
  /** Finds the runtime the app serves from its own origin. Injected so tests can point elsewhere. */
  findShippedRuntime?: (browser: BrowserWindow) => Promise<string | null>;
}): CaptionEngine {
  const { browser, read } = input;
  const importModule =
    input.importModule ??
    ((url: string) =>
      import(/* @vite-ignore */ /* webpackIgnore: true */ url) as Promise<TransformersModule>);
  const findShippedRuntime = input.findShippedRuntime ?? findShippedCaptionRuntime;
  const urls: string[] = [];
  let recogniser: Recogniser | null = null;
  let loading: Promise<void> | null = null;
  const blobUrl = (bytes: Uint8Array, type: string) => {
    const blob = new browser.Blob([bytes.slice().buffer as ArrayBuffer], { type });
    const url = browser.URL.createObjectURL(blob);
    urls.push(url);
    return url;
  };

  const loadRuntimeFiles = async (
    onProgress: ((progress: CaptionEngineProgress) => void) | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{
    moduleUrl: string;
    wasmPaths: { mjs: string; wasm?: string };
    wasmBinary?: ArrayBuffer;
  }> => {
    const shipped = await findShippedRuntime(browser);
    if (signal?.aborted) throw new Error("VIDEO_EDITOR_CAPTION_CANCELLED");
    if (shipped) {
      onProgress?.({ phase: "runtime", fraction: 1 });
      return {
        moduleUrl: `${shipped}transformers-lyre.js`,
        // The app's own origin: the runtime may fetch the wasm from there (connect-src 'self').
        wasmPaths: {
          mjs: `${shipped}ort-wasm-simd-threaded.mjs`,
          wasm: `${shipped}ort-wasm-simd-threaded.wasm`,
        },
      };
    }
    const runtimeBytes = new Map<CaptionRuntimeFile, Uint8Array>();
    let done = 0;
    const runtimeTotal = 15_500_000;
    for (const name of CAPTION_RUNTIME_FILES) {
      runtimeBytes.set(
        name,
        await readAll(
          read,
          "runtime",
          name,
          browser,
          (count) => {
            done += count;
            onProgress?.({ phase: "runtime", fraction: Math.min(1, done / runtimeTotal) });
          },
          signal,
        ),
      );
    }
    return {
      moduleUrl: blobUrl(runtimeBytes.get("transformers-lyre.js")!, "text/javascript"),
      wasmPaths: {
        mjs: blobUrl(runtimeBytes.get("ort-wasm-simd-threaded.mjs")!, "text/javascript"),
      },
      // The wasm is handed over as bytes. Given an address, the runtime would fetch it, and the
      // desktop app's content policy refuses fetching a blob: address (connect-src has no blob:).
      wasmBinary: runtimeBytes.get("ort-wasm-simd-threaded.wasm")!.slice().buffer as ArrayBuffer,
    };
  };

  const doLoad = async (
    onProgress: ((progress: CaptionEngineProgress) => void) | undefined,
    signal: AbortSignal | undefined,
  ) => {
    // Runtime files first (they ship with the package), then the downloaded model.
    const runtime = await loadRuntimeFiles(onProgress, signal);

    const modelFiles = new Map<string, Uint8Array>();
    let modelDone = 0;
    const modelTotal = CAPTION_MODEL.files.reduce((sum, file) => sum + file.bytes, 0);
    for (const file of CAPTION_MODEL.files) {
      modelFiles.set(
        file.name,
        await readAll(
          read,
          "model",
          file.name,
          browser,
          (count) => {
            modelDone += count;
            onProgress?.({ phase: "model", fraction: Math.min(1, modelDone / modelTotal) });
          },
          signal,
        ),
      );
    }
    if (signal?.aborted) throw new Error("VIDEO_EDITOR_CAPTION_CANCELLED");

    onProgress?.({ phase: "starting", fraction: 0 });
    let transformers: TransformersModule;
    try {
      transformers = await importModule(runtime.moduleUrl);
    } catch {
      // The page refused to run the runtime: a desktop app too old to serve it from its own origin.
      throw new Error("VIDEO_EDITOR_CAPTION_RUNTIME_BLOCKED");
    }
    const { env } = transformers;
    // Nothing is fetched: files come from the in-memory model below. The "remote" host is a
    // dead address so that a file the cache lacks fails here instead of using the network.
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.remoteHost = "http://127.0.0.1:9/";
    env.useBrowserCache = false;
    env.useCustomCache = true;
    env.customCache = {
      match: async (key: string) => {
        const name = CAPTION_MODEL.files.find((file) => key.endsWith(`/${file.name}`))?.name;
        const bytes = name ? modelFiles.get(name) : undefined;
        return bytes
          ? new Response(new browser.Blob([bytes.slice().buffer as ArrayBuffer]) as never)
          : undefined;
      },
      put: async () => undefined,
    };
    env.backends.onnx.wasm.wasmPaths = runtime.wasmPaths;
    if (runtime.wasmBinary) env.backends.onnx.wasm.wasmBinary = runtime.wasmBinary;
    // Threads need cross-origin isolation, which the host page does not promise.
    env.backends.onnx.wasm.numThreads = 1;
    recogniser = await transformers.pipeline(
      "automatic-speech-recognition",
      CAPTION_MODEL.repository,
      {
        dtype: "q8",
        device: "wasm",
      },
    );
  };

  return {
    get loaded() {
      return recogniser !== null;
    },
    load(onProgress, signal) {
      if (recogniser) return Promise.resolve();
      loading ??= doLoad(onProgress, signal).finally(() => {
        loading = null;
      });
      return loading;
    },
    async transcribe(audio, options = {}) {
      if (!recogniser) throw new Error("VIDEO_EDITOR_CAPTION_NOT_LOADED");
      if (audio.length < CAPTION_SAMPLE_RATE * 0.3) return [];
      // Long audio goes through in windows cut at pauses (planWindows), so progress is real
      // and cancelling takes effect between windows.
      const windows = planWindows(audio, CAPTION_SAMPLE_RATE);
      const chunks: SpeechChunk[] = [];
      try {
        for (const [index, [from, to]] of windows.entries()) {
          if (options.signal?.aborted) throw new Error("VIDEO_EDITOR_CAPTION_CANCELLED");
          if (to - from < CAPTION_SAMPLE_RATE * 0.3) continue;
          const offset = from / CAPTION_SAMPLE_RATE;
          const result = await recogniser(audio.slice(from, to), { return_timestamps: true });
          for (const chunk of result.chunks ?? []) {
            chunks.push({
              timestamp: [
                chunk.timestamp[0] + offset,
                chunk.timestamp[1] === null ? null : chunk.timestamp[1] + offset,
              ],
              text: chunk.text,
            });
          }
          options.onProgress?.((index + 1) / windows.length);
        }
        if (options.signal?.aborted) throw new Error("VIDEO_EDITOR_CAPTION_CANCELLED");
        return chunks;
      } catch (error) {
        if (options.signal?.aborted)
          throw new Error("VIDEO_EDITOR_CAPTION_CANCELLED", { cause: error });
        throw error instanceof Error && /VIDEO_EDITOR_CAPTION_[A-Z_]+/.test(error.message)
          ? error
          : new Error("VIDEO_EDITOR_CAPTION_FAILED");
      }
    },
    dispose() {
      recogniser = null;
      for (const url of urls.splice(0)) browser.URL.revokeObjectURL(url);
    },
  };
}
