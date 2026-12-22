import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginHandlerContext, PluginServerContext } from "@amble/plugin/server";
import {
  answerEditorCall,
  appendEditorUpload,
  beginEditorUpload,
  claimEditorCall,
  findVideoEditorTools,
  finishEditorUpload,
  getVideoEditorResult,
  openEditorProject,
  readEditorChunk,
  runVideoEditorTool,
  saveEditorProject,
} from "../shared/actions/editor";
import { importedProjectId, registerEditorActions } from "./actions/editor";
import { EditorCalls } from "./editor-calls";
import { EditorProjectStore } from "./editor-project-store";
import { createVideoEditorService } from "./editor-service";

const roots: string[] = [];
const scope = { projectId: "project", workspaceId: "workspace" };
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const contextFor = (workspaceId: string, projectId = scope.projectId, archivingAt: string | null = null) =>
  ({
    paseo: {
      workspaces: {
        ref: () => ({ refresh: async () => ({ id: workspaceId, projectId, archivingAt }) }),
      },
    },
  }) as unknown as PluginHandlerContext;

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "amble-editor-actions-"));
  roots.push(root);
  const store = new EditorProjectStore({ root });
  const calls = new EditorCalls({ waitMs: 20 });
  const service = createVideoEditorService({
    dataDirectory: root,
    frozen: async (at, videoId) =>
      calls.isOpen(at) ||
      Object.hasOwn((await store.read(at)).projects, importedProjectId(videoId)),
  });
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  registerEditorActions(
    {
      handle: (rpc: { name: string }, handler: (input: unknown, context: unknown) => unknown) => {
        handlers.set(rpc.name, handler);
      },
    } as unknown as Pick<PluginServerContext, "handle">,
    { service, store, media: service.mediaStore, calls },
  );
  let current = contextFor(scope.workspaceId);
  const call =
    <T = any>(rpc: { name: string; input: { parse(value: unknown): unknown }; output: { parse(value: unknown): unknown } }) =>
    async (input: unknown): Promise<T> =>
      rpc.output.parse(await handlers.get(rpc.name)!(rpc.input.parse(input), current)) as T;
  return {
    root,
    store,
    calls,
    service,
    handlers,
    as: (context: PluginHandlerContext) => (current = context),
    rpc: {
      open: call(openEditorProject),
      begin: call(beginEditorUpload),
      append: call(appendEditorUpload),
      finish: call(finishEditorUpload),
      read: call(readEditorChunk),
      save: call(saveEditorProject),
      claim: call(claimEditorCall),
      answer: call(answerEditorCall),
      find: call(findVideoEditorTools),
      run: call(runVideoEditorTool),
      result: call(getVideoEditorResult),
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Uploads bytes through begin/append/finish and returns the stored key. */
async function upload(f: Fixture, name: string, bytes: Uint8Array, exportFile = false) {
  const begun = await f.rpc.begin({ ...scope, name, bytes: bytes.length, ...(exportFile ? { export: true } : {}) });
  await f.rpc.append({ ...scope, uploadId: begun.uploadId, data: Buffer.from(bytes).toString("base64") });
  return f.rpc.finish({ ...scope, uploadId: begun.uploadId });
}

describe("editor RPCs: workspace access", () => {
  test("every handler refuses a workspace the caller does not own", async () => {
    const f = await fixture();
    f.as(contextFor("someone-else"));
    const inputs: Record<string, unknown> = {
      open: { ...scope },
      begin: { ...scope, name: "a.mp4", bytes: 1 },
      append: { ...scope, uploadId: "u", data: "AA==" },
      finish: { ...scope, uploadId: "u" },
      read: { ...scope, key: "assets/x", offset: 0 },
      save: { ...scope, expectedRevision: 0, editorProjectId: "p1", name: "n", projectKey: "k", media: [] },
      claim: { ...scope },
      answer: { ...scope, id: "c", ok: true, result: "{}" },
      find: { ...scope },
      run: { ...scope, tool: "t", args: {} },
      result: { ...scope, callId: "c" },
    };
    for (const [name, input] of Object.entries(inputs)) {
      await expect((f.rpc as Record<string, (input: unknown) => Promise<unknown>>)[name]!(input), name).rejects.toThrow();
    }
    // Nothing was written for the real workspace.
    expect((await f.store.read(scope)).revision).toBe(0);
    expect(f.calls.isOpen(scope)).toBe(false);
  });

  test("a workspace that belongs to a different project is refused too", async () => {
    const f = await fixture();
    f.as(contextFor(scope.workspaceId, "another-project"));
    await expect(f.rpc.open({ ...scope })).rejects.toThrow();
  });

  test("input is validated before any handler runs", () => {
    expect(() => beginEditorUpload.input.parse({ ...scope, name: "a", bytes: 0 })).toThrow();
    expect(() => beginEditorUpload.input.parse({ ...scope, name: "a", bytes: 512 * 1024 * 1024 + 1 })).toThrow();
    expect(() => beginEditorUpload.input.parse({ ...scope, name: "", bytes: 1 })).toThrow();
    expect(() => beginEditorUpload.input.parse({ ...scope, name: "a", bytes: 1, extra: 1 })).toThrow();
    expect(() => readEditorChunk.input.parse({ ...scope, key: "k", offset: -1 })).toThrow();
    expect(() => saveEditorProject.output.parse({ revision: 0 })).toThrow();
    expect(() => appendEditorUpload.input.parse({ ...scope, uploadId: "u", data: "" })).toThrow();
    expect(() => answerEditorCall.input.parse({ ...scope, id: "c", ok: true, result: "x".repeat(1_500_001) })).toThrow();
  });
});

describe("editor RPCs: storage", () => {
  test("a new workspace opens with nothing and no project", async () => {
    const f = await fixture();
    expect(await f.rpc.open({ ...scope })).toEqual({
      revision: 0,
      editorProjectId: null,
      project: null,
      imported: null,
      media: [],
      projects: [],
    });
  });

  test("upload, save, open and chunked read round trip the same bytes", async () => {
    const f = await fixture();
    const bytes = new Uint8Array(1_000_000).map((_, index) => (index * 7) % 256);
    const media = await upload(f, "clip.mp4", bytes);
    expect(media.bytes).toBe(bytes.length);
    const projectBytes = new TextEncoder().encode(JSON.stringify({ hello: "world" }));
    const project = await upload(f, "project.json", projectBytes);
    const saved = await f.rpc.save({
      ...scope,
      expectedRevision: 0,
      editorProjectId: "e1",
      name: "My cut",
      projectKey: project.key,
      media: [{ mediaId: "m1", key: media.key, name: "clip.mp4", mime: "video/mp4", bytes: bytes.length }],
    });
    expect(saved).toEqual({ revision: 1 });
    const opened = await f.rpc.open({ ...scope });
    expect(opened).toMatchObject({
      revision: 1,
      editorProjectId: "e1",
      project: { key: project.key, bytes: projectBytes.length },
      projects: [{ id: "e1", name: "My cut" }],
    });
    // Read the media back in chunks until eof.
    const parts: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const chunk = await f.rpc.read({ ...scope, key: media.key, offset });
      const piece = Buffer.from(chunk.data, "base64");
      parts.push(piece);
      offset += piece.length;
      if (chunk.eof) break;
      expect(piece.length).toBeGreaterThan(0);
    }
    expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true);
  });

  test("save refuses keys that were never uploaded by this workspace, and a stale revision", async () => {
    const f = await fixture();
    const file = await upload(f, "project.json", new Uint8Array([1, 2, 3]));
    const base = { ...scope, editorProjectId: "e1", name: "n", media: [] };
    await expect(f.rpc.save({ ...base, expectedRevision: 0, projectKey: "assets/never-uploaded" })).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
    await expect(
      f.rpc.save({
        ...base,
        expectedRevision: 0,
        projectKey: file.key,
        media: [{ mediaId: "m", key: "assets/other/secret.mp4", name: "x", mime: "video/mp4", bytes: 1 }],
      }),
    ).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
    expect((await f.store.read(scope)).revision).toBe(0);
    await f.rpc.save({ ...base, expectedRevision: 0, projectKey: file.key });
    await expect(f.rpc.save({ ...base, expectedRevision: 0, projectKey: file.key })).rejects.toThrow("VIDEO_EDITOR_REVISION_CONFLICT");
  });

  test("reading a key the workspace never saved is refused", async () => {
    const f = await fixture();
    await expect(f.rpc.read({ ...scope, key: "assets/nope", offset: 0 })).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
  });

  test("a second workspace cannot read or save the first one's uploads", async () => {
    const f = await fixture();
    const file = await upload(f, "project.json", new Uint8Array([9, 9, 9]));
    await f.rpc.save({ ...scope, expectedRevision: 0, editorProjectId: "e1", name: "n", projectKey: file.key, media: [] });
    const second = { projectId: "project", workspaceId: "second" };
    f.as(contextFor("second"));
    await expect(f.rpc.read({ ...second, key: file.key, offset: 0 })).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
    await expect(
      f.rpc.save({ ...second, expectedRevision: 0, editorProjectId: "e2", name: "n", projectKey: file.key, media: [] }),
    ).rejects.toThrow("VIDEO_EDITOR_MEDIA_KEY");
  });

  test("open picks the requested project, falls back to the current one when it is unknown", async () => {
    const f = await fixture();
    for (const [index, id] of ["e1", "e2"].entries()) {
      const file = await upload(f, `${id}.json`, new Uint8Array([index + 1]));
      await f.rpc.save({ ...scope, expectedRevision: index, editorProjectId: id, name: id, projectKey: file.key, media: [] });
    }
    expect((await f.rpc.open({ ...scope })).editorProjectId).toBe("e2");
    expect((await f.rpc.open({ ...scope, editorProjectId: "e1" })).editorProjectId).toBe("e1");
    expect((await f.rpc.open({ ...scope, editorProjectId: "ghost" })).editorProjectId).toBe("e2");
  });

  test("an export upload finishes with a path on disk, a media upload does not", async () => {
    const f = await fixture();
    const render = await upload(f, "out.mp4", new Uint8Array([1, 2, 3, 4]), true);
    expect(render.key.startsWith("exports/")).toBe(true);
    expect(render.path).toBeDefined();
    expect([...(await readFile(render.path!))]).toEqual([1, 2, 3, 4]);
    const plain = await upload(f, "a.mp4", new Uint8Array([1]));
    expect(plain.path).toBeUndefined();
  });

  test("an upload cannot grow past the size it announced", async () => {
    const f = await fixture();
    const begun = await f.rpc.begin({ ...scope, name: "a.mp4", bytes: 2 });
    await expect(
      f.rpc.append({ ...scope, uploadId: begun.uploadId, data: Buffer.from([1, 2, 3]).toString("base64") }),
    ).rejects.toThrow();
  });
});

