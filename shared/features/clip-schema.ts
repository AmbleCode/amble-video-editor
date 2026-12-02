// Late binding for the clip schema (stream B). Feature modules cannot import editor.ts at
// load time (editor.ts imports the feature registry), but `paste_clips` has to validate clip
// data it did not create. editor.ts binds `videoClipSchema` here once it is defined.
import type { z } from "zod";

let clipSchema: z.ZodType | null = null;

export function bindClipSchema(schema: z.ZodType): void {
  clipSchema = schema;
}

/** Parses clip data with the real clip schema; throws `VIDEO_EDITOR_PASTE_INVALID`. */
export function parseClipData<T>(value: unknown): T {
  const parsed = clipSchema?.safeParse(value);
  if (!parsed?.success) throw new Error("VIDEO_EDITOR_PASTE_INVALID");
  return parsed.data as T;
}
