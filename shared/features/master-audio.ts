import { z } from "zod";
import type { EditorDocument } from "../editor";
import { fail, ranged, type NumberRange } from "./common";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Project-level audio: loudness normalisation and a master limiter. Both are properties of
// the whole mix, so they live on the document (`masterAudio`), not on clips. They apply to
// the exported mix (client/audio/master.ts runs on the offline mix, so the picture and the
// numbers stay in one place); the preview carries only the limiter, as an approximation.
// Absent means "no processing", exactly as before this feature existed.

export const MASTER_RANGES = {
  /** Integrated loudness target in LUFS. -23 is broadcast, -16 podcasts, -14 streaming. */
  targetLufs: [-36, -6],
  /** Limiter ceiling in dBFS (sample peak). */
  ceilingDb: [-12, 0],
} as const satisfies Record<string, NumberRange>;

export const MASTER_DEFAULTS = { targetLufs: -16, ceilingDb: -1 } as const;

/** Named targets an agent or the panel can pick instead of typing a number. */
export const LOUDNESS_TARGETS = {
  broadcast: -23,
  podcast: -16,
  streaming: -14,
} as const;

export const masterAudioSchema = z
  .strictObject({
    normalize: z
      .strictObject({ targetLufs: ranged(MASTER_RANGES.targetLufs) })
      .strict()
      .optional(),
    limiter: z
      .strictObject({ ceilingDb: ranged(MASTER_RANGES.ceilingDb) })
      .strict()
      .optional(),
  })
  .strict();
export type MasterAudio = z.infer<typeof masterAudioSchema>;

export const masterAudioDocumentShape = {
  masterAudio: masterAudioSchema.optional(),
};

/** What the mix chain should do; `null` for a section means "off". */
export interface MasterSettings {
  normalize: { targetLufs: number } | null;
  limiter: { ceilingDb: number } | null;
}

export function resolveMasterAudio(document: {
  masterAudio?: MasterAudio | undefined;
}): MasterSettings {
  const master = document.masterAudio;
  return {
    normalize: master?.normalize ? { targetLufs: master.normalize.targetLufs } : null,
    limiter: master?.limiter ? { ceilingDb: master.limiter.ceilingDb } : null,
  };
}

export function hasMasterProcessing(document: { masterAudio?: MasterAudio | undefined }): boolean {
  const settings = resolveMasterAudio(document);
  return settings.normalize !== null || settings.limiter !== null;
}

function resolveMasterNormalize(
  patch:
    | { targetLufs?: number | undefined; target?: keyof typeof LOUDNESS_TARGETS | undefined }
    | null
    | undefined,
  current: MasterAudio["normalize"],
): MasterAudio["normalize"] {
  if (patch === undefined) return current;
  if (patch === null) return undefined;
  const { targetLufs, target } = patch;
  if (targetLufs !== undefined && target !== undefined) fail("VIDEO_EDITOR_MASTER_TARGET");
  return {
    targetLufs:
      targetLufs ??
      (target ? LOUDNESS_TARGETS[target] : (current?.targetLufs ?? MASTER_DEFAULTS.targetLufs)),
  };
}

function resolveMasterLimiter(
  patch: { ceilingDb?: number | undefined } | null | undefined,
  current: MasterAudio["limiter"],
): MasterAudio["limiter"] {
  if (patch === undefined) return current;
  if (patch === null) return undefined;
  return {
    ceilingDb: patch.ceilingDb ?? current?.ceilingDb ?? MASTER_DEFAULTS.ceilingDb,
  };
}

const setMasterAudio = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_master_audio"),
      /** An object turns it on (merging into what is stored); `null` turns it off. */
      normalize: z
        .strictObject({
          targetLufs: ranged(MASTER_RANGES.targetLufs).optional(),
          target: z.enum(["broadcast", "podcast", "streaming"]).optional(),
        })
        .strict()
        .nullable()
        .optional(),
      limiter: z
        .strictObject({ ceilingDb: ranged(MASTER_RANGES.ceilingDb).optional() })
        .strict()
        .nullable()
        .optional(),
    })
    .strict(),
  (document, operation) => {
    if (operation.normalize === undefined && operation.limiter === undefined)
      fail("VIDEO_EDITOR_MASTER_EMPTY");
    const current = document.masterAudio ?? {};
    const next: MasterAudio = {};
    const normalize = resolveMasterNormalize(operation.normalize, current.normalize);
    if (normalize) next.normalize = normalize;
    const limiter = resolveMasterLimiter(operation.limiter, current.limiter);
    if (limiter) next.limiter = limiter;
    if (JSON.stringify(next) === JSON.stringify(current)) return null;
    const { masterAudio: _previous, ...rest } = document;
    const empty = !next.normalize && !next.limiter;
    const updated: EditorDocument = empty ? rest : { ...rest, masterAudio: next };
    return { document: updated, label: empty ? "Turn off master audio" : "Set master audio" };
  },
);

export const masterAudioFeature = {
  id: "master-audio",
  title: "Loudness normalisation and master limiter",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setMasterAudio] as const,
  validators: [],
  capabilities: {
    enums: { loudnessTargets: Object.keys(LOUDNESS_TARGETS) },
    ranges: {
      "master.targetLufs": MASTER_RANGES.targetLufs,
      "master.ceilingDb": MASTER_RANGES.ceilingDb,
    },
  },
  agentNotes: [
    "set_master_audio {normalize?, limiter?} sets project-wide audio: normalize {targetLufs? | target?: broadcast (-23) | podcast (-16) | streaming (-14)} measures the exported mix's integrated loudness (ITU-R BS.1770 K-weighting with gating) and applies one gain to reach the target (never boosts past 0 dBFS unless the limiter is on, and never more than +24 dB; silence is left alone); limiter {ceilingDb?} is a look-ahead sample-peak limiter on the exported mix (default -1 dBFS). Pass null to turn a section off; an omitted section is unchanged. Both apply to export only (the preview carries just an approximate limiter), and not when the export falls back to real-time audio capture; the export notice reports the measured and applied loudness.",
  ],
} satisfies EditorFeature;
