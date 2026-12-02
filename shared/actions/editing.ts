import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { CORE_OPERATION_TYPES, editorOperationSchema, editorSnapshotSchema } from "../editor";
import { EDITOR_FEATURES } from "../features";
import { scopeSchema } from "./scope";

/**
 * apply_video_edit's full input schema (~100 KB) and per-feature notes exceed the host's
 * discovery bounds (32 KiB schema, 2000-character description), so agents see a compact
 * form. Every call is still validated against the full editorOperationSchema. Feature
 * notes and each operation's exact schema come from get_video_capabilities.
 */
export const APPLY_VIDEO_EDIT_DESCRIPTION =
  "Apply one timeline edit to the shared video-editor project. Supply the revision returned by get_video_editor. Call get_video_capabilities with operation set to a type (for example trim_clip, or batch) to get that operation's exact fields and the per-feature notes before using it; only listed operations exist. Clips and assets use the editor's own IDs. Edits share undo/history with the visible panel. trim_clip changes the source range (inPoint, duration) and keeps the clip's timeline start; to cut the first N seconds, set inPoint +N and duration -N. trim_clip and remove_clip do not ripple later clips; use ripple_delete_clip, close_gap or move_clips for that. remove_silences cuts spans you already know (it does not detect silence). On conflict, read the project again before retrying.";

/**
 * The complete guidance: the core text plus one paragraph per shipped feature (`agentNotes` in
 * shared/features/<feature>.ts). It exceeds the discovery description bound, so agents receive
 * the same notes through get_video_capabilities (`notes`) instead.
 */
export const APPLY_VIDEO_EDIT_BASE_DESCRIPTION =
  "Apply one supported timeline edit to the shared video-editor project. Supply the revision returned by get_video_editor. Clips and assets use the editor's own IDs. Edits share undo/history with the visible panel. trim_clip changes the source range (inPoint, duration) and keeps the clip's timeline start; to cut the first N seconds, set inPoint +N and duration -N. trim_clip and remove_clip do not ripple later clips; use ripple_delete_clip, close_gap or move_clips for that. On conflict, read the project again before retrying. remove_silences {clipId, spans: [{start, end}], ripple?} cuts the given absolute timeline spans out of one media clip and (by default) closes each gap on that track; it is one undo step, rejects spans outside the clip or a locked track, and leaves other tracks untouched. It does not detect silence: the open editor's Audio tab (Find silences) does that from the decoded audio, so use spans you already know (for example from a transcript) or ask the person to run the finder.";

export function applyVideoEditDescription(): string {
  const notes = EDITOR_FEATURES.flatMap((feature) => feature.agentNotes);
  return [APPLY_VIDEO_EDIT_BASE_DESCRIPTION, ...notes].join(" ");
}

const operationTypes: [string, ...string[]] = [
  "batch",
  ...CORE_OPERATION_TYPES,
  ...EDITOR_FEATURES.flatMap((feature) => feature.operations.map((operation) => operation.type)),
];
const agentOperationSchema = z.looseObject({ type: z.enum(operationTypes) });

export const getVideoEditor = defineRpc({
  name: "get_video_editor",
  input: scopeSchema,
  output: editorSnapshotSchema,
  agent: {
    title: "Inspect the video editor",
    description:
      "Read the shared video-editor project for this workspace. Returns the current revision, assets, tracks, clips, undo/redo availability and export jobs. Use the current revision for edits.",
  },
});

export const applyVideoEdit = defineRpc({
  name: "apply_video_edit",
  input: scopeSchema
    .extend({
      expectedRevision: z.number().int().min(1),
      operation: editorOperationSchema,
    })
    .strict(),
  output: editorSnapshotSchema,
  agent: {
    title: "Edit the video project",
    description: APPLY_VIDEO_EDIT_DESCRIPTION,
    inputSchema: scopeSchema
      .extend({ expectedRevision: z.number().int().min(1), operation: agentOperationSchema })
      .strict(),
  },
});

export const undoVideoEdit = defineRpc({
  name: "undo_video_edit",
  input: scopeSchema.extend({ expectedRevision: z.number().int().min(1) }).strict(),
  output: editorSnapshotSchema,
  agent: {
    title: "Undo the last video edit",
    description:
      "Undo one edit in the shared video-editor history. Manual panel edits and agent edits use the same history. Supply the current revision.",
  },
});

export const redoVideoEdit = defineRpc({
  name: "redo_video_edit",
  input: scopeSchema.extend({ expectedRevision: z.number().int().min(1) }).strict(),
  output: editorSnapshotSchema,
  agent: {
    title: "Redo the next video edit",
    description:
      "Redo one undone edit in the shared video-editor history. Manual panel edits and agent edits use the same history. Supply the current revision.",
  },
});
