import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { MediaStore } from "./media-store";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function make(options: { now?: () => number; maxAssetBytes?: number; maxExportBytes?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-media-store-"));
  roots.push(root);
  let next = 0;
  return { root, store: new MediaStore({ root, id: () => `u${(next += 1)}`, ...options }) };
}
const b64 = (bytes: number[] | Uint8Array) => Buffer.from(bytes).toString("base64");
const scopeKey = "s1";

async function send(store: MediaStore, name: string, bytes: Uint8Array, scope = scopeKey) {
  const begun = await store.beginAsset({ scopeKey: scope, assetId: "asset1", name, bytes: bytes.length });
  await store.append({ scopeKey: scope, uploadId: begun.uploadId, data: b64(bytes) });
  return store.finish({ scopeKey: scope, uploadId: begun.uploadId });
}

describe("MediaStore.safeName", () => {
  test("unusual input always ends as a safe portable name", () => {
    for (const name of ["", " ", "a/b/c.mp4", "C:\\x\\y.mov", "naïve café.mp4", "x".repeat(300) + ".mp4", "a\u0000b", "..", "COM1.txt", "lpt9", "résumé"]) {
      const safe = MediaStore.safeName(name);
      expect(safe, name).toMatch(/^[A-Za-z0-9._ -]{1,140}$/);
      expect(safe).not.toMatch(/^[. ]|[. ]$/);
      expect(safe).not.toMatch(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i);
    }
    expect(MediaStore.safeName("x".repeat(300) + ".mp4").endsWith(".mp4")).toBe(true);
  });
});

describe("MediaStore uploads", () => {
  test("a finished upload lands at assets/<id>/<name> and is attributed to its scope", async () => {
    const { store } = await make();
    const done = await send(store, "my clip.mp4", new Uint8Array([1, 2, 3]));
    expect(done).toEqual({ key: "assets/asset1/my clip.mp4", bytes: 3 });
    expect(await store.has(done.key)).toBe(true);
    expect(await store.size(done.key)).toBe(3);
    expect(store.uploadedBy(scopeKey, done.key)).toBe(true);
    expect(store.uploadedBy("other", done.key)).toBe(false);
    expect(store.uploadedBy(scopeKey, "assets/asset1/none.mp4")).toBe(false);
  });

  test("exports go under exports/<job>/", async () => {
    const { store } = await make();
    const begun = await store.beginExport({ scopeKey, jobId: "job1", name: "out.mp4", bytes: 1 });
    expect(begun.key).toBe("exports/job1/out.mp4");
  });

  test("sizes outside 1..maximum are refused before anything is written", async () => {
    const { store, root } = await make({ maxAssetBytes: 10, maxExportBytes: 20 });
    for (const bytes of [0, -1, 1.5, 11, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
      await expect(store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes }), String(bytes)).rejects.toThrow("VIDEO_EDITOR_IMPORT_LIMIT");
    await expect(store.beginExport({ scopeKey, jobId: "j", name: "a.mp4", bytes: 20 })).resolves.toBeDefined();
    await expect(store.beginExport({ scopeKey, jobId: "j", name: "a.mp4", bytes: 21 })).rejects.toThrow("VIDEO_EDITOR_IMPORT_LIMIT");
    expect(await readdir(path.join(root, "media", ".uploads"))).toHaveLength(1);
  });

  test("at most four uploads run at once", async () => {
    const { store } = await make();
    for (let index = 0; index < 4; index += 1)
      await store.beginAsset({ scopeKey, assetId: `a${index}`, name: "a.mp4", bytes: 1 });
    await expect(store.beginAsset({ scopeKey, assetId: "a5", name: "a.mp4", bytes: 1 })).rejects.toThrow("VIDEO_EDITOR_IMPORT_BUSY");
  });

  test("append checks the owner, the chunk size and the announced total", async () => {
    const { store } = await make();
    const { uploadId } = await store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes: 4 });
    await expect(store.append({ scopeKey: "other", uploadId, data: b64([1]) })).rejects.toThrow("VIDEO_EDITOR_IMPORT_EXPIRED");
    await expect(store.append({ scopeKey, uploadId: "ghost", data: b64([1]) })).rejects.toThrow("VIDEO_EDITOR_IMPORT_EXPIRED");
    await expect(store.append({ scopeKey, uploadId, data: "" })).rejects.toThrow("VIDEO_EDITOR_IMPORT_CHUNK");
    await expect(store.append({ scopeKey, uploadId, data: b64([1, 2, 3, 4, 5]) })).rejects.toThrow("VIDEO_EDITOR_IMPORT_LIMIT");
    expect(await store.append({ scopeKey, uploadId, data: b64([1, 2]) })).toBe(2);
    expect(await store.append({ scopeKey, uploadId, data: b64([3, 4]) })).toBe(4);
    await expect(store.append({ scopeKey, uploadId, data: b64([5]) })).rejects.toThrow("VIDEO_EDITOR_IMPORT_LIMIT");
  });

  test("a chunk over 1 MiB is refused", async () => {
    const { store } = await make();
    const { uploadId } = await store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes: 3 * 1024 * 1024 });
    await expect(store.append({ scopeKey, uploadId, data: b64(new Uint8Array(1024 * 1024 + 1)) })).rejects.toThrow("VIDEO_EDITOR_IMPORT_CHUNK");
    expect(await store.append({ scopeKey, uploadId, data: b64(new Uint8Array(1024 * 1024)) })).toBe(1024 * 1024);
  });

  test("finishing early cancels the upload and leaves no file behind", async () => {
    const { store, root } = await make();
    const { uploadId } = await store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes: 4 });
    await store.append({ scopeKey, uploadId, data: b64([1, 2]) });
    await expect(store.finish({ scopeKey, uploadId })).rejects.toThrow("VIDEO_EDITOR_IMPORT_INCOMPLETE");
    await expect(store.finish({ scopeKey, uploadId })).rejects.toThrow("VIDEO_EDITOR_IMPORT_EXPIRED");
    expect(await readdir(path.join(root, "media", ".uploads"))).toEqual([]);
    expect(await store.has("assets/a/a.mp4")).toBe(false);
  });

  test("another scope can neither finish nor cancel an upload", async () => {
    const { store } = await make();
    const { uploadId } = await store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes: 1 });
    await expect(store.finish({ scopeKey: "other", uploadId })).rejects.toThrow("VIDEO_EDITOR_IMPORT_EXPIRED");
    expect(await store.cancel({ scopeKey: "other", uploadId })).toBe(false);
    expect(await store.cancel({ scopeKey, uploadId })).toBe(true);
    expect(await store.cancel({ scopeKey, uploadId })).toBe(false);
  });

  test("uploads expire after ten idle minutes and activity extends them", async () => {
    let now = 1_000;
    const { store, root } = await make({ now: () => now });
    const first = await store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes: 2 });
    now += 9 * 60_000;
    await store.append({ scopeKey, uploadId: first.uploadId, data: b64([1]) });
    now += 9 * 60_000;
    await store.append({ scopeKey, uploadId: first.uploadId, data: b64([2]) });
    expect((await store.finish({ scopeKey, uploadId: first.uploadId })).bytes).toBe(2);
    const second = await store.beginAsset({ scopeKey, assetId: "b", name: "b.mp4", bytes: 1 });
    now += 10 * 60_000;
    await expect(store.append({ scopeKey, uploadId: second.uploadId, data: b64([1]) })).rejects.toThrow("VIDEO_EDITOR_IMPORT_EXPIRED");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await readdir(path.join(root, "media", ".uploads"))).toEqual([]);
  });

  test("relinking replaces the bytes under the same key", async () => {
    const { store } = await make();
    const done = await send(store, "a.mp4", new Uint8Array([1, 2, 3]));
    const relink = await store.beginRelink({ scopeKey, key: done.key, name: "a.mp4", bytes: 2 });
    expect(relink.key).toBe(done.key);
    await store.append({ scopeKey, uploadId: relink.uploadId, data: b64([9, 8]) });
    await store.finish({ scopeKey, uploadId: relink.uploadId });
    expect(await store.size(done.key)).toBe(2);
  });

  test("dispose removes partial files and disables the store", async () => {
    const { store, root } = await make();
    const { uploadId } = await store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes: 2 });
    await store.dispose();
    expect(await readdir(path.join(root, "media", ".uploads"))).toEqual([]);
    await expect(store.append({ scopeKey, uploadId, data: b64([1]) })).rejects.toThrow("VIDEO_EDITOR_IMPORT_EXPIRED");
    await expect(store.beginAsset({ scopeKey, assetId: "a", name: "a.mp4", bytes: 1 })).rejects.toThrow("VIDEO_EDITOR_DISABLED");
    await expect(store.write("assets/a/a.mp4", new Uint8Array([1]))).rejects.toThrow("VIDEO_EDITOR_DISABLED");
    await expect(store.readChunk("assets/a/a.mp4", 0, 1)).rejects.toThrow("VIDEO_EDITOR_DISABLED");
  });
});

