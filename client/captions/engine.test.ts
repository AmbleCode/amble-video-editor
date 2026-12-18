import { describe, expect, test } from "vitest";
import { CAPTION_MODEL, CAPTION_RUNTIME_FILES } from "../../shared/captions";
import type { BrowserWindow } from "../dom";
import {
  captionSupport,
  createCaptionEngine,
  findShippedCaptionRuntime,
  type CaptionAssetRead,
} from "./engine";
import { planWindows, WINDOW_SECONDS } from "./cues";

// The engine with a fake runtime module: what it asks the host for, what it tells the runtime
// (no network, files from memory), progress, cancellation and cleanup. The real runtime is
// exercised in a browser separately (see the README); this checks the wiring.

function browser() {
  const revoked: string[] = [];
  const created: string[] = [];
  const window = {
    Blob,
    URL: {
      createObjectURL: () => {
        const url = `blob:fake-${created.length}`;
        created.push(url);
        return url;
      },
      revokeObjectURL: (url: string) => revoked.push(url),
    },
    atob: (value: string) => atob(value),
    btoa: (value: string) => btoa(value),
    OfflineAudioContext: class {
      state = "suspended";
    },
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }),
  } as unknown as BrowserWindow;
  return { window, revoked, created };
}

function host() {
  const reads: Array<{ kind: string; name: string; offset: number }> = [];
  const read: CaptionAssetRead = async ({ kind, name, offset, length }) => {
    reads.push({ kind, name, offset });
    // Every file is 2.5 chunks long so multi-chunk reads are exercised.
    const size = Math.floor(length * 2.5);
    const want = Math.max(0, Math.min(length, size - offset));
    return {
      data: btoa("x".repeat(Math.min(want, 64))).padEnd(0),
      offset,
      length: Math.min(want, 64),
      eof: offset + want >= size,
    };
  };
  return { read, reads };
}

function fakeRuntime(options: { fail?: boolean } = {}) {
  const calls: Array<{ windowSeconds: number }> = [];
  const env = {
    allowRemoteModels: false,
    allowLocalModels: true,
    useBrowserCache: true,
    useCustomCache: false,
    remoteHost: "https://huggingface.co/",
    customCache: null as null | { match(key: string): Promise<Response | undefined> },
    backends: {
      onnx: {
        wasm: {
          wasmPaths: "" as unknown,
          wasmBinary: undefined as ArrayBuffer | undefined,
          numThreads: 4,
        },
      },
    },
  };
  const module = {
    env,
    pipeline: async (_task: string, model: string, config: { dtype: string; device: string }) => {
      if (options.fail) throw new Error("model exploded");
      (module as { configured?: unknown }).configured = { model, config };
      return async (audio: Float32Array) => {
        calls.push({ windowSeconds: audio.length / 16_000 });
        return {
          text: "x",
          chunks: [{ timestamp: [0.5, 2] as [number, number], text: ` window ${calls.length}` }],
        };
      };
    },
  };
  return { module, env, calls };
}

