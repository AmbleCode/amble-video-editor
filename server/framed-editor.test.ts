import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginHandlerContext, PluginServerContext } from "@amble/plugin/server";
import { createEditorHost, type EditorRpc } from "../client/editor-host";
import {
  answerEditorCall,
  appendEditorUpload,
  beginEditorUpload,
  claimEditorCall,
  findVideoEditorTools,
  finishEditorUpload,
  openEditorProject,
  readEditorChunk,
  runVideoEditorTool,
  saveEditorProject,
} from "../shared/actions/editor";
import { EDITOR_BRIDGE, type PanelMessage } from "../shared/editor-bridge";
import { importEditorDocument } from "../shared/editor-import";
import { defaultEditorDocument, editorDocumentSchema } from "../shared/editor";
import { importedProjectId, registerEditorActions } from "./actions/editor";
import { EditorCalls } from "./editor-calls";
import { EditorProjectStore } from "./editor-project-store";
import { createVideoEditorService } from "./editor-service";

const roots: string[] = [];
const scope = { projectId: "project", workspaceId: "workspace" };
const NOW = "2026-12-01T00:00:00.000Z";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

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

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-framed-editor-"));
  roots.push(root);
  const store = new EditorProjectStore({ root });
  const calls = new EditorCalls({ waitMs: 50 });
  const service = createVideoEditorService({
    dataDirectory: root,
    frozen: async (at, videoId) =>
      calls.isOpen(at) ||
      Object.hasOwn((await store.read(at)).projects, importedProjectId(videoId)),
  });
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  const server = {
    handle: (rpc: { name: string }, handler: (input: unknown, context: unknown) => unknown) => {
      handlers.set(rpc.name, handler);
    },
  } as unknown as Pick<PluginServerContext, "handle">;
  registerEditorActions(server, { service, store, media: service.mediaStore, calls });
  const call =
    <T>(rpc: {
      name: string;
      input: { parse(value: unknown): unknown };
      output: { parse(value: unknown): unknown };
    }) =>
    async (input: unknown): Promise<T> =>
      rpc.output.parse(await handlers.get(rpc.name)!(rpc.input.parse(input), context)) as T;
  const rpc = {
    open: call(openEditorProject),
    begin: call(beginEditorUpload),
    append: call(appendEditorUpload),
    finish: call(finishEditorUpload),
    read: call(readEditorChunk),
    save: call(saveEditorProject),
    claim: call(claimEditorCall),
    answer: call(answerEditorCall),
    find: call<{ status: string; editorOpen: boolean; error?: string }>(findVideoEditorTools),
    run: call<{ status: string; result?: unknown }>(runVideoEditorTool),
  };
  return { root, store, calls, service, rpc: rpc as unknown as typeof rpc & EditorRpc };
}

/** A panel wired to the real handlers, with the frame played by the test. */
function panel(rpc: EditorRpc) {
  const replies = new Map<number, PanelMessage>();
  const posted: PanelMessage[] = [];
  const projects: { notes: string[]; openId: string | null }[] = [];
  const host = createEditorHost({
    scope,
    rpc,
    onProjects: (_list, openId, notes) => projects.push({ openId, notes }),
    post: (message) => {
      posted.push(message);
      if (message.type === "response") replies.set(message.id, message);
    },
  });
  let next = 0;
  async function ask<T>(method: string, params: unknown): Promise<T> {
    const id = ++next;
    await host.receive({
      channel: EDITOR_BRIDGE,
      type: "request",
      id,
      method: method as never,
      params,
    });
    const reply = replies.get(id);
    if (reply?.type !== "response") throw new Error("no reply");
    if (!reply.ok) throw new Error(reply.error);
    return reply.result as T;
  }
  return { host, ask, posted, projects };
}

const projectJson = (id: string, name: string) =>
  JSON.stringify({ version: "1.2.0", project: { id, name } });

describe("framed editor storage", () => {
  test("a new workspace opens empty and writes nothing", async () => {
    const { root, rpc } = await fixture();
    const opened = await panel(rpc).ask("open", {});
    expect(opened).toEqual({ revision: 0, project: null, media: [] });
    expect(await readdir(root)).not.toContain("editor");
  });

  test("saves media and project, and reads the same bytes back", async () => {
    const { rpc } = await fixture();
    const first = panel(rpc);
    const bytes = new Uint8Array(2 * 1024 * 1024 + 7).map((_, index) => index % 251);
    const { key } = await first.ask<{ key: string }>("writeMedia", {
      mediaId: "m1",
      name: "clip.mp4",
      mime: "video/mp4",
      data: bytes.slice().buffer,
    });
    const media = [
      { mediaId: "m1", key, name: "clip.mp4", mime: "video/mp4", bytes: bytes.length },
    ];
    const project = projectJson("p1", "Cut");
    expect(await first.ask("save", { expectedRevision: 0, project, media })).toEqual({
      revision: 1,
    });

    const second = panel(rpc);
    expect(await second.ask("open", {})).toEqual({ revision: 1, project, media });
    const read = await second.ask<ArrayBuffer>("readMedia", { key, bytes: bytes.length });
    expect(Buffer.from(read).equals(Buffer.from(bytes))).toBe(true);
  });

  test("a stale save is refused and a foreign file cannot be named or read", async () => {
    const { rpc } = await fixture();
    const host = panel(rpc);
    const save = (expectedRevision: number) =>
      host.ask("save", { expectedRevision, project: projectJson("p1", "Cut"), media: [] });
    await save(0);
    await expect(save(0)).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
    await expect(
      host.ask("readMedia", { key: "assets/asset_other/secret.mp4", bytes: 1 }),
    ).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
    await expect(
      host.ask("save", {
        expectedRevision: 1,
        project: projectJson("p1", "Cut"),
        media: [
          {
            mediaId: "x",
            key: "assets/asset_other/secret.mp4",
            name: "x",
            mime: "video/mp4",
            bytes: 1,
          },
        ],
      }),
    ).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
  });
});

