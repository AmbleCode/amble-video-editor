import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginHandlerContext } from "@amble/plugin/server";
import { VIDEO_EDITOR_SCHEMA_VERSION, type EditorSnapshot } from "../shared/editor";
import { applyTemplate, listTemplates, templateOperations } from "../shared/templates";
import { MediaStore } from "./media-store";
import { ProjectStore } from "./project-store";
import { VideoEditorService } from "./editor-service";

// Stream F: multiple video projects, history jumps, export options, templates, package
// import and thumbnails. Uses real files in a temporary directory.

const scope = { projectId: "project", workspaceId: "workspace" };
const fixture = new URL("./fixtures/project-v1.json", import.meta.url);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function digest(): string {
  return createHash("sha256")
    .update(`${scope.projectId}\u0000${scope.workspaceId}`)
    .digest("hex")
    .slice(0, 32);
}

function context(): PluginHandlerContext {
  return {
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
}

async function setup(options: { v1?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-f-"));
  roots.push(root);
  let counter = 0;
  const id = () => `id${++counter}`;
  let stamp = "2026-11-02T10:00:00.000Z";
  const clock = {
    get: () => stamp,
    tick: () => {
      const next = new Date(Date.parse(stamp) + 60_000).toISOString();
      stamp = next;
      return next;
    },
  };
  const build = () => {
    const media = new MediaStore({ root, id });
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
    return { media, projects, service };
  };
  const original = options.v1 ? await readFile(fixture, "utf8") : null;
  if (original) {
    await mkdir(path.join(root, "projects"), { recursive: true });
    await writeFile(path.join(root, "projects", `${digest()}.json`), original, "utf8");
  }
  return {
    root,
    clock,
    original,
    ...build(),
    rebuild: build,
    file: path.join(root, "projects", `${digest()}.json`),
  };
}

async function upload(
  f: Awaited<ReturnType<typeof setup>>,
  target: typeof scope & { videoProjectId?: string },
  snapshot: EditorSnapshot,
  name: string,
  data: string,
) {
  const begun = await f.service.beginMediaImport(target, context(), {
    name,
    mime: "video/mp4",
    bytes: Buffer.byteLength(data),
  });
  await f.service.appendMediaImport(
    target,
    context(),
    begun.uploadId,
    Buffer.from(data).toString("base64"),
  );
  return f.service.finishMediaImport(target, context(), {
    uploadId: begun.uploadId,
    expectedRevision: snapshot.document.revision,
    mime: "video/mp4",
    duration: 8,
    width: 640,
    height: 360,
  });
}

describe("several video projects per workspace", () => {
  test("existing data is the default project: no index, no rewrite, same path", async () => {
    const f = await setup({ v1: true });
    const list = await f.service.listVideoProjects(scope, context());
    expect(list.active).toBe("main");
    expect(list.projects).toHaveLength(1);
    expect(list.projects[0]).toMatchObject({
      id: "main",
      title: "Launch teaser",
      revision: 4,
      isDefault: true,
      isActive: true,
    });
    const snapshot = await f.service.snapshot(scope, context());
    expect(snapshot.videoProjectId).toBe("main");
    expect(snapshot.document.schemaVersion).toBe(VIDEO_EDITOR_SCHEMA_VERSION);
    expect(snapshot.document.revision).toBe(4);
    expect(await readFile(f.file, "utf8")).toBe(f.original);
    expect((await readdir(path.join(f.root, "projects"))).sort()).toEqual([`${digest()}.json`]);
  });

  test("a workspace with no data lists one empty default without writing anything", async () => {
    const f = await setup();
    const list = await f.service.listVideoProjects(scope, context());
    expect(list.projects).toHaveLength(1);
    expect(list.projects[0]).toMatchObject({ id: "main", title: "Untitled video", clips: 0 });
    await expect(readdir(path.join(f.root, "projects"))).rejects.toThrow();
  });

  test("create, switch and edit keep the other project byte for byte", async () => {
    const f = await setup({ v1: true });
    const created = await f.service.createVideoProject(scope, context(), {
      title: "Second cut",
      activate: true,
    });
    expect(created.videoProjectId).toMatch(/^vp_/);
    expect(created.snapshot.document.title).toBe("Second cut");
    expect(created.snapshot.videoProjectId).toBe(created.videoProjectId);
    expect(await readFile(f.file, "utf8")).toBe(f.original);
    // An unpinned call now acts on the new active project...
    const active = await f.service.snapshot(scope, context());
    expect(active.document.title).toBe("Second cut");
    // ...while a pinned call still reaches the original.
    const pinned = await f.service.snapshot({ ...scope, videoProjectId: "main" }, context());
    expect(pinned.document.title).toBe("Launch teaser");
    expect(pinned.document.revision).toBe(4);
    const edited = await f.service.apply(scope, context(), 1, "agent", {
      type: "set_document",
      title: "Second cut v2",
    });
    expect(edited.document.revision).toBe(2);
    expect(await readFile(f.file, "utf8")).toBe(f.original);
    const reopened = await f.service.openVideoProject(scope, context(), "main");
    expect(reopened.document.title).toBe("Launch teaser");
    expect((await f.service.snapshot(scope, context())).document.revision).toBe(4);
    const list = await f.service.listVideoProjects(scope, context());
    expect(list.projects.map((entry) => entry.title)).toEqual(["Launch teaser", "Second cut v2"]);
    expect(list.active).toBe("main");
  });

  test("the active choice survives a restart; a pinned id that is gone is not found", async () => {
    const f = await setup();
    const created = await f.service.createVideoProject(scope, context(), { activate: true });
    const again = f.rebuild();
    expect((await again.service.snapshot(scope, context())).videoProjectId).toBe(
      created.videoProjectId,
    );
    await expect(
      again.service.snapshot({ ...scope, videoProjectId: "vp_nope" }, context()),
    ).rejects.toThrow("VIDEO_EDITOR_PROJECT_NOT_FOUND");
    await expect(again.service.openVideoProject(scope, context(), "vp_nope")).rejects.toThrow(
      "VIDEO_EDITOR_PROJECT_NOT_FOUND",
    );
  });

  test("a pinned edit is not redirected when another client switches the active project", async () => {
    const f = await setup();
    const first = await f.service.snapshot(scope, context());
    await f.service.createVideoProject(scope, context(), { title: "Other", activate: true });
    const pinned = { ...scope, videoProjectId: first.videoProjectId! };
    const edited = await f.service.apply(pinned, context(), first.document.revision, "manual", {
      type: "set_document",
      title: "Edited the first one",
    });
    expect(edited.document.title).toBe("Edited the first one");
    expect((await f.service.snapshot(scope, context())).document.title).toBe("Other");
  });

  test("rename goes through undo history; delete removes files and media; the last one stays", async () => {
    const f = await setup();
    const first = await f.service.snapshot(scope, context());
    await expect(
      f.service.deleteVideoProject(scope, context(), first.videoProjectId!),
    ).rejects.toThrow("VIDEO_EDITOR_PROJECT_LAST");
    const second = await f.service.createVideoProject(scope, context(), {
      title: "Doomed",
      activate: true,
    });
    const target = { ...scope, videoProjectId: second.videoProjectId };
    const imported = await upload(f, target, second.snapshot, "clip.mp4", "twelve bytes");
    const key = imported.asset.source.kind === "store" ? imported.asset.source.key : "";
    expect(await f.media.has(key)).toBe(true);
    await f.service.setAssetThumbnail(target, context(), imported.asset.id, pngBase64());
    await f.service.renameVideoProject(scope, context(), second.videoProjectId, "Renamed");
    const renamed = await f.service.snapshot(target, context());
    expect(renamed.document.title).toBe("Renamed");
    expect(renamed.undoLabel).toBe("Change project settings");
    const undone = await f.service.undo(target, context(), renamed.document.revision);
    expect(undone.document.title).toBe("Doomed");
    const list = await f.service.deleteVideoProject(scope, context(), second.videoProjectId);
    expect(list.projects.map((entry) => entry.id)).toEqual(["main"]);
    expect(list.active).toBe("main");
    expect(await f.media.has(key)).toBe(false);
    expect(await f.media.has(`assets/${imported.asset.id}/.thumbnail.png`)).toBe(false);
    const names = await readdir(path.join(f.root, "projects"));
    expect(names.some((name) => name.includes(second.videoProjectId))).toBe(false);
  });

  test("a project with an active export cannot be deleted", async () => {
    const f = await setup();
    const second = await f.service.createVideoProject(scope, context(), { activate: true });
    const target = { ...scope, videoProjectId: second.videoProjectId };
    const withClip = await f.service.apply(target, context(), 1, "agent", {
      type: "add_title",
      text: "x",
      start: 0,
      duration: 2,
    });
    await f.service.startExport(target, context(), {
      expectedRevision: withClip.document.revision,
      format: "webm",
    });
    await expect(
      f.service.deleteVideoProject(scope, context(), second.videoProjectId),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_BUSY");
  });

  test("a damaged index is rebuilt from the project files", async () => {
    const f = await setup({ v1: true });
    const created = await f.service.createVideoProject(scope, context(), {
      title: "B",
      activate: true,
    });
    await writeFile(path.join(f.root, "projects", `${digest()}.index.json`), "{broken", "utf8");
    const list = await f.service.listVideoProjects(scope, context());
    expect(list.projects.map((entry) => entry.id).sort()).toEqual(
      ["main", created.videoProjectId].sort(),
    );
    expect(list.active).toBe("main");
    expect(await readFile(f.file, "utf8")).toBe(f.original);
  });

  test("concurrent edits to two projects do not mix", async () => {
    const f = await setup();
    const a = await f.service.snapshot(scope, context());
    const b = await f.service.createVideoProject(scope, context(), { title: "B", activate: false });
    const pa = { ...scope, videoProjectId: a.videoProjectId! };
    const pb = { ...scope, videoProjectId: b.videoProjectId };
    await Promise.all([
      f.service.apply(pa, context(), 1, "manual", { type: "set_document", title: "A2" }),
      f.service.apply(pb, context(), 1, "manual", { type: "set_document", title: "B2" }),
    ]);
    expect((await f.service.snapshot(pa, context())).document.title).toBe("A2");
    expect((await f.service.snapshot(pb, context())).document.title).toBe("B2");
  });

  test("writes stay atomic: no temporary files remain after many operations", async () => {
    const f = await setup();
    await f.service.createVideoProject(scope, context(), { activate: true });
    for (let revision = 1; revision <= 5; revision += 1) {
      await f.service.apply(scope, context(), revision, "manual", {
        type: "set_document",
        title: `T${revision}`,
      });
    }
    const names = await readdir(path.join(f.root, "projects"));
    expect(names.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

function pngBase64(): string {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return Buffer.from([...signature, ...new Array(24).fill(7)]).toString("base64");
}

describe("history panel API", () => {
  async function withEdits(count: number) {
    const f = await setup();
    let revision = 1;
    for (let index = 1; index <= count; index += 1) {
      const snapshot = await f.service.apply(
        scope,
        context(),
        revision,
        index % 2 ? "agent" : "manual",
        {
          type: "add_title",
          text: `Title ${index}`,
          start: index * 3,
          duration: 2,
        },
      );
      revision = snapshot.document.revision;
    }
    return { f, revision };
  }

  test("lists labelled steps with the current position", async () => {
    const { f } = await withEdits(3);
    const history = await f.service.getHistory(scope, context());
    expect(history.current).toBe(3);
    expect(history.entries.map((entry) => entry.label)).toEqual([
      'Add title "Title 1"',
      'Add title "Title 2"',
      'Add title "Title 3"',
    ]);
    expect(history.entries.map((entry) => entry.actor)).toEqual(["agent", "manual", "agent"]);
  });

  test("a jump applies repeated undo or redo atomically and keeps redo reachable", async () => {
    const { f, revision } = await withEdits(4);
    const back = await f.service.jumpHistory(scope, context(), revision, -3);
    expect(back.document.clips).toHaveLength(1);
    expect(back.document.revision).toBe(revision + 3);
    expect(back.canRedo).toBe(true);
    const history = await f.service.getHistory(scope, context());
    expect(history.current).toBe(1);
    expect(history.entries).toHaveLength(4);
    expect(history.entries.map((entry) => entry.label)[3]).toBe('Add title "Title 4"');
    const forward = await f.service.jumpHistory(scope, context(), back.document.revision, 2);
    expect(forward.document.clips).toHaveLength(3);
    expect((await f.service.getHistory(scope, context())).current).toBe(3);
  });

  test("a jump past the end or on a stale revision changes nothing", async () => {
    const { f, revision } = await withEdits(2);
    await expect(f.service.jumpHistory(scope, context(), revision, -3)).rejects.toThrow(
      "VIDEO_EDITOR_HISTORY_RANGE",
    );
    await expect(f.service.jumpHistory(scope, context(), revision, 1)).rejects.toThrow(
      "VIDEO_EDITOR_HISTORY_RANGE",
    );
    await expect(f.service.jumpHistory(scope, context(), revision - 1, -1)).rejects.toThrow(
      "VIDEO_EDITOR_REVISION_CONFLICT",
    );
    expect((await f.service.snapshot(scope, context())).document.revision).toBe(revision);
  });

  test("single undo and redo behave as before, including when empty", async () => {
    const f = await setup();
    const empty = await f.service.undo(scope, context(), 1);
    expect(empty.document.revision).toBe(1);
    expect(empty.canUndo).toBe(false);
  });

  test("the 50 step cap holds across a long session", async () => {
    const f = await setup();
    let revision = 1;
    for (let index = 0; index < 55; index += 1) {
      const next = await f.service.apply(scope, context(), revision, "manual", {
        type: "set_document",
        title: `Name ${index}`,
      });
      revision = next.document.revision;
    }
    const history = await f.service.getHistory(scope, context());
    expect(history.entries).toHaveLength(50);
    expect(history.current).toBe(50);
    const back = await f.service.jumpHistory(scope, context(), revision, -50);
    expect(back.canUndo).toBe(false);
    expect((await f.service.getHistory(scope, context())).entries).toHaveLength(50);
  }, 60_000);

  test("agent and panel share the history: an agent edit appears in the same list", async () => {
    const { f, revision } = await withEdits(1);
    const undone = await f.service.undo(scope, context(), revision);
    const history = await f.service.getHistory(scope, context());
    expect(history.current).toBe(0);
    expect(history.entries).toHaveLength(1);
    expect(undone.canRedo).toBe(true);
  });
});

describe("export options", () => {
  async function ready() {
    const f = await setup();
    const snapshot = await f.service.apply(scope, context(), 1, "agent", {
      type: "add_title",
      text: "Hi",
      start: 0,
      duration: 20,
    });
    return { f, revision: snapshot.document.revision };
  }

  test("a plain request keeps the original job shape", async () => {
    const { f, revision } = await ready();
    const started = await f.service.startExport(scope, context(), {
      expectedRevision: revision,
      format: "webm",
    });
    expect(started.job).toMatchObject({ fps: 30, format: "webm", status: "queued" });
    for (const field of ["preset", "width", "height", "videoBitrate", "audioBitrate", "range"]) {
      expect(started.job).not.toHaveProperty(field);
    }
  });

  test("a preset fills size, fps and bitrates and is stored on the job across a restart", async () => {
    const { f, revision } = await ready();
    const started = await f.service.startExport(scope, context(), {
      expectedRevision: revision,
      format: "mp4",
      preset: "vertical-9x16",
    });
    expect(started.job).toMatchObject({
      preset: "vertical-9x16",
      width: 1080,
      height: 1920,
      fps: 30,
      videoBitrate: 9_000_000,
      audioBitrate: 160_000,
      format: "mp4",
    });
    const fresh = f.rebuild();
    const snapshot = await fresh.service.snapshot(scope, context());
    expect(snapshot.jobs[0]).toMatchObject({
      id: started.job.id,
      preset: "vertical-9x16",
      width: 1080,
    });
    const got = await fresh.service.getExport(scope, context(), started.job.id);
    expect(got.job.height).toBe(1920);
  });

  test("explicit options win over the preset and a range is stored", async () => {
    const { f, revision } = await ready();
    const started = await f.service.startExport(scope, context(), {
      expectedRevision: revision,
      format: "webm",
      preset: "web-720p",
      videoBitrate: 2_500_000,
      fps: 24,
      range: { in: 2, out: 7.5 },
    });
    expect(started.job).toMatchObject({
      width: 1280,
      height: 720,
      fps: 24,
      videoBitrate: 2_500_000,
      audioBitrate: 128_000,
      range: { in: 2, out: 7.5 },
    });
  });

  test.each([
    ["an unknown preset", { preset: "nope" }, "VIDEO_EDITOR_EXPORT_OPTIONS"],
    ["only one dimension", { width: 1280 }, "VIDEO_EDITOR_EXPORT_OPTIONS"],
    ["a size above 4K pixels", { width: 7680, height: 4320 }, "VIDEO_EDITOR_EXPORT_OPTIONS"],
    ["a bitrate below the floor", { videoBitrate: 10 }, "VIDEO_EDITOR_EXPORT_OPTIONS"],
    ["a range past the end", { range: { in: 5, out: 99 } }, "VIDEO_EDITOR_EXPORT_RANGE"],
    ["a range that is too short", { range: { in: 5, out: 5.01 } }, "VIDEO_EDITOR_EXPORT_RANGE"],
  ])("rejects %s", async (_name, options, code) => {
    const { f, revision } = await ready();
    await expect(
      f.service.startExport(scope, context(), {
        expectedRevision: revision,
        format: "webm",
        ...options,
      }),
    ).rejects.toThrow(code);
    expect((await f.service.snapshot(scope, context())).jobs).toHaveLength(0);
  });

  test("a bitrate whose output would exceed the store cap is refused", async () => {
    const f = await setup();
    const long = await f.service.apply(scope, context(), 1, "agent", {
      type: "add_title",
      text: "Long",
      start: 0,
      duration: 600,
    });
    await expect(
      f.service.startExport(scope, context(), {
        expectedRevision: long.document.revision,
        format: "webm",
        videoBitrate: 100_000_000,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_OPTIONS");
  });

  test("a range shortens the length checked against the export limit", async () => {
    const f = await setup();
    const long = await f.service.apply(scope, context(), 1, "agent", {
      type: "add_title",
      text: "Long",
      start: 0,
      duration: 700,
    });
    await expect(
      f.service.startExport(scope, context(), {
        expectedRevision: long.document.revision,
        format: "webm",
      }),
    ).rejects.toThrow("VIDEO_EDITOR_EXPORT_LIMIT");
    const started = await f.service.startExport(scope, context(), {
      expectedRevision: long.document.revision,
      format: "webm",
      range: { in: 100, out: 160 },
    });
    expect(started.job.range).toEqual({ in: 100, out: 160 });
  });
});

describe("templates", () => {
  test("every template applies to an empty project as one undoable step", async () => {
    for (const template of listTemplates()) {
      const f = await setup();
      const snapshot = await f.service.applyTemplate(scope, context(), {
        templateId: template.id,
        expectedRevision: 1,
        applyCanvas: true,
      });
      expect(snapshot.document.clips.filter((clip) => clip.kind === "title")).toHaveLength(
        template.titles,
      );
      if (template.canvas) {
        expect(snapshot.document.width).toBe(template.canvas.width);
        expect(snapshot.document.height).toBe(template.canvas.height);
      }
      expect(snapshot.undoLabel).toBe(`Apply template ${template.name}`);
      const undone = await f.service.undo(scope, context(), snapshot.document.revision);
      expect(undone.document.clips).toHaveLength(0);
      expect(undone.document.width).toBe(1920);
    }
  });

  test("there are between five and eight templates, with unique ids and original titles", () => {
    const templates = listTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(5);
    expect(templates.length).toBeLessThanOrEqual(8);
    expect(new Set(templates.map((entry) => entry.id)).size).toBe(templates.length);
  });

  test("the vertical short template sets a 9:16 canvas and a caption sequence", () => {
    const operations = templateOperations("vertical-short");
    expect(operations[0]).toMatchObject({ type: "set_document", width: 1080, height: 1920 });
    expect(
      operations.filter((operation) => operation.type === "add_title").length,
    ).toBeGreaterThanOrEqual(4);
  });

  test("applyCanvas false keeps the canvas; start offsets titles; occupied tracks are refused", async () => {
    const f = await setup();
    const placed = await f.service.applyTemplate(scope, context(), {
      templateId: "vertical-short",
      expectedRevision: 1,
      applyCanvas: false,
      start: 10,
    });
    expect(placed.document.width).toBe(1920);
    expect(Math.min(...placed.document.clips.map((clip) => clip.start))).toBe(10);
    await expect(
      f.service.applyTemplate(scope, context(), {
        templateId: "vertical-short",
        expectedRevision: placed.document.revision,
        applyCanvas: false,
        start: 10,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_OVERLAP");
    await expect(
      f.service.applyTemplate(scope, context(), {
        templateId: "missing",
        expectedRevision: placed.document.revision,
        applyCanvas: true,
      }),
    ).rejects.toThrow("VIDEO_EDITOR_TEMPLATE_NOT_FOUND");
  });

  test("a project can start from a template and undo returns to the blank page", async () => {
    const f = await setup();
    const created = await f.service.createVideoProject(scope, context(), {
      title: "Reel",
      templateId: "vertical-short",
      activate: true,
    });
    expect(created.snapshot.document).toMatchObject({ title: "Reel", width: 1080, height: 1920 });
    expect(created.snapshot.canUndo).toBe(true);
    const undone = await f.service.undo(scope, context(), created.snapshot.document.revision);
    expect(undone.document.clips).toHaveLength(0);
    expect(undone.document.title).toBe("Reel");
    await expect(
      f.service.createVideoProject(scope, context(), { templateId: "missing", activate: true }),
    ).rejects.toThrow("VIDEO_EDITOR_TEMPLATE_NOT_FOUND");
  });

  test("applyTemplate is pure: the input document is not modified", () => {
    const document = {
      schemaVersion: 2 as const,
      revision: 1,
      title: "t",
      width: 1920,
      height: 1080,
      fps: 30,
      background: "#000000",
      updatedAt: "2026-11-02T00:00:00.000Z",
      assets: [],
      tracks: [{ id: "T1", kind: "title" as const, name: "Titles", muted: false, hidden: false }],
      clips: [],
    };
    let counter = 0;
    const result = applyTemplate(document, "intro-title", {
      now: "2026-11-02T00:00:01.000Z",
      actor: "manual",
      id: () => `c${++counter}`,
    });
    expect(document.clips).toHaveLength(0);
    expect(result.document.clips.length).toBeGreaterThan(0);
  });
});

describe("thumbnails and package import", () => {
  test("a thumbnail is stored beside the asset without touching revision or history", async () => {
    const f = await setup();
    const first = await f.service.snapshot(scope, context());
    const imported = await upload(f, scope, first, "clip.mp4", "payload!");
    const before = await f.service.snapshot(scope, context());
    expect(
      (await f.service.getAssetThumbnail(scope, context(), imported.asset.id)).data,
    ).toBeNull();
    await f.service.setAssetThumbnail(scope, context(), imported.asset.id, pngBase64());
    const after = await f.service.snapshot(scope, context());
    expect(after.document.revision).toBe(before.document.revision);
    expect(after.undoLabel).toBe(before.undoLabel);
    expect((await f.service.getAssetThumbnail(scope, context(), imported.asset.id)).data).toBe(
      pngBase64(),
    );
    await expect(
      f.service.setAssetThumbnail(
        scope,
        context(),
        imported.asset.id,
        Buffer.from("not a png at all!!").toString("base64"),
      ),
    ).rejects.toThrow("VIDEO_EDITOR_THUMBNAIL_INVALID");
    await expect(
      f.service.setAssetThumbnail(scope, context(), "ghost", pngBase64()),
    ).rejects.toThrow("VIDEO_EDITOR_ASSET_NOT_FOUND");
  });

  test("importing a package document remaps assets, keeps missing ones, and clears history", async () => {
    const f = await setup();
    const created = await f.service.createVideoProject(scope, context(), {
      title: "Imported",
      activate: true,
    });
    const target = { ...scope, videoProjectId: created.videoProjectId };
    const uploaded = await upload(f, target, created.snapshot, "kept.mp4", "kept bytes");
    const packaged = {
      schemaVersion: 2,
      revision: 9,
      title: "From a package",
      width: 1280,
      height: 720,
      fps: 25,
      background: "#101010",
      updatedAt: "2026-11-01T00:00:00.000Z",
      assets: [
        {
          id: "oldKept",
          kind: "video",
          name: "kept.mp4",
          mime: "video/mp4",
          bytes: 10,
          duration: 8,
          width: 640,
          height: 360,
          missing: false,
          source: { kind: "store", key: "assets/oldKept/kept.mp4" },
        },
        {
          id: "oldGone",
          kind: "video",
          name: "gone.mp4",
          mime: "video/mp4",
          bytes: 10,
          duration: 5,
          width: 640,
          height: 360,
          missing: false,
          source: { kind: "store", key: "assets/oldGone/gone.mp4" },
        },
      ],
      tracks: [
        { id: "V1", kind: "video", name: "Video 1", muted: false, hidden: false },
        { id: "A1", kind: "audio", name: "Audio 1", muted: false, hidden: false },
        { id: "T1", kind: "title", name: "Titles", muted: false, hidden: false },
      ],
      clips: [
        {
          id: "c1",
          kind: "media",
          trackId: "V1",
          assetId: "oldKept",
          start: 0,
          duration: 4,
          inPoint: 0,
          opacity: 1,
          volume: 1,
          muted: false,
        },
        {
          id: "c2",
          kind: "media",
          trackId: "V1",
          assetId: "oldGone",
          start: 4,
          duration: 4,
          inPoint: 0,
          opacity: 1,
          volume: 1,
          muted: false,
        },
      ],
    };
    const current = await f.service.snapshot(target, context());
    const result = await f.service.importVideoDocument(target, context(), {
      expectedRevision: current.document.revision,
      document: packaged,
      assets: [
        { from: "oldKept", to: uploaded.asset.id },
        { from: "oldGone", to: null },
      ],
    });
    expect(result.document).toMatchObject({ title: "From a package", width: 1280, fps: 25 });
    expect(result.document.assets.map((asset) => asset.id)).not.toContain("oldKept");
    const kept = result.document.assets.find((asset) => asset.name === "kept.mp4")!;
    const gone = result.document.assets.find((asset) => asset.name === "gone.mp4")!;
    expect(kept.id).toBe(uploaded.asset.id);
    expect(kept.missing).toBe(false);
    expect(gone.missing).toBe(true);
    expect(gone.id).not.toBe("oldGone");
    expect(
      result.document.clips.map((clip) => (clip.kind === "media" ? clip.assetId : "")),
    ).toEqual([kept.id, gone.id]);
    expect(result.canUndo).toBe(false);
    expect(result.canRedo).toBe(false);
    expect(result.document.revision).toBeGreaterThan(current.document.revision);
  });

  test("a package document that does not match its mapping or schema is refused", async () => {
    const f = await setup();
    const snapshot = await f.service.snapshot(scope, context());
    await expect(
      f.service.importVideoDocument(scope, context(), {
        expectedRevision: snapshot.document.revision,
        document: { nonsense: true },
        assets: [],
      }),
    ).rejects.toThrow("VIDEO_EDITOR_PACKAGE_INVALID");
    await expect(
      f.service.importVideoDocument(scope, context(), {
        expectedRevision: snapshot.document.revision,
        document: {
          ...snapshot.document,
          assets: [
            {
              id: "a",
              kind: "video",
              name: "a.mp4",
              mime: "video/mp4",
              bytes: 1,
              duration: 1,
              width: 1,
              height: 1,
              missing: false,
              source: { kind: "store", key: "k" },
            },
          ],
        },
        assets: [],
      }),
    ).rejects.toThrow("VIDEO_EDITOR_PACKAGE_INVALID");
  });

  test("the stored index file is small plain JSON next to the default project", async () => {
    const f = await setup();
    await f.service.createVideoProject(scope, context(), { activate: false });
    const index = path.join(f.root, "projects", `${digest()}.index.json`);
    expect((await stat(index)).size).toBeLessThan(2048);
    expect(JSON.parse(await readFile(index, "utf8"))).toMatchObject({ version: 1, active: "main" });
  });
});