describe("caption engine", () => {
  test("loads runtime and model from the host only, keeps the runtime offline and serves model files from memory", async () => {
    const { window, created } = browser();
    const { read, reads } = host();
    const runtime = fakeRuntime();
    let importedFrom = "";
    const engine = createCaptionEngine({
      browser: window,
      read,
      importModule: async (url) => {
        importedFrom = url;
        return runtime.module as never;
      },
    });
    const phases: string[] = [];
    await engine.load((progress) => phases.push(progress.phase));
    expect(engine.loaded).toBe(true);
    // Everything read came from the host, by name, in the three runtime files then the model files.
    expect([
      ...new Set(reads.filter((entry) => entry.kind === "runtime").map((entry) => entry.name)),
    ]).toEqual([...CAPTION_RUNTIME_FILES]);
    expect([
      ...new Set(reads.filter((entry) => entry.kind === "model").map((entry) => entry.name)),
    ]).toEqual(CAPTION_MODEL.files.map((file) => file.name));
    expect(phases[0]).toBe("runtime");
    expect(phases).toContain("model");
    expect(phases.at(-1)).toBe("starting");
    // The runtime module came from an object URL, and its settings forbid the network.
    expect(importedFrom).toBe(created[0]);
    expect(runtime.env.allowLocalModels).toBe(false);
    expect(runtime.env.useBrowserCache).toBe(false);
    expect(runtime.env.useCustomCache).toBe(true);
    expect(runtime.env.remoteHost).toBe("http://127.0.0.1:9/");
    expect(runtime.env.backends.onnx.wasm.numThreads).toBe(1);
    // The wasm goes over as bytes, never as an address the runtime would fetch: the desktop app's
    // content policy refuses fetching a blob: address.
    expect(runtime.env.backends.onnx.wasm.wasmPaths).toEqual({ mjs: created[1] });
    expect(runtime.env.backends.onnx.wasm.wasmBinary).toBeInstanceOf(ArrayBuffer);
    expect(runtime.env.backends.onnx.wasm.wasmBinary!.byteLength).toBeGreaterThan(0);
    expect(created).toHaveLength(2);
    expect((runtime.module as { configured?: unknown }).configured).toEqual({
      model: CAPTION_MODEL.repository,
      config: { dtype: "q8", device: "wasm" },
    });
    // The cache answers for model files by their path and for nothing else.
    const cache = runtime.env.customCache!;
    const hit = await cache.match(
      `http://127.0.0.1:9/${CAPTION_MODEL.repository}/resolve/main/onnx/encoder_model_quantized.onnx`,
    );
    expect(hit).toBeInstanceOf(Response);
    expect(
      await cache.match("http://127.0.0.1:9/other/model/resolve/main/secret.bin"),
    ).toBeUndefined();
  });

  test("in the desktop app the runtime runs from the app's own origin, and only the model comes from the host", async () => {
    const { window, created } = browser();
    const { read, reads } = host();
    const runtime = fakeRuntime();
    const shipped = "paseo://app/addon-runtime/video-editor/";
    let importedFrom = "";
    const engine = createCaptionEngine({
      browser: window,
      read,
      findShippedRuntime: async () => shipped,
      importModule: async (url) => {
        importedFrom = url;
        return runtime.module as never;
      },
    });
    await engine.load();
    expect(importedFrom).toBe(`${shipped}transformers-lyre.js`);
    expect(runtime.env.backends.onnx.wasm.wasmPaths).toEqual({
      mjs: `${shipped}ort-wasm-simd-threaded.mjs`,
      wasm: `${shipped}ort-wasm-simd-threaded.wasm`,
    });
    expect(runtime.env.backends.onnx.wasm.wasmBinary).toBeUndefined();
    expect(reads.filter((entry) => entry.kind === "runtime")).toEqual([]);
    expect(created).toEqual([]);
  });

  test("a page that refuses to run the runtime reports a code that names the app", async () => {
    const { window } = browser();
    const { read } = host();
    const engine = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => {
        throw new TypeError("Failed to fetch dynamically imported module");
      },
    });
    await expect(engine.load()).rejects.toThrow("VIDEO_EDITOR_CAPTION_RUNTIME_BLOCKED");
    expect(engine.loaded).toBe(false);
  });

  test("the app's own runtime is found only where the app answers with JavaScript", async () => {
    const answering = (type: string | null, ok = true) => {
      const asked: Array<{ url: string; method?: string }> = [];
      const window = {
        location: { href: "paseo://app/workspace/1" },
        fetch: async (url: string, init?: { method?: string }) => {
          asked.push({ url, method: init?.method });
          return { ok, headers: { get: () => type }, arrayBuffer: async () => new ArrayBuffer(0) };
        },
      } as unknown as BrowserWindow;
      return { window, asked };
    };
    const desktop = answering("text/javascript; charset=utf-8");
    expect(await findShippedCaptionRuntime(desktop.window)).toBe(
      "paseo://app/addon-runtime/video-editor/",
    );
    expect(desktop.asked).toEqual([
      { url: "paseo://app/addon-runtime/video-editor/transformers-lyre.js", method: "HEAD" },
    ]);
    // A web app answers unknown paths with its page; a missing file is not found.
    expect(await findShippedCaptionRuntime(answering("text/html").window)).toBeNull();
    expect(await findShippedCaptionRuntime(answering("text/javascript", false).window)).toBeNull();
    const failing = {
      location: { href: "http://localhost:8081/" },
      fetch: async () => {
        throw new TypeError("offline");
      },
    } as unknown as BrowserWindow;
    expect(await findShippedCaptionRuntime(failing)).toBeNull();
    expect(await findShippedCaptionRuntime({} as BrowserWindow)).toBeNull();
  });

  test("a missing model or runtime on the host fails the load with the host's code, and a second call retries", async () => {
    const { window } = browser();
    let attempts = 0;
    const engine = createCaptionEngine({
      browser: window,
      read: async () => {
        attempts += 1;
        throw new Error("VIDEO_EDITOR_CAPTION_MODEL_MISSING");
      },
      importModule: async () => fakeRuntime().module as never,
    });
    await expect(engine.load()).rejects.toThrow("VIDEO_EDITOR_CAPTION_MODEL_MISSING");
    expect(engine.loaded).toBe(false);
    await expect(engine.load()).rejects.toThrow("VIDEO_EDITOR_CAPTION_MODEL_MISSING");
    expect(attempts).toBe(2);
  });

  test("cancelling during the load stops reading and loads nothing", async () => {
    const { window } = browser();
    const { read, reads } = host();
    const controller = new AbortController();
    const engine = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => fakeRuntime().module as never,
    });
    controller.abort();
    await expect(engine.load(undefined, controller.signal)).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_CANCELLED",
    );
    expect(reads).toHaveLength(0);
    expect(engine.loaded).toBe(false);
  });

  test("recognises long audio in windows cut at pauses, offsets their times and reports progress", async () => {
    const { window } = browser();
    const { read } = host();
    const runtime = fakeRuntime();
    const engine = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => runtime.module as never,
    });
    await engine.load();
    // 70 s of audio with a pause at 27 s and another at 55 s.
    const audio = new Float32Array(70 * 16_000).fill(0.3);
    audio.fill(0, 27 * 16_000, 27.3 * 16_000);
    audio.fill(0, 55 * 16_000, 55.3 * 16_000);
    const progress: number[] = [];
    const chunks = await engine.transcribe(audio, {
      onProgress: (value) => progress.push(Math.round(value * 100)),
    });
    expect(runtime.calls.length).toBe(3);
    expect(runtime.calls.every((call) => call.windowSeconds <= WINDOW_SECONDS + 0.01)).toBe(true);
    expect(progress).toEqual([33, 67, 100]);
    // Each window's times are shifted by where it starts, so they ascend through the audio.
    const starts = chunks.map((chunk) => chunk.timestamp[0]);
    expect(starts[0]).toBeCloseTo(0.5, 5);
    expect(starts[1]).toBeGreaterThan(26);
    expect(starts[2]).toBeGreaterThan(starts[1]! + 20);
  });

  test("cancelling during recognition stops after the window in progress", async () => {
    const { window } = browser();
    const { read } = host();
    const runtime = fakeRuntime();
    const engine = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => runtime.module as never,
    });
    await engine.load();
    const controller = new AbortController();
    const audio = new Float32Array(100 * 16_000).fill(0.3);
    await expect(
      engine.transcribe(audio, { signal: controller.signal, onProgress: () => controller.abort() }),
    ).rejects.toThrow("VIDEO_EDITOR_CAPTION_CANCELLED");
    expect(runtime.calls).toHaveLength(1);
  });

  test("recognition before load and failures inside the model are coded", async () => {
    const { window } = browser();
    const { read } = host();
    const idle = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => fakeRuntime().module as never,
    });
    await expect(idle.transcribe(new Float32Array(16_000))).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_NOT_LOADED",
    );
    const broken = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => fakeRuntime({ fail: true }).module as never,
    });
    await expect(broken.load()).rejects.toThrow("model exploded");
    // Audio too short to hold speech is an empty result, not an error.
    const engine = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => fakeRuntime().module as never,
    });
    await engine.load();
    expect(await engine.transcribe(new Float32Array(100))).toEqual([]);
  });

  test("dispose releases every object URL and the model", async () => {
    const { window, created, revoked } = browser();
    const { read } = host();
    const engine = createCaptionEngine({
      browser: window,
      read,
      importModule: async () => fakeRuntime().module as never,
    });
    await engine.load();
    expect(created).toHaveLength(2);
    engine.dispose();
    expect(revoked.sort()).toEqual([...created].sort());
    expect(engine.loaded).toBe(false);
  });
});

