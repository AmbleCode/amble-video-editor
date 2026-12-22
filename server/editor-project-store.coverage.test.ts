import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { EditorProjectStore, type StoredEditorMedia } from "./editor-project-store";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function make() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-editor-store-"));
  roots.push(root);
  let tick = 0;
  return { root, store: new EditorProjectStore({ root, now: () => `2026-12-21T00:00:${String(tick++).padStart(2, "0")}Z` }) };
}
const scope = { projectId: "p", workspaceId: "w" };
const media = (id: string): StoredEditorMedia => ({ mediaId: id, key: `assets/${id}`, name: `${id}.mp4`, mime: "video/mp4", bytes: 3 });
const input = (revision: number, id = "one", key = "projects/a") => ({
  expectedRevision: revision,
  editorProjectId: id,
  name: id,
  projectKey: key,
  media: [media("m1")],
});

describe("EditorProjectStore", () => {
  test("a workspace with nothing saved reads as empty, and reading writes nothing", async () => {
    const { root, store } = await make();
    expect(await store.read(scope)).toEqual({ version: 1, revision: 0, current: null, projects: {} });
    await expect(readdir(path.join(root, "editor"))).rejects.toThrow();
  });

  test("save bumps the revision, makes the project current, and keeps only superseded files unused", async () => {
    const { store } = await make();
    expect(await store.save(scope, input(0, "one", "projects/a"))).toEqual({ revision: 1, unused: [] });
    // The first replaced file is kept as the "previous" copy, not released.
    expect(await store.save(scope, input(1, "one", "projects/b"))).toEqual({ revision: 2, unused: [] });
    expect(await store.save(scope, input(2, "one", "projects/c"))).toEqual({ revision: 3, unused: ["projects/a"] });
    const index = await store.read(scope);
    expect(index.current).toBe("one");
    expect(index.projects.one).toMatchObject({ projectKey: "projects/c", previousKey: "projects/b" });
  });

  test("a stale revision is refused and changes nothing", async () => {
    const { store } = await make();
    await store.save(scope, input(0));
    await expect(store.save(scope, input(0, "two"))).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
    expect(Object.keys((await store.read(scope)).projects)).toEqual(["one"]);
  });

  test("projects keep separate entries and the latest save becomes current", async () => {
    const { store } = await make();
    await store.save(scope, input(0, "one", "projects/a"));
    await store.save(scope, input(1, "two", "projects/b"));
    const index = await store.read(scope);
    expect(index.current).toBe("two");
    expect(index.projects.one!.projectKey).toBe("projects/a");
    expect(index.projects.two!.previousKey).toBeNull();
  });

  test("workspaces are isolated from each other", async () => {
    const { store } = await make();
    await store.save(scope, input(0));
    expect((await store.read({ projectId: "p", workspaceId: "other" })).revision).toBe(0);
    expect((await store.read({ projectId: "q", workspaceId: "w" })).revision).toBe(0);
  });

  test("names are cut to 200 characters", async () => {
    const { store } = await make();
    await store.save(scope, { ...input(0), name: "x".repeat(500) });
    expect((await store.read(scope)).projects.one!.name).toHaveLength(200);
  });

  test("concurrent saves are serialised: exactly one wins per revision, no temp files remain", async () => {
    const { root, store } = await make();
    const results = await Promise.allSettled([
      store.save(scope, input(0, "one")),
      store.save(scope, input(0, "two")),
      store.save(scope, input(0, "three")),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((await store.read(scope)).revision).toBe(1);
    const files = await readdir(path.join(root, "editor"));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{32}\.json$/);
  });

  test("an unreadable file is an error, never treated as nothing saved", async () => {
    const { root, store } = await make();
    await store.save(scope, input(0));
    const [file] = await readdir(path.join(root, "editor"));
    const full = path.join(root, "editor", file!);
    await writeFile(full, "{not json");
    await expect(store.read(scope)).rejects.toThrow("VIDEO_EDITOR_PROJECT_CORRUPT");
    await expect(store.save(scope, input(0))).rejects.toThrow("VIDEO_EDITOR_PROJECT_CORRUPT");
    await writeFile(full, JSON.stringify({ version: 2, revision: 0, current: null, projects: {} }));
    await expect(store.read(scope)).rejects.toThrow("VIDEO_EDITOR_PROJECT_CORRUPT");
    expect(await readFile(full, "utf8")).toContain('"version":2');
  });
});
