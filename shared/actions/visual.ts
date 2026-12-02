import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { LOOKS, LOOK_CATEGORIES } from "../looks";
import { scopeSchema } from "./scope";

// Stream C1 (transform, crop, fit, filters, colour, blend, mask, chroma key) owns this file.

const lookSchema = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    category: z.enum(LOOK_CATEGORIES),
    /** Filter values the look sets (name -> value at full intensity). */
    filters: z.record(z.string(), z.number()),
    /** Colour fields the look sets (scalars, or [r, g, b] for lift, gamma and gain). */
    color: z.record(
      z.string(),
      z.union([z.number(), z.tuple([z.number(), z.number(), z.number()])]),
    ),
    /** Built-in LUT id the look applies, or null. */
    lut: z.string().nullable(),
  })
  .strict();

export const listVideoLooks = defineRpc({
  name: "list_video_looks",
  input: scopeSchema,
  output: z.strictObject({ looks: z.array(lookSchema) }).strict(),
  agent: {
    title: "List video looks",
    description:
      "List the named looks (one-click grades) the video editor can apply, with the filter and colour values each sets. Apply one with apply_video_edit and an apply_clip_look operation {clipId, look: <id>, intensity?}.",
  },
});

/** The list_video_looks result, shared by the handler and tests. */
export function videoLooksResult(): z.infer<typeof listVideoLooks.output> {
  return {
    looks: LOOKS.map((look) => ({
      id: look.id,
      name: look.name,
      category: look.category,
      filters: { ...(look.filters ?? {}) } as Record<string, number>,
      color: Object.fromEntries(
        Object.entries(look.color ?? {}).map(([key, value]) => [
          key,
          typeof value === "number"
            ? value
            : ([value[0], value[1], value[2]] as [number, number, number]),
        ]),
      ),
      lut: look.lut ?? null,
    })),
  };
}
