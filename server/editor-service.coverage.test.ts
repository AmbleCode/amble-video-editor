import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginHandlerContext } from "@amble/plugin/server";
import { MediaStore } from "./media-store";
import { ProjectStore } from "./project-store";
import { VideoEditorService } from "./editor-service";
import { VIDEO_EDITOR_MAX_JOBS } from "../shared/limits";

const roots: string[] = [];
const scope = { projectId: "project", workspaceId: "workspace" };
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-service-cov-"));
  roots.push(root);
  let n = 0;
  const id = () => `id${++n}`;
  let stamp = "2026-12-21T12:00:00.000Z";
  const media = new MediaStore({ root, id });
  const projects = new ProjectStore({ root, id, now: () => stamp, exists: (key) => media.has(key) });
  const service = new VideoEditorService({ projectStore: projects, mediaStore: media, now: () => stamp, id });
  return { root, service, media, setStamp: (value: string) => (stamp = value) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function context(
  workspace: { id: string; projectId: string; archivingAt: string | null } | null = {
    id: scope.workspaceId,
    projectId: scope.projectId,
    archivingAt: null,
  },
  file?: { bytes: Uint8Array; size: number; mime: string },
) {
  return {
    paseo: {
      workspaces: { ref: () => ({ refresh: async () => workspace }) },
      ...(file ? { files: { read: async () => file } } : {}),
    },
  } as unknown as PluginHandlerContext;
}

async function withClip(f: Fixture, duration = 2) {
  const bytes = new Uint8Array([1, 2, 3]);
  const imported = await f.service.importWorkspaceMedia(
    scope,
    context(undefined, { bytes, size: 3, mime: "video/mp4" }),
    1,
    "assets/a.mp4",
  );
  const edited = await f.service.apply(scope, context(), imported.snapshot.document.revision, "agent", {
    type: "add_clip",
    trackId: "V1",
    assetId: imported.asset.id,
    start: 0,
    duration,
  });
  return { asset: imported.asset, snapshot: edited };
}

async function startAndClaim(f: Fixture, renderer = "r1") {
  const state = await f.service.snapshot(scope, context());
  const started = await f.service.startExport(scope, context(), {
    expectedRevision: state.document.revision,
    fps: 30,
    format: "webm",
  });
  const claimed = await f.service.claimExport(scope, context(), started.job.id, renderer);
  return { job: started.job, claimed };
}

describe("workspace access on every service call", () => {
  const denied = [
    ["a missing workspace", () => context(null)],
    ["an archived workspace", () => context({ id: "workspace", projectId: "project", archivingAt: "2026-12-20T00:00:00Z" })],
    ["another workspace id", () => context({ id: "elsewhere", projectId: "project", archivingAt: null })],
    ["another project", () => context({ id: "workspace", projectId: "other", archivingAt: null })],
  ] as const;

  for (const [label, make] of denied) {
    test(`${label} is refused by reads, edits, history and exports, and writes nothing`, async () => {
      const f = await fixture();
      const bad = make();
      const op = { type: "add_title", text: "x", start: 0, duration: 1 } as const;
      const calls: Array<[string, () => Promise<unknown>]> = [
        ["authorize", () => f.service.authorize(scope, bad)],
        ["snapshot", () => f.service.snapshot(scope, bad)],
        ["apply", () => f.service.apply(scope, bad, 1, "agent", op)],
        ["undo", () => f.service.undo(scope, bad, 1)],
        ["redo", () => f.service.redo(scope, bad, 1)],
        ["forgetAsset", () => f.service.forgetAsset(scope, bad, 1, "a")],
        ["startExport", () => f.service.startExport(scope, bad, { expectedRevision: 1, format: "webm" })],
        ["getExport", () => f.service.getExport(scope, bad, "j")],
        ["cancelExport", () => f.service.cancelExport(scope, bad, "j")],
        ["claimExport", () => f.service.claimExport(scope, bad, "j", "r")],
        ["heartbeatExport", () => f.service.heartbeatExport(scope, bad, "j", "r", 0.1)],
        ["listVideoProjects", () => f.service.listVideoProjects(scope, bad)],
        ["getHistory", () => f.service.getHistory(scope, bad)],
        ["readMediaChunk", () => f.service.readMediaChunk(scope, bad, "assets/a/b.mp4", 0, 1)],
      ];
      for (const [name, run] of calls)
        await expect(run(), name).rejects.toThrow("VIDEO_EDITOR_SCOPE_DENIED");
      expect((await f.service.snapshot(scope, context())).document.revision).toBe(1);
    });
  }
});

describe("media import validation", () => {
  test("a workspace file of an unknown type or without the file gateway is refused", async () => {
    const f = await fixture();
    await expect(
      f.service.importWorkspaceMedia(scope, context(undefined, { bytes: new Uint8Array([1]), size: 1, mime: "text/plain" }), 1, "notes.txt"),
    ).rejects.toThrow("VIDEO_EDITOR_MEDIA_TYPE");
    await expect(f.service.importWorkspaceMedia(scope, context(), 1, "a.mp4")).rejects.toThrow("VIDEO_EDITOR_UPDATE_REQUIRED");
    expect((await f.service.snapshot(scope, context())).document.assets).toEqual([]);
  });

  test("Windows-style paths are reduced to a safe stored name", async () => {
    const f = await fixture();
    const imported = await f.service.importWorkspaceMedia(
      scope,
      context(undefined, { bytes: new Uint8Array([1]), size: 1, mime: "audio/mpeg" }),
      1,
      "C:\\Users\\x\\..\\song one.mp3",
    );
    expect(imported.asset).toMatchObject({ kind: "audio", name: "song one.mp3" });
    expect(imported.asset.source).toEqual({ kind: "store", key: expect.stringMatching(/^assets\/asset_[a-z0-9]+\/song one\.mp3$/) });
  });

  test("a file the gateway reports as over the limit is refused", async () => {
    const f = await fixture();
    await expect(
      f.service.importWorkspaceMedia(scope, context(undefined, { bytes: new Uint8Array([1]), size: 600 * 1024 * 1024, mime: "video/mp4" }), 1, "a.mp4"),
    ).rejects.toThrow("VIDEO_EDITOR_IMPORT_LIMIT");
  });
});

describe("forgetAsset", () => {
  test("removes an unused asset as one history step and refuses one a clip uses", async () => {
    const f = await fixture();
    const { asset, snapshot } = await withClip(f);
    await expect(f.service.forgetAsset(scope, context(), snapshot.document.revision, asset.id)).rejects.toThrow("VIDEO_EDITOR_ASSET_IN_USE");
    const clip = snapshot.document.clips[0]!;
    const removed = await f.service.apply(scope, context(), snapshot.document.revision, "agent", { type: "remove_clip", clipId: clip.id });
    const forgotten = await f.service.forgetAsset(scope, context(), removed.document.revision, asset.id);
    expect(forgotten.document.assets).toEqual([]);
    expect(forgotten.document.revision).toBe(removed.document.revision + 1);
    await expect(f.service.forgetAsset(scope, context(), forgotten.document.revision, asset.id)).rejects.toThrow("VIDEO_EDITOR_ASSET_NOT_FOUND");
    const undone = await f.service.undo(scope, context(), forgotten.document.revision);
    expect(undone.document.assets.map((entry) => entry.id)).toEqual([asset.id]);
  });
});

describe("export lifecycle edges", () => {
  test("an empty project cannot be exported and a stale revision is refused", async () => {
    const f = await fixture();
    await expect(f.service.startExport(scope, context(), { expectedRevision: 1, format: "mp4" })).rejects.toThrow("VIDEO_EDITOR_EXPORT_EMPTY");
    const { snapshot } = await withClip(f);
    await expect(
      f.service.startExport(scope, context(), { expectedRevision: snapshot.document.revision - 1, format: "mp4" }),
    ).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
  });

  test("invalid options are reported as such, even while another job is active", async () => {
    const f = await fixture();
    const { snapshot } = await withClip(f);
    const revision = snapshot.document.revision;
    await f.service.startExport(scope, context(), { expectedRevision: revision, format: "webm" });
    await expect(
      f.service.startExport(scope, context(), { expectedRevision: revision, format: "webm", fps: 500 }),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_OPTIONS");
    await expect(
      f.service.startExport(scope, context(), { expectedRevision: revision, format: "webm" }),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_BUSY");
  });

  test("only the renderer that claimed a job may report progress or upload for it", async () => {
    const f = await fixture();
    await withClip(f);
    const { job } = await startAndClaim(f, "r1");
    await expect(f.service.heartbeatExport(scope, context(), job.id, "r2", 0.2)).rejects.toThrow("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
    await expect(
      f.service.beginExportUpload(scope, context(), { jobId: job.id, rendererId: "r2", name: "a.webm", mime: "video/webm", bytes: 1, duration: 1 }),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
    await expect(f.service.claimExport(scope, context(), job.id, "r2")).rejects.toThrow("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
    expect((await f.service.heartbeatExport(scope, context(), job.id, "r1", 0.4)).job.progress).toBe(0.4);
    await expect(f.service.getExport(scope, context(), "export_missing")).rejects.toThrow("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    await expect(f.service.claimExport(scope, context(), "export_missing", "r1")).rejects.toThrow("VIDEO_EDITOR_EXPORT_NOT_FOUND");
  });

  test("a cancelled job cannot be completed and its uploaded file is not kept", async () => {
    const f = await fixture();
    await withClip(f);
    const { job } = await startAndClaim(f);
    const upload = await f.service.beginExportUpload(scope, context(), { jobId: job.id, rendererId: "r1", name: "a.webm", mime: "video/webm", bytes: 2, duration: 1 });
    await f.service.appendExportChunk(scope, context(), upload.uploadId, Buffer.from([1, 2]).toString("base64"));
    expect((await f.service.cancelExport(scope, context(), job.id)).job.status).toBe("cancelled");
    await expect(f.service.finishExportUpload(scope, context(), upload.uploadId, "r1")).rejects.toThrow("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await f.media.has(`exports/${job.id}/a.webm`)).toBe(false);
    expect((await f.service.getExport(scope, context(), job.id)).job.status).toBe("cancelled");
  });

  test("cancelling a completed job leaves it completed", async () => {
    const f = await fixture();
    await withClip(f);
    const { job } = await startAndClaim(f);
    const upload = await f.service.beginExportUpload(scope, context(), { jobId: job.id, rendererId: "r1", name: "a.mp4", mime: "video/mp4", bytes: 1, duration: 1 });
    await f.service.appendExportChunk(scope, context(), upload.uploadId, Buffer.from([1]).toString("base64"));
    const done = await f.service.finishExportUpload(scope, context(), upload.uploadId, "r1");
    expect(done.job.output).toMatchObject({ bytes: 1, mime: "video/webm" });
    expect((await f.service.cancelExport(scope, context(), job.id)).job.status).toBe("completed");
  });

  test("a queued job can be cancelled and a new export may start afterwards", async () => {
    const f = await fixture();
    const { snapshot } = await withClip(f);
    const first = await f.service.startExport(scope, context(), { expectedRevision: snapshot.document.revision, format: "webm" });
    expect((await f.service.cancelExport(scope, context(), first.job.id)).job.status).toBe("cancelled");
    await expect(f.service.claimExport(scope, context(), first.job.id, "r1")).rejects.toThrow("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
    await expect(
      f.service.startExport(scope, context(), { expectedRevision: snapshot.document.revision, format: "webm" }),
    ).resolves.toMatchObject({ job: { status: "queued" } });
  });

  test("finished jobs are pruned so no more than the job limit are kept", async () => {
    const f = await fixture();
    const { snapshot } = await withClip(f);
    const revision = snapshot.document.revision;
    const ids: string[] = [];
    for (let index = 0; index < VIDEO_EDITOR_MAX_JOBS + 5; index += 1) {
      const started = await f.service.startExport(scope, context(), { expectedRevision: revision, format: "webm" });
      ids.push(started.job.id);
      await f.service.cancelExport(scope, context(), started.job.id);
    }
    await expect(f.service.getExport(scope, context(), ids[0]!)).rejects.toThrow("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    expect((await f.service.getExport(scope, context(), ids.at(-1)!)).job.status).toBe("cancelled");
  });
});

describe("undo and redo", () => {
  test("stale revisions are refused and undo past the start fails cleanly", async () => {
    const f = await fixture();
    const { snapshot } = await withClip(f);
    await expect(f.service.undo(scope, context(), snapshot.document.revision - 1)).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
    let current = snapshot;
    while (current.canUndo) current = await f.service.undo(scope, context(), current.document.revision);
    expect(current.document.clips).toEqual([]);
    expect(current.canRedo).toBe(true);
    let redone = current;
    while (redone.canRedo) redone = await f.service.redo(scope, context(), redone.document.revision);
    expect(redone.document.clips).toHaveLength(1);
  });

  test("a new edit after an undo discards the redo branch", async () => {
    const f = await fixture();
    const { snapshot } = await withClip(f);
    const undone = await f.service.undo(scope, context(), snapshot.document.revision);
    expect(undone.canRedo).toBe(true);
    const edited = await f.service.apply(scope, context(), undone.document.revision, "agent", { type: "add_title", text: "x", start: 0, duration: 1 });
    expect(edited.canRedo).toBe(false);
  });
});
