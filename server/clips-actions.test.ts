import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginHandlerContext } from "@amble/plugin/server";
import { listVideoClips } from "../shared/actions";
import { registerClipsActions } from "./actions/clips";
import { MediaStore } from "./media-store";
import { ProjectStore } from "./project-store";
import { VideoEditorService } from "./editor-service";

const roots: string[] = [];
const scope = { projectId: "project", workspaceId: "workspace" };

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-clips-"));
  roots.push(root);
  let index = 0;
  const id = () => `id${++index}`;
  const media = new MediaStore({ root, id });
  const projects = new ProjectStore({
    root,
    id,
    now: () => "2026-11-02T00:00:00.000Z",
    exists: (key) => media.has(key),
  });
  const service = new VideoEditorService({
    projectStore: projects,
    mediaStore: media,
    now: () => "2026-11-02T00:00:00.000Z",
    id,
  });
  return { service, projects };
}

const context = {
  paseo: {
    workspaces: {
      ref: () => ({
        refresh: async () => ({
          id: scope.workspaceId,
          projectId: scope.projectId,
          archivingAt: null,
        }),
      }),
    },
  },
} as unknown as PluginHandlerContext;

/** A project with one video asset and two clips, built through the real service. */
async function seeded() {
  const f = await fixture();
  const base = await f.service.snapshot(scope, context);
  const asset = {
    id: "asset1",
    kind: "video" as const,
    name: "intro.mp4",
    mime: "video/mp4",
    bytes: 10,
    duration: 20,
    width: 1920,
    height: 1080,
    missing: false,
    source: { kind: "store" as const, key: "assets/asset1/intro.mp4" },
  };
  // Seed through the store so the test does not depend on media import.
  await f.projects.apply(scope, base.document.revision, "manual", (document) => ({
    document: { ...document, revision: document.revision + 1, assets: [asset] },
    label: "Seed asset",
    changed: true,
  }));
  let snapshot = await f.service.snapshot(scope, context);
  for (const [start, duration] of [
    [0, 4],
    [6, 3],
  ] as const) {
    snapshot = await f.service.apply(scope, context, snapshot.document.revision, "agent", {
      type: "add_clip",
      trackId: "V1",
      assetId: "asset1",
      start,
      duration,
    });
  }
  return { ...f, snapshot };
}