describe("editor RPCs: agent tool calls", () => {
  test("find and run fail clearly without an open panel and queue nothing", async () => {
    const f = await fixture();
    expect(await f.rpc.find({ ...scope, query: "marker" })).toMatchObject({ status: "failed", editorOpen: false });
    expect(await f.rpc.run({ ...scope, tool: "t", args: {} })).toMatchObject({ status: "failed", editorOpen: false });
    expect(await f.rpc.claim({ ...scope })).toEqual({ call: null });
  });

  test("claim, answer and result form the full cycle, and waiting calls can be polled", async () => {
    const f = await fixture();
    await f.rpc.claim({ ...scope });
    const running = f.rpc.run({ ...scope, tool: "add_marker", args: { time: 2 } });
    let claimed = (await f.rpc.claim({ ...scope })).call;
    while (!claimed) claimed = (await f.rpc.claim({ ...scope })).call;
    expect(claimed).toMatchObject({ kind: "run", tool: "add_marker", args: { time: 2 } });
    // Nobody can claim it twice.
    expect((await f.rpc.claim({ ...scope })).call).toBeNull();
    // The short wait ends before an answer: the agent gets "waiting" and polls.
    const first = await running;
    expect(first.status).toBe("waiting");
    expect(await f.rpc.result({ ...scope, callId: first.callId })).toMatchObject({ status: "waiting" });
    expect(await f.rpc.answer({ ...scope, id: claimed.id, ok: true, result: JSON.stringify({ id: "m1" }) })).toEqual({ accepted: true });
    expect(await f.rpc.answer({ ...scope, id: claimed.id, ok: true, result: "{}" })).toEqual({ accepted: false });
    expect(await f.rpc.result({ ...scope, callId: first.callId })).toMatchObject({ status: "done", result: { id: "m1" } });
  });

  test("results of another workspace's calls are unknown, and unknown ids fail", async () => {
    const f = await fixture();
    await f.rpc.claim({ ...scope });
    const reply = await f.rpc.find({ ...scope });
    f.as(contextFor("second"));
    await expect(f.rpc.result({ projectId: "project", workspaceId: "second", callId: reply.callId })).rejects.toThrow("VIDEO_EDITOR_CALL_UNKNOWN");
    f.as(contextFor(scope.workspaceId));
    await expect(f.rpc.result({ ...scope, callId: "nope" })).rejects.toThrow("VIDEO_EDITOR_CALL_UNKNOWN");
  });
});
