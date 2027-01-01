import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CAPTION_RUNTIME_FILES, captionInstallName } from "../shared/captions";
import { startCaptionModelDownload } from "../shared/actions";
import { CaptionModelStore, type CaptionStoreManifest } from "./captions-store";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const payload = (seed: number, size: number) =>
  Uint8Array.from({ length: size }, (_, index) => (index * 7 + seed) % 251);
const FILES = [
  { name: "config.json", bytes: payload(1, 300) },
  { name: "onnx/encoder.onnx", bytes: payload(2, 5000) },
  { name: "onnx/decoder.onnx", bytes: payload(3, 9000) },
];
const manifest: CaptionStoreManifest = {
  id: "test-model",
  title: "Test",
  repository: "owner/test-model",
  revision: "rev123",
  host: "https://models.example",
  licence: "Apache-2.0",
  language: "English",
  files: FILES.map((file) => ({
    name: file.name,
    bytes: file.bytes.length,
    sha256: sha(file.bytes),
  })),
};

interface Fake {
  calls: string[];
  fetch: typeof fetch;
  /** Names that should serve damaged bytes or an error status. */
  corrupt: Set<string>;
  fail: Set<string>;
  /** Names whose body never finishes until the request is aborted. */
  hang: Set<string>;
}

function fake(): Fake {
  const state: Fake = {
    calls: [],
    corrupt: new Set(),
    fail: new Set(),
    hang: new Set(),
    fetch: (async (input: unknown, init?: { signal?: AbortSignal }) => {
      const url = String(input);
      state.calls.push(url);
      const name = url.split("/resolve/rev123/")[1]!;
      if (state.fail.has(name)) return new Response("nope", { status: 503 });
      const file = FILES.find((candidate) => candidate.name === name)!;
      let bytes = file.bytes;
      if (state.corrupt.has(name))
        bytes = Uint8Array.from(file.bytes, (value, index) => (index === 10 ? value ^ 1 : value));
      if (state.hang.has(name)) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, 50));
            init?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
          },
        });
        return new Response(body as never);
      }
      // Two chunks, so progress is reported part-way through a file.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, Math.floor(bytes.length / 2)));
          controller.enqueue(bytes.slice(Math.floor(bytes.length / 2)));
          controller.close();
        },
      });
      return new Response(body as never);
    }) as typeof fetch,
  };
  return state;
}

