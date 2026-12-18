import {
  EDITOR_BRIDGE,
  type EditorHostMethod,
  type EditorHostMethods,
  type EditorOpenReply,
  type EditorSaveRequest,
  type FrameMessage,
  type PanelMessage,
} from "../shared/editor-bridge";

/**
 * The panel's side of shared/editor-bridge.ts, free of React so it can be tested: it moves the
 * frame's files to and from the workspace's computer and hands agent calls to the frame.
 */
export interface EditorScope {
  projectId: string;
  workspaceId: string;
}

export interface EditorRpc {
  open(input: EditorScope & { editorProjectId?: string }): Promise<{
    revision: number;
    editorProjectId: string | null;
    project: { key: string; bytes: number } | null;
    imported: { project: string; notes: string[] } | null;
    media: EditorOpenReply["media"];
    projects: { id: string; name: string }[];
  }>;
  begin(
    input: EditorScope & { name: string; bytes: number; export?: boolean },
  ): Promise<{ uploadId: string; key: string }>;
  append(input: EditorScope & { uploadId: string; data: string }): Promise<unknown>;
  finish(input: EditorScope & { uploadId: string }): Promise<{ key: string; path?: string }>;
  read(
    input: EditorScope & { key: string; offset: number },
  ): Promise<{ data: string; eof: boolean }>;
  save(
    input: EditorScope & {
      expectedRevision: number;
      editorProjectId: string;
      name: string;
      projectKey: string;
      media: EditorOpenReply["media"];
    },
  ): Promise<{ revision: number }>;
  claim(input: EditorScope): Promise<{
    call: {
      id: string;
      kind: "list" | "run";
      query?: string;
      tool?: string;
      args?: Record<string, unknown>;
    } | null;
  }>;
  answer(input: EditorScope & { id: string; ok: boolean; result: string }): Promise<unknown>;
}

const UPLOAD_CHUNK = 768 * 1024;
const MAX_RESULT = 1_400_000;

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

export function createEditorHost(input: {
  rpc: EditorRpc;
  scope: EditorScope;
  /** The video project to open; the last one used when absent. */
  editorProjectId?: string;
  /** What can be opened here, which one is, and what an import could not bring over. */
  onProjects?(
    projects: { id: string; name: string }[],
    openId: string | null,
    notes: string[],
  ): void;
  post(message: PanelMessage, transfer?: ArrayBuffer[]): void;
  onStatus?(state: "ready" | "saved" | "saving" | "failed"): void;
}) {
  const { rpc, scope, post } = input;
  let ready = false;

  async function upload(name: string, bytes: Uint8Array, render = false) {
    const { uploadId, key } = await rpc.begin({
      ...scope,
      name,
      bytes: bytes.byteLength,
      ...(render ? { export: true } : {}),
    });
    for (let at = 0; at < bytes.byteLength; at += UPLOAD_CHUNK) {
      await rpc.append({
        ...scope,
        uploadId,
        data: toBase64(bytes.subarray(at, at + UPLOAD_CHUNK)),
      });
    }
    const done = await rpc.finish({ ...scope, uploadId });
    return { key, path: done.path };
  }

  async function download(key: string): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    for (;;) {
      const chunk = await rpc.read({ ...scope, key, offset });
      const bytes = fromBase64(chunk.data);
      chunks.push(bytes);
      offset += bytes.length;
      if (chunk.eof) break;
      if (!bytes.length) throw new Error("VIDEO_EDITOR_MEDIA_RANGE");
    }
    const whole = new Uint8Array(offset);
    let at = 0;
    for (const bytes of chunks) {
      whole.set(bytes, at);
      at += bytes.length;
    }
    return whole;
  }

  const methods: {
    [M in EditorHostMethod]: (
      params: EditorHostMethods[M]["params"],
    ) => Promise<EditorHostMethods[M]["result"]>;
  } = {
    open: async () => {
      const reply = await rpc.open({
        ...scope,
        ...(input.editorProjectId ? { editorProjectId: input.editorProjectId } : {}),
      });
      input.onProjects?.(reply.projects, reply.editorProjectId, reply.imported?.notes ?? []);
      const project = reply.project
        ? new TextDecoder().decode(await download(reply.project.key))
        : (reply.imported?.project ?? null);
      return { revision: reply.revision, project, media: reply.media };
    },
    save: async (params: EditorSaveRequest) => {
      const saved = JSON.parse(params.project) as {
        id?: unknown;
        name?: unknown;
        project?: unknown;
      };
      const project = (saved.project ?? saved) as { id?: unknown; name?: unknown };
      if (typeof project.id !== "string") throw new Error("VIDEO_EDITOR_PROJECT_CORRUPT");
      const { key: projectKey } = await upload(
        "project.json",
        new TextEncoder().encode(params.project),
      );
      return rpc.save({
        ...scope,
        expectedRevision: params.expectedRevision,
        editorProjectId: project.id,
        name: typeof project.name === "string" ? project.name : "Video project",
        projectKey,
        media: params.media,
      });
    },
    readMedia: async ({ key }) => (await download(key)).buffer as ArrayBuffer,
    writeMedia: async ({ name, data }) => ({
      key: (await upload(name, new Uint8Array(data))).key,
    }),
    writeExport: async ({ name, data }) => {
      const { path } = await upload(name, new Uint8Array(data), true);
      if (!path) throw new Error("VIDEO_EDITOR_EXPORT_NOT_SAVED");
      return { path };
    },
  };

  return {
    isReady: () => ready,
    async receive(message: FrameMessage): Promise<void> {
      if (message.channel !== EDITOR_BRIDGE) return;
      if (message.type === "ready") {
        ready = true;
        input.onStatus?.("ready");
        return;
      }
      if (message.type === "status") {
        input.onStatus?.(message.state);
        return;
      }
      if (message.type === "answer") {
        let result = message.ok ? JSON.stringify(message.result ?? null) : (message.error ?? "");
        let ok = message.ok;
        if (result.length > MAX_RESULT) {
          ok = false;
          result = "VIDEO_EDITOR_RESULT_TOO_LARGE: Ask for a narrower result.";
        }
        await rpc.answer({ ...scope, id: message.id, ok, result });
        return;
      }
      const method = methods[message.method] as ((params: unknown) => Promise<unknown>) | undefined;
      try {
        if (!Object.hasOwn(methods, message.method) || !method) throw new Error("Unknown request");
        const result = await method(message.params);
        post(
          { channel: EDITOR_BRIDGE, type: "response", id: message.id, ok: true, result },
          result instanceof ArrayBuffer ? [result] : [],
        );
      } catch (error) {
        post({
          channel: EDITOR_BRIDGE,
          type: "response",
          id: message.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    /** Takes one waiting agent call, if the editor can run it. Also says the editor is open. */
    async poll(): Promise<void> {
      if (!ready) return;
      const { call } = await rpc.claim(scope);
      if (!call) return;
      post({
        channel: EDITOR_BRIDGE,
        type: "call",
        id: call.id,
        call:
          call.kind === "list"
            ? { kind: "list", ...(call.query !== undefined ? { query: call.query } : {}) }
            : { kind: "run", tool: call.tool ?? "", args: call.args ?? {} },
      });
    },
  };
}