describe("MediaStore keys and reads", () => {
  test("only well-formed keys are accepted, and nothing resolves outside the store", async () => {
    const { store, root } = await make();
    for (const key of ["", "assets", "assets/a", "other/a/b.mp4", "assets/../x/b.mp4", "assets/a/../../b", "/assets/a/b.mp4", "assets/a/b.mp4/", "assets\\a\\b.mp4", "assets/a b/c.mp4", `assets/${"a".repeat(81)}/b.mp4`]) {
      await expect(store.size(key), key).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
      expect(await store.has(key), key).toBe(false);
      await expect(store.write(key, new Uint8Array([1])), key).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
      await expect(store.readChunk(key, 0, 1), key).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
    }
    await expect(stat(path.join(root, "x"))).rejects.toThrow();
  });

  test("a key whose last segment is '..' never reaches a directory outside the store", async () => {
    const { store, root } = await make();
    await store.write("assets/a/ok.bin", new Uint8Array([1]));
    expect(await store.has("assets/a/..")).toBe(false);
    await expect(store.write("assets/a/..", new Uint8Array([1]))).rejects.toThrow();
    // The sibling data is intact and the store root still holds only its own folders.
    expect(await store.has("assets/a/ok.bin")).toBe(true);
    expect((await readdir(path.join(root, "media"))).sort()).toEqual(["assets"]);
  });

  test("write enforces the asset cap and readChunk returns slices with an eof flag", async () => {
    const { store } = await make({ maxAssetBytes: 8 });
    await expect(store.write("assets/a/big.bin", new Uint8Array(9))).rejects.toThrow("VIDEO_EDITOR_IMPORT_LIMIT");
    await store.write("assets/a/ten.bin", new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
    const first = await store.readChunk("assets/a/ten.bin", 0, 5);
    expect(first).toMatchObject({ offset: 0, length: 5, eof: false });
    expect([...Buffer.from(first.data, "base64")]).toEqual([0, 1, 2, 3, 4]);
    const last = await store.readChunk("assets/a/ten.bin", 5, 100);
    expect(last).toMatchObject({ offset: 5, length: 3, eof: true });
    const at = await store.readChunk("assets/a/ten.bin", 8, 10);
    expect(at).toMatchObject({ length: 0, eof: true, data: "" });
    await expect(store.readChunk("assets/a/ten.bin", 9, 1)).rejects.toThrow("VIDEO_EDITOR_MEDIA_RANGE");
  });

  test("remove deletes a file and is quiet about a missing one", async () => {
    const { store } = await make();
    await store.write("assets/a/x.bin", new Uint8Array([1]));
    await store.remove("assets/a/x.bin");
    expect(await store.has("assets/a/x.bin")).toBe(false);
    await expect(store.remove("assets/a/x.bin")).resolves.toBeUndefined();
    await expect(store.remove("../x")).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
  });
});
