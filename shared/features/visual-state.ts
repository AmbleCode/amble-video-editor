import { z } from "zod";
import type { VideoClip } from "../editor";
import { findLook } from "../looks";
import { colorSchema, resolveColor } from "./color";
import {
  BLEND_MODES,
  chromaKeySchema,
  maskSchema,
  resolveBlendMode,
  resolveChromaKey,
  resolveMask,
} from "./composite";
import { filtersSchema, resolveFilters } from "./filters";
import {
  FIT_MODES,
  cropSchema,
  resolveCrop,
  resolveFit,
  resolveTransform,
  transformSchema,
} from "./transform";

// The fully resolved visual settings of one clip (defaults filled in), for agents that read
// get_video_clip. Stored clips only carry fields that differ from the default; this is the
// complete picture. Stream C1 owns this file.

export const visualStateSchema = z
  .strictObject({
    transform: transformSchema,
    /** Media clips only. */
    crop: cropSchema.nullable(),
    fit: z.enum(FIT_MODES).nullable(),
    filters: filtersSchema,
    color: colorSchema,
    blendMode: z.enum(BLEND_MODES),
    mask: maskSchema.nullable(),
    /** Media clips only. */
    chromaKey: chromaKeySchema.nullable(),
    look: z.strictObject({ id: z.string(), name: z.string() }).nullable(),
  })
  .strict();
export type VisualState = z.infer<typeof visualStateSchema>;

export function resolveVisualState(clip: VideoClip): VisualState {
  const filters = resolveFilters(clip);
  const color = resolveColor(clip);
  const look = filters.preset ? findLook(filters.preset) : undefined;
  const media = clip.kind === "media";
  return {
    transform: resolveTransform(clip),
    crop: media ? resolveCrop(clip) : null,
    fit: media ? resolveFit(clip) : null,
    filters,
    // An imported LUT's table is large and not useful to read; its id, size and name stay.
    color: color.lut?.data ? { ...color, lut: { ...color.lut, data: undefined } } : color,
    blendMode: resolveBlendMode(clip),
    mask: resolveMask(clip),
    chromaKey: media ? resolveChromaKey(clip) : null,
    look: look ? { id: look.id, name: look.name } : null,
  };
}
