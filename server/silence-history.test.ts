import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { PluginHandlerContext } from "@amble/plugin/server";
import { buildVideoCapabilities } from "../shared/capabilities";
import { applyVideoEditDescription } from "../shared/actions/editing";
import { MediaStore } from "./media-store";
import { ProjectStore } from "./project-store";
import { VideoEditorService } from "./editor-service";

// Silence removal through the real service: the agent path, the shared history and the
// stored project, with no mocks below the plugin context.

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

async function seeded() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-silence-"));
  roots.push(root);
  let index = 0;
  const id = () => `id${++index}`;
  const media = new MediaStore({ root, id });
  const projects = new ProjectStore({
    root,
    id,
    now: () => "2026-11-04T12:00:00.000Z",
    exists: (key) => media.has(key),
  });
  const service = new VideoEditorService({
    projectStore: projects,
    mediaStore: media,
    now: () => "2026-11-04T12:00:00.000Z",
    id,
  });
  const base = await service.snapshot(scope, context);
  await projects.apply(scope, base.document.revision, "manual", (document) => ({
    document: {
      ...document,
      revision: document.revision + 1,
      assets: [
        {
          id: "asset1",
          kind: "video" as const,
          name: "talk.mp4",
          mime: "video/mp4",
          bytes: 10,
          duration: 60,
          width: 1920,
          height: 1080,
          missing: false,
          source: { kind: "store" as const, key: "assets/asset1/talk.mp4" },
        },
      ],
    },
    label: "Seed asset",
    changed: true,
  }));
  let snapshot = await service.snapshot(scope, context);
  snapshot = await service.apply(scope, context, snapshot.document.revision, "agent", {
    type: "add_clip",
    trackId: "V1",
    assetId: "asset1",
    start: 0,
    duration: 20,
    inPoint: 10,
  });
  snapshot = await service.apply(scope, context, snapshot.document.revision, "agent", {
    type: "add_clip",
    trackId: "V1",
    assetId: "asset1",
    start: 25,
    duration: 5,
    inPoint: 0,
  });
  return { service, snapshot };
}

const starts = (snapshot: { document: { clips: Array<{ start: number; duration: number }> } }) =>
  snapshot.document.clips.map((clip) => [clip.start, clip.duration]).sort((a, b) => a[0]! - b[0]!);

test("an agent applies silences as one history entry that one undo reverses", async () => {
  const { service, snapshot: base } = await seeded();
  const clipId = base.document.clips.find((clip) => clip.start === 0)!.id;
  let snapshot = await service.apply(scope, context, base.document.revision, "agent", {
    type: "remove_silences",
    clipId,
    spans: [
      { start: 5, end: 7 },
      { start: 12, end: 15 },
    ],
  });
  expect(starts(snapshot)).toEqual([
    [0, 5],
    [5, 5],
    [10, 5],
    [20, 5],
  ]);
  expect(snapshot.undoLabel).toBe("Remove 2 silences (5.0s)");
  expect((await service.snapshot(scope, context)).document.clips).toHaveLength(4);

  snapshot = await service.undo(scope, context, snapshot.document.revision);
  expect(starts(snapshot)).toEqual([
    [0, 20],
    [25, 5],
  ]);
  snapshot = await service.redo(scope, context, snapshot.document.revision);
  expect(starts(snapshot)).toEqual([
    [0, 5],
    [5, 5],
    [10, 5],
    [20, 5],
  ]);
});

test("a stale revision, a bad span and a locked track are refused without a change", async () => {
  const { service, snapshot } = await seeded();
  const clipId = snapshot.document.clips.find((clip) => clip.start === 0)!.id;
  await expect(
    service.apply(scope, context, snapshot.document.revision - 1, "agent", {
      type: "remove_silences",
      clipId,
      spans: [{ start: 5, end: 7 }],
    }),
  ).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
  await expect(
    service.apply(scope, context, snapshot.document.revision, "agent", {
      type: "remove_silences",
      clipId,
      spans: [{ start: 40, end: 42 }],
    }),
  ).rejects.toThrow("VIDEO_EDITOR_SILENCE_RANGE");
  const locked = await service.apply(scope, context, snapshot.document.revision, "manual", {
    type: "set_track_state",
    trackId: "V1",
    locked: true,
  });
  await expect(
    service.apply(scope, context, locked.document.revision, "agent", {
      type: "remove_silences",
      clipId,
      spans: [{ start: 5, end: 7 }],
    }),
  ).rejects.toThrow("VIDEO_EDITOR_TRACK_LOCKED");
  expect(starts(await service.snapshot(scope, context))).toEqual([
    [0, 20],
    [25, 5],
  ]);
});

test("agents are told about the operation and its limit, and capabilities list it", () => {
  expect(applyVideoEditDescription()).toContain("remove_silences");
  expect(applyVideoEditDescription()).toContain("does not detect silence");
  const capabilities = buildVideoCapabilities();
  expect(capabilities.operations).toContain("remove_silences");
  expect(capabilities.ranges["silence.spans"]).toEqual([1, 200]);
  expect(capabilities.ranges["silence.minSpanSeconds"]![0]).toBe(0.05);
});