describe("track and clip operations through the service", () => {
  test("lock, solo and ripple delete persist and undo/redo restore them", async () => {
    const f = await seeded();
    let snapshot = f.snapshot;
    const [first, second] = snapshot.document.clips;
    snapshot = await f.service.apply(scope, context, snapshot.document.revision, "agent", {
      type: "ripple_delete_clip",
      clipId: first!.id,
    });
    expect(snapshot.document.clips.map((clip) => [clip.id, clip.start])).toEqual([[second!.id, 2]]);
    snapshot = await f.service.undo(scope, context, snapshot.document.revision);
    expect(snapshot.document.clips.map((clip) => clip.start)).toEqual([0, 6]);
    snapshot = await f.service.redo(scope, context, snapshot.document.revision);
    expect(snapshot.document.clips.map((clip) => clip.start)).toEqual([2]);

    snapshot = await f.service.apply(scope, context, snapshot.document.revision, "manual", {
      type: "set_track_state",
      trackId: "V1",
      locked: true,
      solo: true,
    });
    expect(snapshot.document.tracks[0]).toMatchObject({ locked: true, solo: true });
    await expect(
      f.service.apply(scope, context, snapshot.document.revision, "agent", {
        type: "remove_clip",
        clipId: second!.id,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_TRACK_LOCKED");
    // The rejected edit left the project and its history alone.
    const after = await f.service.snapshot(scope, context);
    expect(after.document.revision).toBe(snapshot.document.revision);
    snapshot = await f.service.undo(scope, context, after.document.revision);
    expect(snapshot.document.tracks[0]).not.toHaveProperty("locked");
    const reread = await f.service.snapshot(scope, context);
    expect(reread.document.tracks[0]).not.toHaveProperty("solo");
  });

  test("a locked project survives a write and read cycle with the flags intact", async () => {
    const f = await seeded();
    const locked = await f.service.apply(scope, context, f.snapshot.document.revision, "manual", {
      type: "set_track_state",
      trackId: "A1",
      locked: true,
    });
    const reread = await f.service.snapshot(scope, context);
    expect(reread.document.tracks.find((track) => track.id === "A1")).toMatchObject({
      locked: true,
    });
    expect(reread.document.revision).toBe(locked.document.revision);
  });

  test("a project that carries a locked track can be read and its other tracks edited", async () => {
    const f = await seeded();
    let snapshot = await f.service.apply(scope, context, f.snapshot.document.revision, "manual", {
      type: "batch",
      operations: [
        { type: "add_track", kind: "video" },
        { type: "set_track_state", trackId: "V1", locked: true },
        { type: "duplicate_clip", clipId: f.snapshot.document.clips[0]!.id, trackId: "V2" },
      ],
    });
    // Batch order matters: the duplicate targets V2, which is not locked.
    expect(snapshot.document.clips.filter((clip) => clip.trackId === "V2")).toHaveLength(1);
    snapshot = await f.service.apply(scope, context, snapshot.document.revision, "agent", {
      type: "move_clips",
      clipIds: snapshot.document.clips
        .filter((clip) => clip.trackId === "V2")
        .map((clip) => clip.id),
      offset: 1,
    });
    expect(snapshot.document.clips.find((clip) => clip.trackId === "V2")!.start).toBe(1);
  });
});

describe("list_video_clips", () => {
  async function list(
    f: Awaited<ReturnType<typeof seeded>>,
    filters: Record<string, unknown> = {},
  ) {
    let handler: ((input: never, context: PluginHandlerContext) => Promise<unknown>) | undefined;
    registerClipsActions(
      {
        handle: ((contract: { name: string }, fn: never) => {
          if (contract.name === "list_video_clips") handler = fn;
        }) as never,
      },
      f.service,
    );
    const input = listVideoClips.input.parse({ ...scope, ...filters });
    return (await handler!(input as never, context)) as {
      revision: number;
      total: number;
      clips: { id: string; start: number; end: number; label: string; trackId: string }[];
      tracks: { id: string; locked: boolean; solo: boolean }[];
    };
  }

  test("returns compact rows ordered by track and start, with track state", async () => {
    const f = await seeded();
    const all = await list(f);
    expect(all.total).toBe(2);
    expect(all.clips.map((clip) => [clip.start, clip.end, clip.label])).toEqual([
      [0, 4, "intro.mp4"],
      [6, 9, "intro.mp4"],
    ]);
    expect(all.tracks.map((track) => [track.id, track.locked, track.solo])).toEqual([
      ["V1", false, false],
      ["A1", false, false],
      ["T1", false, false],
    ]);
    expect(all.revision).toBe(f.snapshot.document.revision);
  });

  test("filters by track, kind and time range, and limits rows while counting all", async () => {
    const f = await seeded();
    expect((await list(f, { trackId: "A1" })).total).toBe(0);
    expect((await list(f, { kind: "title" })).total).toBe(0);
    expect((await list(f, { from: 4, to: 6 })).total).toBe(0);
    expect((await list(f, { from: 3, to: 7 })).total).toBe(2);
    expect((await list(f, { from: 7 })).clips.map((clip) => clip.start)).toEqual([6]);
    const limited = await list(f, { limit: 1 });
    expect(limited.total).toBe(2);
    expect(limited.clips).toHaveLength(1);
  });

  test("rejects unknown filters and bad ranges at the contract", () => {
    expect(listVideoClips.input.safeParse({ ...scope, kind: "audio" }).success).toBe(false);
    expect(listVideoClips.input.safeParse({ ...scope, bogus: 1 }).success).toBe(false);
    expect(listVideoClips.input.safeParse({ ...scope, from: -1 }).success).toBe(false);
  });
});
