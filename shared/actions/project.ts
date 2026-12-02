// Stream F: video projects, templates and edit history.
//
// A workspace can hold several video projects. Every existing RPC acts on the active one
// (or the one named by the optional `videoProjectId` in the scope), so agents and panels
// written for a single project keep working unchanged.
import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { editorSnapshotSchema } from "../editor";
import { scopeSchema } from "./scope";

const videoProjectId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export const videoProjectSummarySchema = z
  .strictObject({
    id: videoProjectId,
    title: z.string().max(200),
    updatedAt: z.string().max(40),
    revision: z.number().int().min(1),
    assets: z.number().int().min(0),
    clips: z.number().int().min(0),
    duration: z.number().min(0),
    bytes: z.number().min(0),
    isActive: z.boolean(),
    isDefault: z.boolean(),
    lastOpenedAt: z.string().max(40).nullable(),
    error: z.string().max(80).optional(),
  })
  .strict();
export type VideoProjectSummaryView = z.infer<typeof videoProjectSummarySchema>;

const projectListSchema = z
  .strictObject({
    active: videoProjectId,
    projects: z.array(videoProjectSummarySchema).max(50),
  })
  .strict();

export const listVideoProjects = defineRpc({
  name: "list_video_projects",
  input: scopeSchema,
  output: projectListSchema,
  agent: {
    title: "List video projects",
    description:
      "List the video projects in this workspace, most recently opened first. Each has an id, title, revision and size. The active project is the one every other video tool edits unless a videoProjectId is given.",
  },
});

export const createVideoProject = defineRpc({
  name: "create_video_project",
  input: scopeSchema
    .extend({
      title: z.string().min(1).max(120).optional(),
      templateId: z.string().min(1).max(40).optional(),
      activate: z.boolean().default(true),
    })
    .strict(),
  output: z
    .strictObject({ videoProjectId: videoProjectId, snapshot: editorSnapshotSchema })
    .strict(),
  agent: {
    title: "Create a video project",
    description:
      "Create a new video project in this workspace, optionally from a template (see list_video_templates). It becomes the active project unless activate is false. Existing projects are untouched.",
  },
});

export const openVideoProject = defineRpc({
  name: "open_video_project",
  input: scopeSchema.extend({ videoProjectId }).strict(),
  output: editorSnapshotSchema,
  agent: {
    title: "Open a video project",
    description:
      "Make a video project the active one for this workspace and return it. The visible panel follows the active project.",
  },
});

export const renameVideoProject = defineRpc({
  name: "rename_video_project",
  input: scopeSchema.extend({ videoProjectId, title: z.string().min(1).max(120) }).strict(),
  output: projectListSchema,
  agent: {
    title: "Rename a video project",
    description:
      "Change a video project's title. It is recorded in that project's undo history like any edit.",
  },
});

export const deleteVideoProject = defineRpc({
  name: "delete_video_project",
  input: scopeSchema.extend({ videoProjectId }).strict(),
  output: projectListSchema,
});

const templateSummarySchema = z
  .strictObject({
    id: z.string().min(1).max(40),
    name: z.string().max(80),
    description: z.string().max(200),
    canvas: z
      .strictObject({
        width: z.number().int(),
        height: z.number().int(),
        fps: z.number().int(),
      })
      .strict()
      .nullable(),
    duration: z.number(),
    titles: z.number().int(),
  })
  .strict();

export const listVideoTemplates = defineRpc({
  name: "list_video_templates",
  input: scopeSchema,
  output: z.strictObject({ templates: z.array(templateSummarySchema).max(32) }).strict(),
  agent: {
    title: "List video templates",
    description:
      "List the starter templates (intro title, lower third, slideshow skeleton, vertical short and more). Each is a canvas size plus title cards you can replace. Apply one with apply_template.",
  },
});

export const applyVideoTemplate = defineRpc({
  name: "apply_template",
  input: scopeSchema
    .extend({
      templateId: z.string().min(1).max(40),
      expectedRevision: z.number().int().min(1),
      start: z.number().min(0).max(3_600).optional(),
      applyCanvas: z.boolean().default(true),
    })
    .strict(),
  output: editorSnapshotSchema,
  agent: {
    title: "Apply a video template",
    description:
      "Add a template's title cards to the project as one undoable step, starting at `start` seconds (default 0). A template that sets a canvas also resizes the project unless applyCanvas is false. Fails with VIDEO_EDITOR_OVERLAP if the title track is already occupied there.",
  },
});

export const getVideoHistory = defineRpc({
  name: "get_video_history",
  input: scopeSchema,
  output: z
    .strictObject({
      revision: z.number().int().min(1),
      current: z.number().int().min(0),
      entries: z
        .array(
          z
            .strictObject({
              index: z.number().int().min(0),
              label: z.string().max(200),
              actor: z.enum(["manual", "agent"]),
              at: z.string().max(40),
            })
            .strict(),
        )
        .max(100),
    })
    .strict(),
  agent: {
    title: "Read the video edit history",
    description:
      "List the labelled edit history, oldest first (at most 50 steps back). `current` is how many entries are applied; entries at or after that index were undone and can be redone. Use jump_video_history to move.",
  },
});

export const jumpVideoHistory = defineRpc({
  name: "jump_video_history",
  input: scopeSchema
    .extend({
      expectedRevision: z.number().int().min(1),
      steps: z
        .number()
        .int()
        .min(-50)
        .max(50)
        .refine((value) => value !== 0, "steps must not be 0"),
    })
    .strict(),
  output: editorSnapshotSchema,
  agent: {
    title: "Jump in the video edit history",
    description:
      "Undo (negative steps) or redo (positive steps) several edits at once, atomically. Fails with VIDEO_EDITOR_HISTORY_RANGE if there are fewer steps available. Shared with the visible panel's undo and redo.",
  },
});

export const importVideoDocument = defineRpc({
  name: "import_video_document",
  input: scopeSchema
    .extend({
      expectedRevision: z.number().int().min(1),
      document: z.unknown(),
      assets: z
        .array(
          z
            .strictObject({
              from: z.string().min(1).max(64),
              to: z.string().min(1).max(64).nullable(),
            })
            .strict(),
        )
        .max(100),
    })
    .strict(),
  output: editorSnapshotSchema,
});