describe("support and windows", () => {
  test("support is reported with a reason the panel can explain", () => {
    expect(captionSupport(null)).toEqual({ ok: false, reason: "VIDEO_EDITOR_CAPTION_UNSUPPORTED" });
    expect(captionSupport(browser().window)).toEqual({ ok: true });
    const noAudio = {
      ...browser().window,
      OfflineAudioContext: undefined,
    } as unknown as BrowserWindow;
    expect(captionSupport(noAudio)).toEqual({
      ok: false,
      reason: "VIDEO_EDITOR_CAPTION_UNSUPPORTED",
    });
  });

  test("windows cover the audio exactly and cut at the quietest point near the end of each", () => {
    const rate = 16_000;
    const audio = new Float32Array(65 * rate).fill(0.2);
    audio.fill(0, 26 * rate, 26.1 * rate);
    const windows = planWindows(audio, rate);
    expect(windows[0]![0]).toBe(0);
    expect(windows.at(-1)![1]).toBe(audio.length);
    for (let index = 1; index < windows.length; index += 1)
      expect(windows[index]![0]).toBe(windows[index - 1]![1]);
    expect(windows[0]![1] / rate).toBeCloseTo(26.05, 1);
    expect(windows.every(([from, to]) => (to - from) / rate <= WINDOW_SECONDS + 0.001)).toBe(true);
    expect(planWindows(new Float32Array(10 * rate), rate)).toEqual([[0, 10 * rate]]);
  });
});
