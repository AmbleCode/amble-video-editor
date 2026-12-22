import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginHandlerContext, PluginServerContext } from "@amble/plugin/server";
import * as actions from "../shared/actions";
import { registerVideoEditorActions } from "./actions";
import { createVideoEditorService } from "./editor-service";

const roots: string[] = [];
const scope = { projectId: "project", workspaceId: "workspace" };
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const context = (file?: { bytes: Uint8Array; size: number; mime: string }) =>
  ({
    paseo: {
      workspaces: {
        ref: () => ({ refresh: async () => ({ id: scope.workspaceId, projectId: scope.projectId, archivingAt: null }) }),
      },
      ...(file ? { files: { read: async () => file } } : {}),
    },
  }) as unknown as PluginHandlerContext;

type Rpc = { name: string; input: { parse(value: unknown): unknown }; output: { parse(value: unknown): unknown } };

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-agent-tools-"));
  roots.push(root);
  const service = createVideoEditorService({ dataDirectory: root });
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  registerVideoEditorActions(
    { handle: (rpc: { name: string }, handler: (input: unknown, context: unknown) => unknown) => void handlers.set(rpc.name, handler) } as unknown as Pick<PluginServerContext, "handle">,
    service,
  );
  let file: { bytes: Uint8Array; size: number; mime: string } | undefined;
  const call = async (rpc: Rpc, input: Record<string, unknown> = {}): Promise<any> =>
    rpc.output.parse(await handlers.get(rpc.name)!(rpc.input.parse({ ...scope, ...input }), context(file)));
  return { handlers, call, setFile: (value: typeof file) => (file = value), service };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function projectWithClip(f: Fixture) {
  f.setFile({ bytes: new Uint8Array([1, 2, 3]), size: 3, mime: "video/mp4" });
  const imported = await f.call(actions.importWorkspaceMedia, { expectedRevision: 1, path: "clips/a.mp4" });
  const snapshot = await f.call(actions.applyVideoEdit, {
    expectedRevision: imported.snapshot.document.revision,
    operation: { type: "add_clip", trackId: "V1", assetId: imported.asset.id, start: 0, duration: 10 },
  });
  return { asset: imported.asset, snapshot };
}

describe("registration", () => {
  test("every RPC contract the package declares has a handler", async () => {
    const f = await fixture();
    const rpcs = (Object.values(actions) as unknown[]).filter((value): value is Rpc => typeof value === "object" && value !== null && "name" in value && "input" in value && "output" in value);
    expect(rpcs.length).toBeGreaterThan(30);
    const names = rpcs.map((rpc) => rpc.name);
    expect(new Set(names).size).toBe(names.length);
    // Caption RPCs need a store; without one they are the only unhandled contracts.
    const missing = names.filter((name) => !f.handlers.has(name));
    expect(missing.sort()).toEqual(
      ["cancel_caption_model_download", "delete_caption_model", "get_caption_status", "read_caption_asset", "start_caption_model_download"].sort(),
    );
  });
});

