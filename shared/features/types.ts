import type { z } from "zod";
import type { EditContext, EditorDocument, VideoClip } from "../editor";
import type { NumberRange } from "./common";

/** Result of a feature reducer. Core bumps the revision, validates and records history. */
export interface FeatureEdit {
  /** The next document. Reducers are pure: never mutate the input, return a new object. */
  document: EditorDocument;
  /** Short history label, shown for undo/redo. */
  label: string;
}

/**
 * One operation owned by a feature: a strict zod schema whose `type` is a literal, and a
 * pure reducer. Return `null` for "no change" so the revision does not advance. Throw
 * `new Error("VIDEO_EDITOR_...")` with a stable code for every rejection.
 */
export interface FeatureOperation<Schema extends z.ZodType = z.ZodType> {
  readonly type: string;
  readonly schema: Schema;
  apply(
    document: EditorDocument,
    operation: z.infer<Schema>,
    context: EditContext,
  ): FeatureEdit | null;
}

/** Throws a `VIDEO_EDITOR_*` error when the document breaks a rule this feature owns. */
export type FeatureValidator = (document: EditorDocument) => void;

export interface FeatureStatus {
  /** zod fragments exist in the document schema. */
  schema: boolean;
  /** At least one operation (and its agent description) is implemented. */
  operations: boolean;
  /** The preview/export renderer honours the stored values. */
  render: boolean;
  /** The panel exposes controls. */
  ui: boolean;
}

export interface FeatureCapabilities {
  /** Enumerations an agent may use, e.g. `blendModes`. Prefer exporting the `as const` list. */
  enums: Readonly<Record<string, readonly string[]>>;
  /** Numeric bounds, e.g. `filters.brightness`, as [min, max]. */
  ranges: Readonly<Record<string, NumberRange>>;
}

/**
 * Optional lifecycle hooks for clip edits whose data depends on clip timing. Core calls
 * them for every feature after its own change.
 */
export interface FeatureClipHooks {
  /** A clip was split. `offset` is the left clip's new duration in seconds. */
  splitClip?(input: { left: VideoClip; right: VideoClip; offset: number }): {
    left: VideoClip;
    right: VideoClip;
  };
}

export interface EditorFeature {
  /** Stable lowercase id, also the file name under shared/features. */
  readonly id: string;
  readonly title: string;
  /** Plain-language status. Flip a flag only when it is true; agents read it. */
  readonly status: FeatureStatus;
  readonly operations: readonly FeatureOperation[];
  readonly validators: readonly FeatureValidator[];
  readonly capabilities: FeatureCapabilities;
  /** Sentences appended to the apply_video_edit agent description. Empty until shipped. */
  readonly agentNotes: readonly string[];
  readonly hooks?: FeatureClipHooks;
}

/** Typed helper so `apply` receives the parsed operation shape. */
export function defineFeatureOperation<
  Schema extends z.ZodObject<{ type: z.ZodLiteral<string> }>,
>(
  schema: Schema,
  apply: (
    document: EditorDocument,
    operation: z.infer<Schema>,
    context: EditContext,
  ) => FeatureEdit | null,
): FeatureOperation<Schema> {
  return { type: schema.shape.type.value, schema, apply };
}
