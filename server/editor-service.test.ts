import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginHandlerContext } from "@amble/plugin/server";
import { MediaStore } from "./media-store";
import { ProjectStore } from "./project-store";
import { VideoEditorService } from "./editor-service";

const roots: string[] = [];
const scope = { projectId: "project", workspaceId: "workspace" };

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function ids() {
  let index = 0;
  return () => `id${++index}`;
}

async function fixture(options?: { now?: () => number }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-editor-"));
  roots.push(root);
  const id = ids();
  let stamp = "2026-10-24T12:00:00.000Z";
  const media = new MediaStore({ root, id, ...(options?.now ? { now: options.now } : {}) });
  const projects = new ProjectStore({
    root,
    id,
    now: () => stamp,
    exists: (key) => media.has(key),
  });
  const service = new VideoEditorService({
    projectStore: projects,
    mediaStore: media,
    now: () => stamp,
    id,
  });
  return {
    root,
    media,
    projects,
    service,
    setStamp(value: string) {
      stamp = value;
    },
  };
}

function context(
  workspace = {
    id: scope.workspaceId,
    projectId: scope.projectId,
    archivingAt: null as string | null,
  },
  files?: { bytes: Uint8Array; size: number; mime: string },
) {
  return {
    paseo: {
      workspaces: {
        ref: () => ({ refresh: async () => workspace }),
      },
      ...(files
        ? {
            files: {
              read: async () => files,
            },
          }
        : {}),
    },
  } as unknown as PluginHandlerContext;
}

