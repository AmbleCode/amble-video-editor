import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { PluginHandlerContext } from "@amble/plugin/server";
import { MediaStore } from "./media-store";
import { ProjectStore } from "./project-store";
import { VideoEditorService } from "./editor-service";

// Keyframes, transitions and speed go through the same shared history as every edit.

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
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-animation-"));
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

test("animation edits undo and redo one step at a time, and a batch is one step", async () => {
  const f = await service();
  let snapshot = await f.snapshot(scope, context);
  snapshot = await f.apply(scope, context, snapshot.document.revision, "agent", {
    type: "add_title",
    text: "Hello",
    start: 0,
    duration: 4,
  });
  const titleId = snapshot.document.clips[0]!.id;
  snapshot = await f.apply(scope, context, snapshot.document.revision, "agent", {
    type: "batch",
    operations: [
      { type: "set_keyframe", clipId: titleId, property: "opacity", t: 0, value: 0 },
      {
        type: "set_keyframe",
        clipId: titleId,
        property: "opacity",
        t: 2,
        value: 1,
        easing: "cubic-out",
      },
      { type: "add_transition", clipId: titleId, edge: "out", transitionType: "fade", duration: 1 },
    ],
  });
  expect(snapshot.document.clips[0]!.keyframes!.opacity).toHaveLength(2);
  expect(snapshot.document.clips[0]!.transition!.out!.type).toBe("fade");
  const batchRevision = snapshot.document.revision;
  // The stored project round-trips the new fields.
  const reread = await f.snapshot(scope, context);
  expect(reread.document.clips[0]!.keyframes!.opacity![1]!.easing).toBe("cubic-out");
  snapshot = await f.undo(scope, context, batchRevision);
  expect(snapshot.document.clips[0]!.keyframes).toBeUndefined();
  expect(snapshot.document.clips[0]!.transition).toBeUndefined();
  snapshot = await f.redo(scope, context, snapshot.document.revision);
  expect(snapshot.document.clips[0]!.keyframes!.opacity).toHaveLength(2);
  await expect(
    f.apply(scope, context, snapshot.document.revision, "agent", {
      type: "set_keyframe",
      clipId: titleId,
      property: "nonsense",
      t: 0,
      value: 0,
    }),
  ).rejects.toThrow("VIDEO_EDITOR_KEYFRAME_PROPERTY");
});
