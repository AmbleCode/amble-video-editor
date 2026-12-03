import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { applyEditorOperation, VIDEO_EDITOR_SCHEMA_VERSION } from "../shared/editor";
import { ProjectStore } from "./project-store";

const scope = { projectId: "project", workspaceId: "workspace" };
const fixture = new URL("./fixtures/project-v1.json", import.meta.url);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function projectFile(root: string): string {
  const digest = createHash("sha256")
    .update(`${scope.projectId}\u0000${scope.workspaceId}`)
    .digest("hex")
    .slice(0, 32);
  return path.join(root, "projects", `${digest}.json`);
}

async function storeWithV1() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-store-"));
  roots.push(root);
  const original = await readFile(fixture, "utf8");
  await mkdir(path.join(root, "projects"), { recursive: true });
  await writeFile(projectFile(root), original, "utf8");
  let index = 0;
  const store = new ProjectStore({
    root,
    now: () => "2026-11-02T10:00:00.000Z",
    id: () => `id${++index}`,
  });
  return { root, store, original };
}

describe("schema v1 to v2 migration", () => {
  test("reads a stored v1 project as v2 without rewriting the file", async () => {
    const { root, store, original } = await storeWithV1();
    const snapshot = await store.snapshot(scope);
    expect(snapshot.document.schemaVersion).toBe(VIDEO_EDITOR_SCHEMA_VERSION);
    expect(snapshot.document.revision).toBe(4);
    expect(snapshot.document.clips.map((clip) => clip.id)).toEqual([
      "clip_video",
      "clip_music",
      "clip_title",
    ]);
    expect(snapshot.canUndo).toBe(true);
    expect(await readFile(projectFile(root), "utf8")).toBe(original);
  });

  test("migrates history documents so undo of an old edit works", async () => {
    const { store } = await storeWithV1();
    const undone = await store.undo(scope, 4);
    expect(undone.document.schemaVersion).toBe(VIDEO_EDITOR_SCHEMA_VERSION);
    expect(undone.document.clips).toHaveLength(0);
    expect(undone.canRedo).toBe(true);
  });

  test("first write stores v2 and keeps the v1 file as the previous copy", async () => {
    const { root, store, original } = await storeWithV1();
    const snapshot = await store.apply(scope, 4, "manual", (document) =>
      applyEditorOperation(
        document,
        { type: "set_clip", clipId: "clip_video", opacity: 0.5 },
        { now: "2026-11-02T10:00:00.000Z", actor: "manual", id: () => "unused" },
      ),
    );
    expect(snapshot.document.revision).toBe(5);
    const written = JSON.parse(await readFile(projectFile(root), "utf8"));
    expect(written.schemaVersion).toBe(VIDEO_EDITOR_SCHEMA_VERSION);
    expect(written.document.schemaVersion).toBe(VIDEO_EDITOR_SCHEMA_VERSION);
    expect(
      written.past.every(
        (entry: { document: { schemaVersion: number } }) =>
          entry.document.schemaVersion === VIDEO_EDITOR_SCHEMA_VERSION,
      ),
    ).toBe(true);
    expect(await readFile(`${projectFile(root)}.previous.json`, "utf8")).toBe(original);
    // Migration adds no per-clip defaults to existing clips.
    expect(written.document.clips[0]).not.toHaveProperty("transform");
  });

  test("a corrupt file still falls back to the previous copy and is quarantined", async () => {
    const { root, store, original } = await storeWithV1();
    await writeFile(`${projectFile(root)}.previous.json`, original, "utf8");
    await writeFile(projectFile(root), "{not json", "utf8");
    const snapshot = await store.snapshot(scope);
    expect(snapshot.document.title).toBe("Launch teaser");
    const names = await readdir(path.join(root, "projects"));
    expect(names.some((name) => name.includes(".corrupt-"))).toBe(true);
  });

  test("a project with no usable copy is quarantined and reported", async () => {
    const { root, store } = await storeWithV1();
    await writeFile(projectFile(root), JSON.stringify({ schemaVersion: 99 }), "utf8");
    await expect(store.snapshot(scope)).rejects.toThrow("VIDEO_EDITOR_PROJECT_CORRUPT");
  });
});