describe("video editor service", () => {
  test("creates a durable default project and denies a foreign workspace/project", async () => {
    const f = await fixture();
    const snapshot = await f.service.snapshot(scope, context());
    expect(snapshot.document.title).toBe("Untitled video");
    expect(snapshot.document.tracks.map((track) => track.id)).toEqual(["V1", "A1", "T1"]);
    await expect(
      f.service.snapshot(
        scope,
        context({
          id: scope.workspaceId,
          projectId: "other",
          archivingAt: null,
        }),
      ),
    ).rejects.toThrow("VIDEO_EDITOR_SCOPE_DENIED");
  });

  test("imports workspace media through the file gateway and rejects stale revisions", async () => {
    const f = await fixture();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const imported = await f.service.importWorkspaceMedia(
      scope,
      context(undefined, { bytes, size: bytes.byteLength, mime: "video/mp4" }),
      1,
      "assets/intro.mp4",
    );
    expect(imported.asset).toMatchObject({ kind: "video", name: "intro.mp4", bytes: 4 });
    expect(imported.snapshot.document.revision).toBe(2);
    await expect(
      f.service.importWorkspaceMedia(
        scope,
        context(undefined, { bytes, size: bytes.byteLength, mime: "video/mp4" }),
        1,
        "assets/second.mp4",
      ),
    ).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
    const edited = await f.service.apply(scope, context(), 2, "agent", {
      type: "add_clip",
      trackId: "V1",
      assetId: imported.asset.id,
      start: 0,
      duration: 3,
    });
    expect(edited.document.clips).toHaveLength(1);
    expect(edited.canUndo).toBe(true);
  });

  test("chunked imports preserve originals, report missing media and relink the same asset", async () => {
    const f = await fixture();
    const begun = await f.service.beginMediaImport(scope, context(), {
      name: "clip.mp4",
      mime: "video/mp4",
      bytes: 11,
    });
    await f.service.appendMediaImport(
      scope,
      context(),
      begun.uploadId,
      Buffer.from("hello ").toString("base64"),
    );
    await f.service.appendMediaImport(
      scope,
      context(),
      begun.uploadId,
      Buffer.from("world").toString("base64"),
    );
    const finished = await f.service.finishMediaImport(scope, context(), {
      uploadId: begun.uploadId,
      expectedRevision: 1,
      mime: "video/mp4",
      duration: 4,
      width: 1280,
      height: 720,
    });
    expect(finished.asset).toMatchObject({ bytes: 11, duration: 4, width: 1280, height: 720 });
    const key = finished.asset.source.kind === "store" ? finished.asset.source.key : "";
    expect(key).toMatch(/^assets\/[^/]+\/clip\.mp4$/);
    const chunk = await f.service.readMediaChunk(scope, context(), key, 0, 6);
    expect(Buffer.from(chunk.data, "base64").toString("utf8")).toBe("hello ");
    await rm(path.join(f.root, "media", ...key.split("/")));
    const missing = await f.service.snapshot(scope, context());
    expect(missing.document.assets.find((asset) => asset.id === finished.asset.id)?.missing).toBe(
      true,
    );

    const relink = await f.service.beginMediaImport(scope, context(), {
      name: "clip.mp4",
      mime: "video/mp4",
      bytes: 4,
      assetId: finished.asset.id,
    });
    await f.service.appendMediaImport(
      scope,
      context(),
      relink.uploadId,
      Buffer.from("next").toString("base64"),
    );
    const relinked = await f.service.finishMediaImport(scope, context(), {
      uploadId: relink.uploadId,
      expectedRevision: missing.document.revision,
      mime: "video/mp4",
    });
    expect(relinked.asset.id).toBe(finished.asset.id);
    expect(
      relinked.snapshot.document.assets.find((asset) => asset.id === finished.asset.id)?.missing,
    ).toBe(false);
    expect(relinked.snapshot.document.assets).toHaveLength(1);
  });

  test("set_asset_metadata fills only unknown fields, validates, and keeps revision/history consistent", async () => {
    const f = await fixture();
    const bytes = new Uint8Array([9, 8, 7]);
    const imported = await f.service.importWorkspaceMedia(
      scope,
      context(undefined, { bytes, size: bytes.byteLength, mime: "video/mp4" }),
      1,
      "assets/intro.mp4",
    );
    const id = imported.asset.id;
    let revision = imported.snapshot.document.revision;
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e9]) {
      await expect(
        f.service.setAssetMetadata(scope, context(), revision, id, { duration: bad }),
      ).rejects.toThrow("VIDEO_EDITOR_TIME");
    }
    await expect(
      f.service.setAssetMetadata(scope, context(), revision, "ghost", { duration: 2 }),
    ).rejects.toThrow("VIDEO_EDITOR_ASSET_NOT_FOUND");
    const set = await f.service.setAssetMetadata(scope, context(), revision, id, {
      duration: 2.5,
      width: 640,
      height: 360,
    });
    revision = set.document.revision;
    expect(revision).toBe(imported.snapshot.document.revision + 1);
    expect(set.document.assets.find((a) => a.id === id)).toMatchObject({
      duration: 2.5,
      width: 640,
      height: 360,
    });
    expect(set.undoLabel).toContain("Measure");
    // Recorded values are never overwritten, and a no-op adds no revision.
    const again = await f.service.setAssetMetadata(scope, context(), revision, id, { duration: 9 });
    expect(again.document.revision).toBe(revision);
    expect(again.document.assets.find((a) => a.id === id)?.duration).toBe(2.5);
    // The real length now bounds add_clip.
    await expect(
      f.service.apply(scope, context(), revision, "agent", {
        type: "add_clip",
        trackId: "V1",
        assetId: id,
        start: 0,
        duration: 3,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_MEDIA_RANGE");
    const added = await f.service.apply(scope, context(), revision, "agent", {
      type: "add_clip",
      trackId: "V1",
      assetId: id,
      start: 0,
    });
    expect(added.document.clips[0]?.duration).toBe(2.5);
  });

  test("runs the bounded export lifecycle, reports unknown and accepts the rendered output", async () => {
    const f = await fixture();
    const bytes = new Uint8Array([9, 8, 7]);
    const imported = await f.service.importWorkspaceMedia(
      scope,
      context(undefined, { bytes, size: bytes.byteLength, mime: "video/mp4" }),
      1,
      "assets/intro.mp4",
    );
    await f.service.apply(scope, context(), imported.snapshot.document.revision, "agent", {
      type: "add_clip",
      trackId: "V1",
      assetId: imported.asset.id,
      start: 0,
      duration: 2,
    });
    const current = await f.service.snapshot(scope, context());
    const started = await f.service.startExport(scope, context(), {
      expectedRevision: current.document.revision,
      fps: 30,
      format: "webm",
    });
    expect(started.job.status).toBe("queued");
    await expect(
      f.service.startExport(scope, context(), {
        expectedRevision: current.document.revision,
        fps: 30,
        format: "webm",
      }),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_BUSY");

    const claimed = await f.service.claimExport(scope, context(), started.job.id, "renderer-one");
    expect(claimed.job.status).toBe("rendering");
    expect(claimed.document.clips).toHaveLength(1);
    await f.service.heartbeatExport(scope, context(), started.job.id, "renderer-one", 0.5);
    const upload = await f.service.beginExportUpload(scope, context(), {
      jobId: started.job.id,
      rendererId: "renderer-one",
      name: "video.webm",
      mime: "video/webm",
      bytes: 3,
      duration: 2,
    });
    await f.service.appendExportChunk(
      scope,
      context(),
      upload.uploadId,
      Buffer.from([1, 2, 3]).toString("base64"),
    );
    const completed = await f.service.finishExportUpload(
      scope,
      context(),
      upload.uploadId,
      "renderer-one",
    );
    expect(completed.job.status).toBe("completed");
    expect(completed.job.output?.bytes).toBe(3);
    const outputKey = completed.job.output?.key ?? "";
    const output = await f.service.readMediaChunk(scope, context(), outputKey, 0, 10);
    expect(output.length).toBe(3);

    const f2 = await fixture();
    const bytes2 = new Uint8Array([1]);
    const imported2 = await f2.service.importWorkspaceMedia(
      scope,
      context(undefined, { bytes: bytes2, size: 1, mime: "video/mp4" }),
      1,
      "assets/late.mp4",
    );
    await f2.service.apply(scope, context(), imported2.snapshot.document.revision, "agent", {
      type: "add_clip",
      trackId: "V1",
      assetId: imported2.asset.id,
      start: 0,
      duration: 1,
    });
    const latest = await f2.service.snapshot(scope, context());
    const job = await f2.service.startExport(scope, context(), {
      expectedRevision: latest.document.revision,
      fps: 30,
      format: "webm",
    });
    await f2.service.claimExport(scope, context(), job.job.id, "renderer-two");
    f2.setStamp("2026-10-24T12:10:00.000Z");
    const unknown = await f2.service.getExport(scope, context(), job.job.id);
    expect(unknown.job.status).toBe("unknown");
    const cancelled = await f2.service.cancelExport(scope, context(), job.job.id);
    expect(cancelled.job.status).toBe("cancelled");

    const staleJob = await f2.service.startExport(scope, context(), {
      expectedRevision: latest.document.revision,
      fps: 30,
      format: "webm",
    });
    await f2.service.apply(scope, context(), latest.document.revision, "agent", {
      type: "add_title",
      text: "Changed during queue",
      start: 0,
      duration: 1,
    });
    await expect(
      f2.service.claimExport(scope, context(), staleJob.job.id, "renderer-three"),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_STALE");
    const failed = await f2.service.getExport(scope, context(), staleJob.job.id);
    expect(failed.job.status).toBe("failed");
  });

  test("recovers the previous bounded project file after an interrupted or corrupt write", async () => {
    const f = await fixture();
    const bytes = new Uint8Array([4, 5]);
    await f.service.importWorkspaceMedia(
      scope,
      context(undefined, { bytes, size: bytes.byteLength, mime: "video/mp4" }),
      1,
      "assets/recover.mp4",
    );
    const current = await f.service.snapshot(scope, context());
    await f.service.apply(scope, context(), current.document.revision, "manual", {
      type: "add_title",
      text: "Will be recovered",
      start: 0,
      duration: 1,
    });
    const files = await readdir(path.join(f.root, "projects"));
    const projectFile = files.find(
      (file) => file.endsWith(".json") && !file.includes(".previous."),
    );
    if (!projectFile) throw new Error("missing test project file");
    await writeFile(path.join(f.root, "projects", projectFile), "{not json");
    const recovered = await f.service.snapshot(scope, context());
    expect(recovered.document.assets).toHaveLength(1);
    expect(recovered.document.clips).toHaveLength(0);
  });

  test("persists the canonical document and shared undo/redo history across service instances", async () => {
    const f = await fixture();
    const bytes = new Uint8Array([1, 2]);
    const imported = await f.service.importWorkspaceMedia(
      scope,
      context(undefined, { bytes, size: bytes.byteLength, mime: "video/mp4" }),
      1,
      "assets/persist.mp4",
    );
    await f.service.apply(scope, context(), imported.snapshot.document.revision, "manual", {
      type: "add_title",
      text: "Persisted title",
      start: 0,
      duration: 2,
    });
    const current = await f.service.snapshot(scope, context());
    const undo = await f.service.undo(scope, context(), current.document.revision);
    expect(undo.document.clips).toHaveLength(0);
    expect(undo.canRedo).toBe(true);

    const second = new VideoEditorService({
      projectStore: f.projects,
      mediaStore: f.media,
      now: () => "2026-10-24T12:00:00.000Z",
      id: ids(),
    });
    const reloaded = await second.snapshot(scope, context());
    expect(reloaded.document.assets).toHaveLength(1);
    expect(reloaded.canRedo).toBe(true);
    const redo = await second.redo(scope, context(), reloaded.document.revision);
    expect(redo.document.clips[0]).toMatchObject({ kind: "title" });
  });
});