describe("agent tools over the RPCs", () => {
  test("an edit needs the current revision and reports a conflict otherwise", async () => {
    const f = await fixture();
    const op = { type: "add_title", text: "Hi", start: 0, duration: 2 };
    const first = await f.call(actions.applyVideoEdit, { expectedRevision: 1, operation: op });
    expect(first.document.revision).toBe(2);
    expect(first.canUndo).toBe(true);
    await expect(f.call(actions.applyVideoEdit, { expectedRevision: 1, operation: { ...op, start: 5 } })).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
    expect((await f.call(actions.getVideoEditor)).document.clips).toHaveLength(1);
  });

  test("a malformed operation is rejected by the contract before it reaches the document", async () => {
    const f = await fixture();
    const bad = [
      { type: "add_title", text: "", start: 0, duration: 2 },
      { type: "add_title", text: "x", start: -1, duration: 2 },
      { type: "no_such_operation" },
      { type: "reframe_project", ratio: "7:3", fit: "cover" },
      { type: "add_title", text: "x", start: 0, duration: 2, surprise: true },
    ];
    for (const operation of bad) {
      expect(() => actions.applyVideoEdit.input.parse({ ...scope, expectedRevision: 1, operation }), JSON.stringify(operation)).toThrow();
    }
    expect(() => actions.applyVideoEdit.input.parse({ ...scope, expectedRevision: 0, operation: bad[0] })).toThrow();
    expect(() => actions.applyVideoEdit.input.parse({ ...scope, expectedRevision: 1.5, operation: { type: "batch", operations: [] } })).toThrow();
  });

  test("a rejected edit leaves the project, revision and history untouched", async () => {
    const f = await fixture();
    const before = await f.call(actions.getVideoEditor);
    await expect(
      f.call(actions.applyVideoEdit, { expectedRevision: 1, operation: { type: "remove_clip", clipId: "ghost" } }),
    ).rejects.toThrow("VIDEO_EDITOR_CLIP_NOT_FOUND");
    expect(await f.call(actions.getVideoEditor)).toEqual(before);
  });

  test("reframe through the RPC is one undo step and undo/redo walk back and forth", async () => {
    const f = await fixture();
    const { snapshot } = await projectWithClip(f);
    const revision = snapshot.document.revision;
    const reframed = await f.call(actions.applyVideoEdit, {
      expectedRevision: revision,
      operation: { type: "reframe_project", ratio: "9:16", fit: "cover" },
    });
    expect([reframed.document.width, reframed.document.height]).toEqual([1080, 1920]);
    const undone = await f.call(actions.undoVideoEdit, { expectedRevision: reframed.document.revision });
    expect([undone.document.width, undone.document.height]).toEqual([1920, 1080]);
    expect(undone.document.clips).toEqual(snapshot.document.clips);
    const redone = await f.call(actions.redoVideoEdit, { expectedRevision: undone.document.revision });
    expect([redone.document.width, redone.document.height]).toEqual([1080, 1920]);
    // Redo with nothing left to redo is a quiet no-op.
    const again = await f.call(actions.redoVideoEdit, { expectedRevision: redone.document.revision });
    expect(again.document).toEqual(redone.document);
    expect(again.canRedo).toBe(false);
  });

  test("remove_silences through the RPC cuts, labels the step and undoes as a whole", async () => {
    const f = await fixture();
    const { snapshot } = await projectWithClip(f);
    const cut = await f.call(actions.applyVideoEdit, {
      expectedRevision: snapshot.document.revision,
      operation: { type: "remove_silences", clipId: snapshot.document.clips[0].id, spans: [{ start: 2, end: 3 }, { start: 6, end: 8 }] },
    });
    expect(cut.document.clips).toHaveLength(3);
    const history = await f.call(actions.getVideoHistory);
    expect(history.entries.at(-1).label).toMatch(/^Remove 2 silences \(3\.0s\)$/);
    const back = await f.call(actions.undoVideoEdit, { expectedRevision: cut.document.revision });
    expect(back.document.clips).toEqual(snapshot.document.clips);
  });

  test("get_video_clip and list_video_clips agree with the document", async () => {
    const f = await fixture();
    const { snapshot, asset } = await projectWithClip(f);
    const id = snapshot.document.clips[0].id;
    const one = await f.call(actions.getVideoClip, { clipId: id });
    expect(one.clip.id).toBe(id);
    expect(one.asset.id).toBe(asset.id);
    expect(one.track.id).toBe("V1");
    await expect(f.call(actions.getVideoClip, { clipId: "ghost" })).rejects.toThrow("VIDEO_EDITOR_CLIP_NOT_FOUND");
    const listed = await f.call(actions.listVideoClips);
    expect(listed).toMatchObject({ total: 1, revision: snapshot.document.revision });
    expect(listed.clips[0]).toMatchObject({ id, kind: "media", label: "a.mp4", start: 0, end: 10 });
    expect((await f.call(actions.listVideoClips, { kind: "title" })).total).toBe(0);
    expect((await f.call(actions.listVideoClips, { from: 10 })).total).toBe(0);
    expect((await f.call(actions.listVideoClips, { to: 0 })).total).toBe(0);
    expect((await f.call(actions.listVideoClips, { limit: 1 })).clips).toHaveLength(1);
  });

  test("capabilities can return one operation's schema, and refuse an unknown one", async () => {
    const f = await fixture();
    const plain = await f.call(actions.getVideoCapabilities);
    expect(plain.operationSchema).toBeUndefined();
    const withSchema = await f.call(actions.getVideoCapabilities, { operation: "remove_silences" });
    expect(JSON.stringify(withSchema.operationSchema)).toContain("spans");
    await expect(f.call(actions.getVideoCapabilities, { operation: "nope" })).rejects.toThrow("VIDEO_EDITOR_OPERATION_UNKNOWN");
  });
});