async function make(options: { plugin?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-captions-"));
  roots.push(root);
  const net = fake();
  let pluginDirectory: string | undefined;
  if (options.plugin) {
    pluginDirectory = path.join(root, "plugin");
    await mkdir(path.join(pluginDirectory, "vendor"), { recursive: true });
    const files: Record<string, { bytes: number; sha256: string }> = {};
    for (const [index, name] of CAPTION_RUNTIME_FILES.entries()) {
      const bytes = payload(10 + index, 400 + index);
      await writeFile(path.join(pluginDirectory, "vendor", name), bytes);
      files[name] = { bytes: bytes.length, sha256: sha(bytes) };
    }
    await writeFile(
      path.join(pluginDirectory, "vendor", "PROVENANCE.json"),
      JSON.stringify({ files }),
    );
  }
  const store = new CaptionModelStore({
    dataDirectory: path.join(root, "data"),
    pluginDirectory,
    fetch: net.fetch,
    manifest,
  });
  return { store, net, root, pluginDirectory };
}

describe("caption model download", () => {
  test("nothing is fetched until a download is started, and the status says what is missing", async () => {
    const { store, net } = await make();
    const status = await store.status();
    expect(status.state).toMatchObject({
      status: "missing",
      bytesDone: 0,
      bytesTotal: 14_300,
      error: null,
    });
    expect(status.model).toMatchObject({
      licence: "Apache-2.0",
      host: "https://models.example",
      revision: "rev123",
      bytes: 14_300,
    });
    expect(net.calls).toEqual([]);
  });

  test("the RPC refuses anything but explicit consent", () => {
    const scope = { projectId: "p", workspaceId: "w" };
    expect(startCaptionModelDownload.input.safeParse({ ...scope, consent: true }).success).toBe(
      true,
    );
    for (const consent of [false, undefined, "yes", 1, null])
      expect(startCaptionModelDownload.input.safeParse({ ...scope, consent }).success).toBe(false);
  });

  test("downloads from the pinned revision, reports progress, verifies and becomes ready", async () => {
    const { store, net } = await make();
    const first = await store.start();
    expect(first.state.status).toBe("downloading");
    await store.settled();
    expect(net.calls).toEqual(
      FILES.map((file) => `https://models.example/owner/test-model/resolve/rev123/${file.name}`),
    );
    const status = await store.status();
    expect(status.state).toMatchObject({
      status: "ready",
      bytesDone: 14_300,
      bytesTotal: 14_300,
      error: null,
    });
    // Ready means the verified bytes are what can be read back.
    const chunk = await store.readChunk("model", "onnx/encoder.onnx", 0, 1000);
    expect(chunk.length).toBe(1000);
    expect(Buffer.from(chunk.data, "base64")).toEqual(Buffer.from(FILES[1]!.bytes.slice(0, 1000)));
    expect(chunk.eof).toBe(false);
    const last = await store.readChunk("model", "onnx/encoder.onnx", 4500, 1000);
    expect(last).toMatchObject({ length: 500, eof: true });
    // A second start is a no-op.
    await store.start();
    await store.settled();
    expect(net.calls).toHaveLength(3);
  });

  test("progress is visible while a file is part-way and names the file", async () => {
    const { store, net } = await make();
    net.hang.add("onnx/encoder.onnx");
    await store.start();
    // Wait until the download reaches the held file, however busy the machine is.
    await vi.waitFor(async () => {
      expect((await store.status()).state.file).toBe("onnx/encoder.onnx");
    }, { timeout: 10_000 });
    const mid = await store.status();
    expect(mid.state.status).toBe("downloading");
    expect(mid.state.file).toBe("onnx/encoder.onnx");
    expect(mid.state.bytesDone).toBeGreaterThanOrEqual(300 + 50);
    expect(mid.state.bytesDone).toBeLessThan(14_300);
    await store.cancel();
  });

  test("a damaged download is rejected, leaves no partial or bad file, and a retry keeps the good ones", async () => {
    const { store, net, root } = await make();
    net.corrupt.add("onnx/decoder.onnx");
    await store.start();
    await store.settled();
    let status = await store.status();
    expect(status.state).toMatchObject({
      status: "failed",
      error: "VIDEO_EDITOR_CAPTION_CHECKSUM",
    });
    expect(status.state.bytesDone).toBe(5300); // the two verified files are kept
    const onnx = await readdir(path.join(root, "data", "captions", "test-model", "rev123", "onnx"));
    expect(onnx).toEqual(["encoder.onnx"]);
    await expect(store.readChunk("model", "config.json", 0, 10)).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_MODEL_MISSING",
    );

    net.corrupt.clear();
    net.calls.length = 0;
    await store.start();
    await store.settled();
    status = await store.status();
    expect(status.state.status).toBe("ready");
    expect(net.calls).toEqual([
      "https://models.example/owner/test-model/resolve/rev123/onnx/decoder.onnx",
    ]);
  });

  test("an HTTP error is a download failure with a code, not a hang", async () => {
    const { store, net } = await make();
    net.fail.add("config.json");
    await store.start();
    await store.settled();
    expect((await store.status()).state).toMatchObject({
      status: "failed",
      error: "VIDEO_EDITOR_CAPTION_DOWNLOAD",
    });
  });

  test("cancel stops the download, leaves nothing half-written and the model missing (not failed)", async () => {
    const { store, net, root } = await make();
    net.hang.add("onnx/decoder.onnx");
    await store.start();
    await vi.waitFor(async () => {
      expect((await store.status()).state.file).toBe("onnx/decoder.onnx");
    }, { timeout: 10_000 });
    const status = await store.cancel();
    expect(status.state).toMatchObject({ status: "missing", error: null });
    const onnx = await readdir(path.join(root, "data", "captions", "test-model", "rev123", "onnx"));
    expect(onnx.every((name) => !name.endsWith(".part"))).toBe(true);
    // And it can simply be started again.
    net.hang.clear();
    await store.start();
    await store.settled();
    expect((await store.status()).state.status).toBe("ready");
  });

  test("delete removes the model, after which reading it is refused", async () => {
    const { store } = await make();
    await store.start();
    await store.settled();
    const status = await store.delete();
    expect(status.state).toMatchObject({ status: "missing", bytesDone: 0 });
    await expect(store.readChunk("model", "config.json", 0, 10)).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_MODEL_MISSING",
    );
  });

  test("a model another run left half-finished is not reported ready", async () => {
    const { store, root } = await make();
    const dir = path.join(root, "data", "captions", "test-model", "rev123");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "config.json"), FILES[0]!.bytes);
    const status = await store.status();
    expect(status.state.status).toBe("missing");
    expect(status.state.bytesDone).toBe(300);
  });
});

