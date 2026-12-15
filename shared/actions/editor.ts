import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { scopeSchema } from "./scope";

// The framed editor's storage, and the tools agents run in it. The storage calls are private to
// the panel; only the last three calls are offered to agents.

const workspace = scopeSchema.pick({ projectId: true, workspaceId: true });
const key = z.string().min(1).max(300);
const mediaRef = z
  .strictObject({
    mediaId: z.string().min(1).max(200),
    key,
    name: z.string().min(1).max(200),
    mime: z.string().min(1).max(100),
    bytes: z.number().int().min(0),
  })
  .strict();
const uploadId = z.string().min(1).max(64);

export const openEditorProject = defineRpc({
  name: "open_editor_project",
  input: workspace.extend({ editorProjectId: z.string().min(1).max(200).optional() }).strict(),
  output: z
    .strictObject({
      revision: z.number().int().min(0),
      editorProjectId: z.string().nullable(),
      /** A project this editor saved: read its file in chunks. */
      project: z.strictObject({ key, bytes: z.number().int().min(0) }).nullable(),
      /** A project of the earlier editor, converted for this one and not yet saved. */
      imported: z.strictObject({ project: z.string(), notes: z.array(z.string()) }).nullable(),
      media: z.array(mediaRef),
      /** Everything that can be opened in this workspace. */
      projects: z.array(z.strictObject({ id: z.string(), name: z.string() }).strict()),
    })
    .strict(),
});

export const beginEditorUpload = defineRpc({
  name: "begin_editor_upload",
  input: workspace
    .extend({
      name: z.string().min(1).max(200),
      bytes: z
        .number()
        .int()
        .min(1)
        .max(512 * 1024 * 1024),
      /** A finished render an agent asked for, rather than media the project uses. */
      export: z.boolean().optional(),
    })
    .strict(),
  output: z.strictObject({ uploadId, key }).strict(),
});

export const appendEditorUpload = defineRpc({
  name: "append_editor_upload",
  input: workspace.extend({ uploadId, data: z.string().min(1).max(1_500_000) }).strict(),
  output: z.strictObject({ received: z.number().int().min(0) }).strict(),
});

export const finishEditorUpload = defineRpc({
  name: "finish_editor_upload",
  input: workspace.extend({ uploadId }).strict(),
  output: z
    .strictObject({
      key,
      bytes: z.number().int().min(0),
      /** Where a render landed on the workspace's computer. */
      path: z.string().max(2_000).optional(),
    })
    .strict(),
});

export const readEditorChunk = defineRpc({
  name: "read_editor_chunk",
  input: workspace
    .extend({
      key,
      offset: z
        .number()
        .int()
        .min(0)
        .max(1024 * 1024 * 1024),
    })
    .strict(),
  output: z.strictObject({ data: z.string(), eof: z.boolean() }).strict(),
});

export const saveEditorProject = defineRpc({
  name: "save_editor_project",
  input: workspace
    .extend({
      expectedRevision: z.number().int().min(0),
      editorProjectId: z.string().min(1).max(200),
      name: z.string().max(200),
      projectKey: key,
      media: z.array(mediaRef).max(2_000),
    })
    .strict(),
  output: z.strictObject({ revision: z.number().int().min(1) }).strict(),
});

export const claimEditorCall = defineRpc({
  name: "claim_editor_call",
  input: workspace,
  output: z
    .strictObject({
      call: z
        .strictObject({
          id: z.string(),
          kind: z.enum(["list", "run"]),
          query: z.string().optional(),
          tool: z.string().optional(),
          args: z.record(z.string(), z.unknown()).optional(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
});

export const answerEditorCall = defineRpc({
  name: "answer_editor_call",
  input: workspace
    .extend({
      id: z.string().min(1).max(64),
      ok: z.boolean(),
      result: z.string().max(1_500_000),
    })
    .strict(),
  output: z.strictObject({ accepted: z.boolean() }).strict(),
});

const callReply = z
  .strictObject({
    status: z.enum(["done", "failed", "waiting"]),
    callId: z.string(),
    editorOpen: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().optional(),
  })
  .strict();

export const findVideoEditorTools = defineRpc({
  name: "find_video_editor_tools",
  input: workspace.extend({ query: z.string().max(200).optional() }).strict(),
  output: callReply,
  agent: {
    title: "Find video editor tools",
    description:
      "Search the tools of the open Video editor (timeline, text, captions, effects, colour, audio, motion, export and more). A narrow query (for example 'caption' or 'export') returns full input schemas; a broad one returns names. The editor panel must be open on a desktop computer.",
  },
});

export const runVideoEditorTool = defineRpc({
  name: "run_video_editor_tool",
  input: workspace
    .extend({
      tool: z
        .string()
        .min(1)
        .max(100)
        .regex(/^[a-z0-9_]+$/),
      args: z.record(z.string(), z.unknown()).default({}),
    })
    .strict(),
  output: callReply,
  agent: {
    title: "Run a video editor tool",
    description:
      "Run one tool found with find_video_editor_tools in the open Video editor. Edits appear on screen and join the same undo history as the person's edits. If the reply says 'waiting', call get_video_editor_result with its callId; never run the same edit again without reading the state first.",
  },
});

export const getVideoEditorResult = defineRpc({
  name: "get_video_editor_result",
  input: workspace.extend({ callId: z.string().min(1).max(64) }).strict(),
  output: callReply,
  agent: {
    title: "Get a video editor result",
    description: "Read the result of a video editor tool that was still running.",
  },
});