describe("projects, templates and history over the RPCs", () => {
  test("create from a template, switch, rename and delete leave the others alone", async () => {
    const f = await fixture();
    const templates = await f.call(actions.listVideoTemplates);
    expect(templates.templates.length).toBeGreaterThanOrEqual(5);
    const created = await f.call(actions.createVideoProject, { title: "Second", templateId: "countdown" });
    expect(created.snapshot.document.title).toBe("Second");
    expect(created.snapshot.document.clips.length).toBe(4);
    const list = await f.call(actions.listVideoProjects);
    expect(list.projects).toHaveLength(2);
    expect(list.active).toBe(created.videoProjectId);
    const first = list.projects.find((project: { id: string }) => project.id !== created.videoProjectId);
    const reopened = await f.call(actions.openVideoProject, { videoProjectId: first.id });
    expect(reopened.document.clips).toHaveLength(0);
    const renamed = await f.call(actions.renameVideoProject, { videoProjectId: created.videoProjectId, title: "Renamed" });
    expect(renamed.projects.find((project: { id: string }) => project.id === created.videoProjectId).title).toBe("Renamed");
    const deleted = await f.call(actions.deleteVideoProject, { videoProjectId: created.videoProjectId });
    expect(deleted.projects).toHaveLength(1);
    await expect(f.call(actions.openVideoProject, { videoProjectId: created.videoProjectId })).rejects.toThrow();
    await expect(f.call(actions.createVideoProject, { templateId: "no-such" })).rejects.toThrow();
  });

  test("apply_template is one history step, jump_video_history walks it back, bad jumps change nothing", async () => {
    const f = await fixture();
    const applied = await f.call(actions.applyVideoTemplate, { templateId: "intro-title", expectedRevision: 1 });
    expect(applied.document.clips).toHaveLength(2);
    const history = await f.call(actions.getVideoHistory);
    expect(history.entries.at(-1).label).toBe("Apply template Intro title");
    await expect(f.call(actions.applyVideoTemplate, { templateId: "intro-title", expectedRevision: 1 })).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
    expect(() => actions.jumpVideoHistory.input.parse({ ...scope, expectedRevision: 1, steps: 0 })).toThrow();
    expect(() => actions.jumpVideoHistory.input.parse({ ...scope, expectedRevision: 1, steps: 51 })).toThrow();
    await expect(f.call(actions.jumpVideoHistory, { expectedRevision: applied.document.revision, steps: -5 })).rejects.toThrow();
    const jumped = await f.call(actions.jumpVideoHistory, { expectedRevision: applied.document.revision, steps: -1 });
    expect(jumped.document.clips).toHaveLength(0);
    expect(jumped.canRedo).toBe(true);
  });

  test("a project pinned by videoProjectId is edited even when another is active", async () => {
    const f = await fixture();
    const created = await f.call(actions.createVideoProject, { title: "B", activate: false });
    const list = await f.call(actions.listVideoProjects);
    expect(list.active).not.toBe(created.videoProjectId);
    const edited = await f.call(actions.applyVideoEdit, {
      videoProjectId: created.videoProjectId,
      expectedRevision: 1,
      operation: { type: "add_title", text: "B title", start: 0, duration: 1 },
    });
    expect(edited.document.title).toBe("B");
    expect((await f.call(actions.getVideoEditor)).document.clips).toHaveLength(0);
  });
});

describe("export RPCs", () => {
  test("start, claim, fail and read back the failure; a failed job frees the slot", async () => {
    const f = await fixture();
    const { snapshot } = await projectWithClip(f);
    const started = await f.call(actions.startVideoExport, { expectedRevision: snapshot.document.revision, format: "mp4", preset: "youtube-1080p", range: { in: 1, out: 4 } });
    expect(started.job).toMatchObject({ status: "queued", format: "mp4", preset: "youtube-1080p", range: { in: 1, out: 4 } });
    await f.call(actions.claimVideoExport, { jobId: started.job.id, rendererId: "renderer-one" });
    const failed = await f.call(actions.failVideoExport, { jobId: started.job.id, rendererId: "renderer-one", error: "VIDEO_EDITOR_RENDER_FAILED" });
    expect(failed.job.status).toBe("failed");
    expect((await f.call(actions.getVideoExport, { jobId: started.job.id })).job.status).toBe("failed");
    await expect(f.call(actions.heartbeatVideoExport, { jobId: started.job.id, rendererId: "renderer-one", progress: 0.5 })).rejects.toThrow("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
    await expect(f.call(actions.startVideoExport, { expectedRevision: snapshot.document.revision, format: "webm" })).resolves.toBeDefined();
  });

  test("export option bounds are enforced by the contract", () => {
    const base = { ...scope, expectedRevision: 1, format: "webm" };
    for (const extra of [{ width: 100, height: 100 }, { videoBitrate: 1 }, { audioBitrate: 1_000_000 }, { range: { in: 2, out: 1, extra: 1 } }, { fps: 120 }, { preset: "Bad Preset" }])
      expect(() => actions.startVideoExport.input.parse({ ...base, ...extra }), JSON.stringify(extra)).toThrow();
    expect(() => actions.startVideoExport.input.parse({ ...base, format: "gif" })).toThrow();
  });
});
