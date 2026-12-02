import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { PluginHandlerContext } from "@amble/plugin/server";
import { buildVideoCapabilities } from "../shared/capabilities";
import { editorOperationSchema } from "../shared/editor";
import { MediaStore } from "./media-store";
import { ProjectStore } from "./project-store";
import { VideoEditorService } from "./editor-service";

// Master loudness and limiter: one canonical document, one shared history, agent-visible.

const roots: string[] = [];
const scope = { projectId: "project", workspaceId: "workspace" };
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const context = {
  paseo: {
    workspaces: {
      ref: () => ({
        refresh: async () => ({ id: "workspace", projectId: "project", archivingAt: null }),
      }),
    },
  },
} as unknown as PluginHandlerContext;

async function service() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-master-"));
  roots.push(root);
  let index = 0;
  const id = () => `id${++index}`;
  const media = new MediaStore({ root, id });
  const projects = new ProjectStore({
    root,
    id,
    now: () => "2026-11-02T12:00:00.000Z",
    exists: (key) => media.has(key),
  });
  return new VideoEditorService({
    projectStore: projects,
    mediaStore: media,
    now: () => "2026-11-02T12:00:00.000Z",
    id,
  });
}

test("master audio is set, stored, undone and redone through the shared history", async () => {
  const f = await service();
  let snapshot = await f.snapshot(scope, context);
  expect(snapshot.document.masterAudio).toBeUndefined();
  snapshot = await f.apply(scope, context, snapshot.document.revision, "agent", {
    type: "set_master_audio",
    normalize: { target: "streaming" },
    limiter: {},
  });
  expect(snapshot.document.masterAudio).toEqual({
    normalize: { targetLufs: -14 },
    limiter: { ceilingDb: -1 },
  });
  const revision = snapshot.document.revision;
  expect((await f.snapshot(scope, context)).document.masterAudio).toEqual(
    snapshot.document.masterAudio,
  );

  // A manual edit merges into what the agent set: only the ceiling changes.
  snapshot = await f.apply(scope, context, revision, "manual", {
    type: "set_master_audio",
    limiter: { ceilingDb: -3 },
  });
  expect(snapshot.document.masterAudio).toEqual({
    normalize: { targetLufs: -14 },
    limiter: { ceilingDb: -3 },
  });

  snapshot = await f.undo(scope, context, snapshot.document.revision);
  expect(snapshot.document.masterAudio!.limiter).toEqual({ ceilingDb: -1 });
  snapshot = await f.undo(scope, context, snapshot.document.revision);
  expect(snapshot.document.masterAudio).toBeUndefined();
  snapshot = await f.redo(scope, context, snapshot.document.revision);
  expect(snapshot.document.masterAudio!.normalize).toEqual({ targetLufs: -14 });
});

test("null turns a section off, and turning both off removes the field", async () => {
  const f = await service();
  let snapshot = await f.snapshot(scope, context);
  snapshot = await f.apply(scope, context, snapshot.document.revision, "agent", {
    type: "set_master_audio",
    normalize: { targetLufs: -20 },
    limiter: { ceilingDb: -2 },
  });
  snapshot = await f.apply(scope, context, snapshot.document.revision, "agent", {
    type: "set_master_audio",
    normalize: null,
  });
  expect(snapshot.document.masterAudio).toEqual({ limiter: { ceilingDb: -2 } });
  snapshot = await f.apply(scope, context, snapshot.document.revision, "agent", {
    type: "set_master_audio",
    limiter: null,
  });
  expect(snapshot.document.masterAudio).toBeUndefined();
});

test("a repeated identical setting does not add a history step", async () => {
  const f = await service();
  let snapshot = await f.snapshot(scope, context);
  snapshot = await f.apply(scope, context, snapshot.document.revision, "agent", {
    type: "set_master_audio",
    normalize: { targetLufs: -16 },
  });
  const revision = snapshot.document.revision;
  const same = await f.apply(scope, context, revision, "agent", {
    type: "set_master_audio",
    normalize: { targetLufs: -16 },
  });
  expect(same.document.revision).toBe(revision);
});

test("invalid master audio input is rejected without changing the project", async () => {
  const f = await service();
  const snapshot = await f.snapshot(scope, context);
  const revision = snapshot.document.revision;
  const apply = (operation: unknown) =>
    f.apply(scope, context, revision, "agent", operation as never);
  await expect(apply({ type: "set_master_audio" })).rejects.toThrow("VIDEO_EDITOR_MASTER_EMPTY");
  await expect(
    apply({ type: "set_master_audio", normalize: { targetLufs: -16, target: "podcast" } }),
  ).rejects.toThrow("VIDEO_EDITOR_MASTER_TARGET");
  // Out-of-range and unknown fields never reach the reducer.
  for (const bad of [
    { type: "set_master_audio", normalize: { targetLufs: 0 } },
    { type: "set_master_audio", normalize: { targetLufs: -50 } },
    { type: "set_master_audio", limiter: { ceilingDb: 3 } },
    { type: "set_master_audio", normalize: { target: "loud" } },
    { type: "set_master_audio", limiter: { ceilingDb: -1, lookahead: 5 } },
    { type: "set_master_audio", gain: 3 },
  ]) {
    expect(editorOperationSchema.safeParse(bad).success).toBe(false);
  }
  expect((await f.snapshot(scope, context)).document.revision).toBe(revision);
});

test("get_video_capabilities reports the operation, its status and its ranges", () => {
  const capabilities = buildVideoCapabilities();
  expect(capabilities.operations).toContain("set_master_audio");
  const feature = capabilities.features.find((entry) => entry.id === "master-audio")!;
  expect(feature.operations).toEqual(["set_master_audio"]);
  expect(feature.status).toEqual({ schema: true, operations: true, render: true, ui: true });
  expect(capabilities.ranges["master.targetLufs"]).toEqual([-36, -6]);
  expect(capabilities.ranges["master.ceilingDb"]).toEqual([-12, 0]);
  expect(capabilities.enums.loudnessTargets).toEqual(["broadcast", "podcast", "streaming"]);
});