describe("what can be read", () => {
  test("only listed model files, never a path outside them", async () => {
    const { store } = await make();
    await store.start();
    await store.settled();
    for (const name of [
      "../ready.json",
      "../../x",
      "config.json/../../ready.json",
      "unlisted.bin",
      "/etc/passwd",
      "ready.json",
    ])
      await expect(store.readChunk("model", name, 0, 10)).rejects.toThrow(
        "VIDEO_EDITOR_CAPTION_ASSET",
      );
  });

  test("runtime files come from the package vendor folder and are checked against its provenance", async () => {
    const { store, pluginDirectory } = await make({ plugin: true });
    const status = await store.status();
    expect(status).toMatchObject({ runtime: "ready", runtimeReason: null });
    const chunk = await store.readChunk("runtime", "ort-wasm-simd-threaded.wasm", 0, 100);
    expect(chunk.length).toBe(100);
    await expect(store.readChunk("runtime", "PROVENANCE.json", 0, 10)).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_ASSET",
    );
    await expect(store.readChunk("runtime", "../index.server.ts", 0, 10)).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_ASSET",
    );

    // A damaged runtime file is reported, not served.
    const damaged = await make({ plugin: true });
    await writeFile(
      path.join(damaged.pluginDirectory!, "vendor", "transformers-lyre.js"),
      payload(99, 401),
    );
    const report = await damaged.store.status();
    expect(report).toMatchObject({
      runtime: "unavailable",
      runtimeReason: "VIDEO_EDITOR_CAPTION_RUNTIME_DAMAGED",
    });
    await expect(damaged.store.readChunk("runtime", "transformers-lyre.js", 0, 10)).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_RUNTIME_DAMAGED",
    );
    expect(pluginDirectory).toBeDefined();
  });

  test("an older host that does not say where the package is cannot run captions, and says why", async () => {
    const { store } = await make();
    expect(await store.status()).toMatchObject({
      runtime: "unavailable",
      runtimeReason: "VIDEO_EDITOR_CAPTION_HOST_OLD",
    });
    await expect(store.readChunk("runtime", "transformers-lyre.js", 0, 10)).rejects.toThrow(
      "VIDEO_EDITOR_CAPTION_HOST_OLD",
    );
  });
});

describe("the model that arrives with the add-on", () => {
  async function arrive(damaged?: string) {
    const root = await mkdtemp(path.join(os.tmpdir(), "amble-captions-arrived-"));
    roots.push(root);
    const pluginDirectory = path.join(root, "plugin");
    await mkdir(path.join(pluginDirectory, "installed-files"), { recursive: true });
    for (const file of FILES) {
      const name = captionInstallName(file.name);
      const bytes = name === damaged ? new Uint8Array(file.bytes.length) : file.bytes;
      await writeFile(path.join(pluginDirectory, "installed-files", name), bytes);
    }
    const net = fake();
    const store = new CaptionModelStore({
      dataDirectory: path.join(root, "data"),
      pluginDirectory,
      manifest,
      fetch: net.fetch,
    });
    return { store, net };
  }

  test("is ready without a download", async () => {
    const { store, net } = await arrive();
    expect((await store.status()).state.status).toBe("ready");
    expect(net.calls).toEqual([]);
  });

  test("is not used when a file differs from its pin; only that file is fetched", async () => {
    const { store, net } = await arrive("whisper-encoder.onnx");
    expect((await store.status()).state.status).toBe("missing");
    await store.start();
    await store.settled();
    expect((await store.status()).state.status).toBe("ready");
    expect(net.calls).toEqual(["https://models.example/owner/test-model/resolve/rev123/onnx/encoder.onnx"]);
  });
});