describe("projects of the earlier editor", () => {
  async function seeded() {
    const built = await fixture();
    const added = await built.service.apply(scope, context, 1, "manual", {
      type: "add_title",
      text: "Hello",
      start: 1,
      duration: 3,
    });
    const projects = path.join(built.root, "projects");
    const file = path.join(projects, (await readdir(projects))[0]!);
    return { ...built, revision: added.document.revision, file };
  }

  test("is converted on opening, without touching the earlier file or saving", async () => {
    const { root, rpc, file } = await seeded();
    const before = await readFile(file, "utf8");
    const host = panel(rpc);
    const opened = await host.ask<{ project: string; revision: number }>("open", {});
    const project = JSON.parse(opened.project);
    expect(project.id).toBe("amble-main");
    expect(project.textClips[0]).toMatchObject({ text: "Hello", startTime: 1, duration: 3 });
    expect(opened.revision).toBe(0);
    expect(await readFile(file, "utf8")).toBe(before);
    expect(await readdir(root)).not.toContain("editor");
  });

  test("becomes read-only in the earlier editor once this one has saved it", async () => {
    const { rpc, service, revision, file } = await seeded();
    const before = await readFile(file, "utf8");
    const host = panel(rpc);
    const opened = await host.ask<{ project: string }>("open", {});
    await host.ask("save", { expectedRevision: 0, project: opened.project, media: [] });
    await expect(service.undo(scope, context, revision)).rejects.toThrow("VIDEO_EDITOR_MOVED");
    expect(await readFile(file, "utf8")).toBe(before);
  });

  test("converts clips so the picture stays where it was", () => {
    const base = defaultEditorDocument(NOW);
    const document = editorDocumentSchema.parse({
      ...base,
      assets: [
        {
          id: "a",
          kind: "video",
          name: "a.mp4",
          mime: "video/mp4",
          bytes: 10,
          duration: 20,
          width: 1920,
          height: 1080,
          missing: false,
          source: { kind: "store", key: "assets/a/a.mp4" },
        },
      ],
      clips: [
        {
          id: "c",
          kind: "media",
          trackId: "V1",
          assetId: "a",
          start: 2,
          duration: 4,
          inPoint: 1,
          opacity: 0.5,
          volume: 0.8,
          muted: false,
          speed: 2,
          transform: { x: 0.25, y: -0.1, scale: 0.5 },
          filters: { brightness: 0.2 },
          keyframes: { "transform.x": [{ t: 0, value: 0.5, easing: "quad-in-out" }] },
        },
      ],
    });
    const { project, media, notes } = importEditorDocument({ id: "amble-main", document, now: 0 });
    expect(media).toEqual([
      { mediaId: "a", key: "assets/a/a.mp4", name: "a.mp4", mime: "video/mp4", bytes: 10 },
    ]);
    expect(notes).toEqual([]);
    const tracks = (project as { timeline: { tracks: { id: string; clips: unknown[] }[] } })
      .timeline.tracks;
    // Titles were drawn over the video before, so their track comes first now.
    expect(tracks.map((track) => track.id)).toEqual(["T1", "A1", "V1"]);
    expect(tracks[2]!.clips[0]).toMatchObject({
      startTime: 2,
      duration: 4,
      inPoint: 1,
      outPoint: 9,
      speed: 2,
      volume: 0.8,
      transform: { position: { x: 480, y: -108 }, scale: { x: 0.5, y: 0.5 }, opacity: 0.5 },
      effects: [{ type: "brightness", params: { value: 20 } }],
      keyframes: [{ property: "position.x", value: 960, easing: "easeInOutQuad" }],
    });
  });
});

describe("agent tool calls", () => {
  test("fail plainly when no editor is open", async () => {
    const { rpc } = await fixture();
    expect(await rpc.find({ ...scope })).toMatchObject({ status: "failed", editorOpen: false });
  });

  test("reach the open editor once and return its answer", async () => {
    const { rpc } = await fixture();
    const host = panel(rpc);
    await host.host.receive({ channel: EDITOR_BRIDGE, type: "ready" });
    await host.host.poll();
    const running = rpc.run({ ...scope, tool: "add_marker", args: { time: 1 } });
    while (!host.posted.some((message) => message.type === "call")) await host.host.poll();
    const call = host.posted.find((message) => message.type === "call")!;
    if (call.type !== "call") throw new Error("unreachable");
    expect(call.call).toEqual({ kind: "run", tool: "add_marker", args: { time: 1 } });
    await host.host.receive({
      channel: EDITOR_BRIDGE,
      type: "answer",
      id: call.id,
      ok: true,
      result: { ok: true },
    });
    expect(await running).toMatchObject({ status: "done", result: { ok: true } });
  });
});
