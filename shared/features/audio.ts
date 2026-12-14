import { z } from "zod";
import type { EditorDocument, MediaClip, VideoClip } from "../editor";
import { fail, identifier, ranged, rangedDefault, roundTime, type NumberRange } from "./common";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream D owns this file: clip audio (fades, pan, EQ, dynamics, reverb, delay, ducking).
// Clip `volume` (0-2) and `muted` stay in core. All values below are neutral at the
// default, so `{}` means "unprocessed". Everything is stored only when it differs from the
// default; read it through the `resolve*` helpers.

export const AUDIO_RANGES = {
  fade: [0, 60],
  pan: [-1, 1],
  eqGain: [-24, 24],
  compressorThreshold: [-100, 0],
  compressorRatio: [1, 20],
  compressorAttack: [0, 1],
  compressorRelease: [0, 1],
  compressorKnee: [0, 40],
  compressorMakeup: [0, 24],
  reverbMix: [0, 1],
  reverbDecay: [0.1, 10],
  delayTime: [0, 2],
  delayFeedback: [0, 0.95],
  delayMix: [0, 1],
  duckAmount: [0, 1],
  duckAttack: [0, 1],
  duckRelease: [0, 2],
} as const satisfies Record<string, NumberRange>;

/**
 * The equaliser bands, low to high. Shared by the schema, the audio graph and the
 * inspector so the three cannot drift. `gain` (dB, -24..24) is the stored value.
 */
export const AUDIO_EQ_BANDS = [
  { id: "low", label: "Low", type: "lowshelf", frequency: 100, q: 0.7 },
  { id: "lowMid", label: "Low mid", type: "peaking", frequency: 400, q: 1 },
  { id: "mid", label: "Mid", type: "peaking", frequency: 1000, q: 1 },
  { id: "highMid", label: "High mid", type: "peaking", frequency: 3200, q: 1 },
  { id: "high", label: "High", type: "highshelf", frequency: 8000, q: 0.7 },
] as const;
export type AudioEqBandId = (typeof AUDIO_EQ_BANDS)[number]["id"];
export const AUDIO_EQ_BAND_IDS = AUDIO_EQ_BANDS.map((band) => band.id) as readonly AudioEqBandId[];

/** Sections `set_clip_audio` can switch off with `null`. */
export const AUDIO_SECTIONS = ["eq", "compressor", "reverb", "delay", "duck"] as const;

export const AUDIO_DEFAULTS = {
  compressor: {
    enabled: true,
    threshold: -24,
    ratio: 4,
    attack: 0.003,
    release: 0.25,
    knee: 30,
    makeup: 0,
  },
  reverb: { mix: 0, decay: 1.5 },
  delay: { time: 0.25, feedback: 0.3, mix: 0 },
  duck: { enabled: false, amount: 0.6, attack: 0.05, release: 0.4 },
} as const;

const eq = z
  .strictObject({
    low: rangedDefault(AUDIO_RANGES.eqGain, 0),
    lowMid: rangedDefault(AUDIO_RANGES.eqGain, 0),
    mid: rangedDefault(AUDIO_RANGES.eqGain, 0),
    highMid: rangedDefault(AUDIO_RANGES.eqGain, 0),
    high: rangedDefault(AUDIO_RANGES.eqGain, 0),
  })
  .strict();
const compressor = z
  .strictObject({
    enabled: z.boolean().default(AUDIO_DEFAULTS.compressor.enabled),
    threshold: rangedDefault(AUDIO_RANGES.compressorThreshold, AUDIO_DEFAULTS.compressor.threshold),
    ratio: rangedDefault(AUDIO_RANGES.compressorRatio, AUDIO_DEFAULTS.compressor.ratio),
    attack: rangedDefault(AUDIO_RANGES.compressorAttack, AUDIO_DEFAULTS.compressor.attack),
    release: rangedDefault(AUDIO_RANGES.compressorRelease, AUDIO_DEFAULTS.compressor.release),
    knee: rangedDefault(AUDIO_RANGES.compressorKnee, AUDIO_DEFAULTS.compressor.knee),
    makeup: rangedDefault(AUDIO_RANGES.compressorMakeup, AUDIO_DEFAULTS.compressor.makeup),
  })
  .strict();
const reverb = z
  .strictObject({
    mix: rangedDefault(AUDIO_RANGES.reverbMix, AUDIO_DEFAULTS.reverb.mix),
    decay: rangedDefault(AUDIO_RANGES.reverbDecay, AUDIO_DEFAULTS.reverb.decay),
  })
  .strict();
const delay = z
  .strictObject({
    time: rangedDefault(AUDIO_RANGES.delayTime, AUDIO_DEFAULTS.delay.time),
    feedback: rangedDefault(AUDIO_RANGES.delayFeedback, AUDIO_DEFAULTS.delay.feedback),
    mix: rangedDefault(AUDIO_RANGES.delayMix, AUDIO_DEFAULTS.delay.mix),
  })
  .strict();
/**
 * Lower this clip's level while voice clips play. With `sourceTrackId` only clips on that
 * track count as the voice; without it every other audible clip that is not itself ducking
 * does. The level follows when clips are present, not how loud they are.
 */
const duck = z
  .strictObject({
    enabled: z.boolean().default(AUDIO_DEFAULTS.duck.enabled),
    amount: rangedDefault(AUDIO_RANGES.duckAmount, AUDIO_DEFAULTS.duck.amount),
    attack: rangedDefault(AUDIO_RANGES.duckAttack, AUDIO_DEFAULTS.duck.attack),
    release: rangedDefault(AUDIO_RANGES.duckRelease, AUDIO_DEFAULTS.duck.release),
    sourceTrackId: identifier.optional(),
  })
  .strict();

export const clipAudioSchema = z
  .strictObject({
    pan: rangedDefault(AUDIO_RANGES.pan, 0),
    eq: eq.optional(),
    compressor: compressor.optional(),
    reverb: reverb.optional(),
    delay: delay.optional(),
    duck: duck.optional(),
  })
  .strict();
export type ClipAudio = z.infer<typeof clipAudioSchema>;

export const audioMediaShape = {
  fadeIn: ranged(AUDIO_RANGES.fade).optional(),
  fadeOut: ranged(AUDIO_RANGES.fade).optional(),
  audio: clipAudioSchema.optional(),
};

// ---------------------------------------------------------------------------------------
// Resolved values (pure, shared by the preview graph, the offline mix and the inspector)
// ---------------------------------------------------------------------------------------

export type EqGains = Record<AudioEqBandId, number>;
export interface ResolvedCompressor {
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  knee: number;
  makeup: number;
}
export interface ResolvedReverb {
  mix: number;
  decay: number;
}
export interface ResolvedDelay {
  time: number;
  feedback: number;
  mix: number;
}
export interface ResolvedDuck {
  amount: number;
  attack: number;
  release: number;
  sourceTrackId: string | undefined;
}
export interface ResolvedClipAudio {
  pan: number;
  eq: EqGains;
  /** null when the section is absent or switched off (it does nothing). */
  compressor: ResolvedCompressor | null;
  reverb: ResolvedReverb | null;
  delay: ResolvedDelay | null;
  duck: ResolvedDuck | null;
}

interface AudioCarrier {
  audio?: ClipAudio | undefined;
}

export function emptyEq(): EqGains {
  return { low: 0, lowMid: 0, mid: 0, highMid: 0, high: 0 };
}

function resolveCompressor(comp: ClipAudio["compressor"]): ResolvedClipAudio["compressor"] {
  if (!comp || comp.enabled === false) return null;
  return {
    threshold: comp.threshold ?? AUDIO_DEFAULTS.compressor.threshold,
    ratio: comp.ratio ?? AUDIO_DEFAULTS.compressor.ratio,
    attack: comp.attack ?? AUDIO_DEFAULTS.compressor.attack,
    release: comp.release ?? AUDIO_DEFAULTS.compressor.release,
    knee: comp.knee ?? AUDIO_DEFAULTS.compressor.knee,
    makeup: comp.makeup ?? AUDIO_DEFAULTS.compressor.makeup,
  };
}

function resolveReverb(rev: ClipAudio["reverb"]): ResolvedClipAudio["reverb"] {
  if (!rev || (rev.mix ?? 0) <= 0) return null;
  return { mix: rev.mix, decay: rev.decay ?? AUDIO_DEFAULTS.reverb.decay };
}

function resolveDelay(del: ClipAudio["delay"]): ResolvedClipAudio["delay"] {
  if (!del || (del.mix ?? 0) <= 0) return null;
  return {
    time: del.time ?? AUDIO_DEFAULTS.delay.time,
    feedback: del.feedback ?? AUDIO_DEFAULTS.delay.feedback,
    mix: del.mix,
  };
}

function resolveDuck(section: ClipAudio["duck"]): ResolvedClipAudio["duck"] {
  if (!section || !section.enabled) return null;
  return {
    amount: section.amount ?? AUDIO_DEFAULTS.duck.amount,
    attack: section.attack ?? AUDIO_DEFAULTS.duck.attack,
    release: section.release ?? AUDIO_DEFAULTS.duck.release,
    sourceTrackId: section.sourceTrackId,
  };
}

/** Full audio settings for a clip, with neutral defaults for everything not stored. */
export function resolveClipAudio(clip: AudioCarrier): ResolvedClipAudio {
  const audio = clip.audio;
  const gains = emptyEq();
  for (const id of AUDIO_EQ_BAND_IDS) gains[id] = audio?.eq?.[id] ?? 0;
  return {
    pan: audio?.pan ?? 0,
    eq: gains,
    compressor: resolveCompressor(audio?.compressor),
    reverb: resolveReverb(audio?.reverb),
    delay: resolveDelay(audio?.delay),
    duck: resolveDuck(audio?.duck),
  };
}

/** The stored section values, with defaults filled, for the inspector controls. */
export function editableAudio(clip: AudioCarrier) {
  const audio = clip.audio;
  const gains = emptyEq();
  for (const id of AUDIO_EQ_BAND_IDS) gains[id] = audio?.eq?.[id] ?? 0;
  return {
    pan: audio?.pan ?? 0,
    eq: gains,
    compressor: { ...AUDIO_DEFAULTS.compressor, ...audio?.compressor },
    compressorOn: audio?.compressor !== undefined && audio.compressor.enabled !== false,
    reverb: { ...AUDIO_DEFAULTS.reverb, ...audio?.reverb },
    delay: { ...AUDIO_DEFAULTS.delay, ...audio?.delay },
    duck: { ...AUDIO_DEFAULTS.duck, ...audio?.duck } as {
      enabled: boolean;
      amount: number;
      attack: number;
      release: number;
      sourceTrackId?: string | undefined;
    },
  };
}

export interface ResolvedFades {
  fadeIn: number;
  fadeOut: number;
}

/**
 * The fades actually applied: never longer than the clip. When the two overlap (a trim made
 * the clip shorter than the stored fades) they shrink together, keeping their ratio.
 */
export function effectiveFades(clip: {
  duration: number;
  fadeIn?: number | undefined;
  fadeOut?: number | undefined;
}): ResolvedFades {
  const fadeIn = Math.max(0, clip.fadeIn ?? 0);
  const fadeOut = Math.max(0, clip.fadeOut ?? 0);
  const total = fadeIn + fadeOut;
  if (total <= clip.duration || total === 0) return { fadeIn, fadeOut };
  const scale = clip.duration / total;
  return { fadeIn: fadeIn * scale, fadeOut: fadeOut * scale };
}

/** True when a media clip carries no audio processing at all (volume and mute excluded). */
export function hasAudioProcessing(
  clip: AudioCarrier & { fadeIn?: number; fadeOut?: number },
): boolean {
  const resolved = resolveClipAudio(clip);
  return (
    (clip.fadeIn ?? 0) > 0 ||
    (clip.fadeOut ?? 0) > 0 ||
    resolved.pan !== 0 ||
    AUDIO_EQ_BAND_IDS.some((id) => resolved.eq[id] !== 0) ||
    resolved.compressor !== null ||
    resolved.reverb !== null ||
    resolved.delay !== null ||
    resolved.duck !== null
  );
}

// ---------------------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------------------

const optionalRanged = (range: NumberRange) => ranged(range).optional();

const eqPatch = z
  .strictObject({
    low: optionalRanged(AUDIO_RANGES.eqGain),
    lowMid: optionalRanged(AUDIO_RANGES.eqGain),
    mid: optionalRanged(AUDIO_RANGES.eqGain),
    highMid: optionalRanged(AUDIO_RANGES.eqGain),
    high: optionalRanged(AUDIO_RANGES.eqGain),
  })
  .strict();
const compressorPatch = z
  .strictObject({
    enabled: z.boolean().optional(),
    threshold: optionalRanged(AUDIO_RANGES.compressorThreshold),
    ratio: optionalRanged(AUDIO_RANGES.compressorRatio),
    attack: optionalRanged(AUDIO_RANGES.compressorAttack),
    release: optionalRanged(AUDIO_RANGES.compressorRelease),
    knee: optionalRanged(AUDIO_RANGES.compressorKnee),
    makeup: optionalRanged(AUDIO_RANGES.compressorMakeup),
  })
  .strict();
const reverbPatch = z
  .strictObject({
    mix: optionalRanged(AUDIO_RANGES.reverbMix),
    decay: optionalRanged(AUDIO_RANGES.reverbDecay),
  })
  .strict();
const delayPatch = z
  .strictObject({
    time: optionalRanged(AUDIO_RANGES.delayTime),
    feedback: optionalRanged(AUDIO_RANGES.delayFeedback),
    mix: optionalRanged(AUDIO_RANGES.delayMix),
  })
  .strict();
const duckPatch = z
  .strictObject({
    enabled: z.boolean().optional(),
    amount: optionalRanged(AUDIO_RANGES.duckAmount),
    attack: optionalRanged(AUDIO_RANGES.duckAttack),
    release: optionalRanged(AUDIO_RANGES.duckRelease),
    /** null clears the choice (any other audible clip then counts as the voice). */
    sourceTrackId: identifier.nullable().optional(),
  })
  .strict();

function mediaClip(document: EditorDocument, clipId: string): MediaClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) return fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  if (clip.kind !== "media") return fail("VIDEO_EDITOR_CLIP_KIND");
  return clip;
}

function replaceClip(document: EditorDocument, next: MediaClip): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((candidate) => (candidate.id === next.id ? next : candidate)),
  };
}

function definedEntries<T extends object>(value: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) (out as Record<string, unknown>)[key] = entry;
  }
  return out;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Drops sections equal to their defaults, and the whole object when nothing is left. */
export function pruneClipAudio(audio: ClipAudio): ClipAudio | undefined {
  const next: ClipAudio = { pan: audio.pan };
  if (audio.eq && AUDIO_EQ_BAND_IDS.some((id) => audio.eq![id] !== 0)) next.eq = audio.eq;
  if (audio.compressor) next.compressor = audio.compressor;
  if (audio.reverb && !sameJson(audio.reverb, AUDIO_DEFAULTS.reverb)) next.reverb = audio.reverb;
  if (audio.delay && !sameJson(audio.delay, AUDIO_DEFAULTS.delay)) next.delay = audio.delay;
  if (audio.duck && !sameJson(audio.duck, AUDIO_DEFAULTS.duck)) next.duck = audio.duck;
  const isEmpty =
    next.pan === 0 && !next.eq && !next.compressor && !next.reverb && !next.delay && !next.duck;
  return isEmpty ? undefined : next;
}

function applyEqSection(
  next: ClipAudio,
  base: ClipAudio["eq"],
  patch: z.infer<typeof eqPatch> | null | undefined,
) {
  if (patch === null) {
    delete next.eq;
    return;
  }
  if (!patch) return;
  next.eq = { ...emptyEq(), ...base, ...definedEntries(patch) };
}

function applyCompressorSection(
  next: ClipAudio,
  base: ClipAudio["compressor"],
  patch: z.infer<typeof compressorPatch> | null | undefined,
) {
  if (patch === null) {
    delete next.compressor;
    return;
  }
  if (!patch) return;
  next.compressor = { ...AUDIO_DEFAULTS.compressor, ...base, ...definedEntries(patch) };
}

function applyReverbSection(
  next: ClipAudio,
  base: ClipAudio["reverb"],
  patch: z.infer<typeof reverbPatch> | null | undefined,
) {
  if (patch === null) {
    delete next.reverb;
    return;
  }
  if (!patch) return;
  next.reverb = { ...AUDIO_DEFAULTS.reverb, ...base, ...definedEntries(patch) };
}

function applyDelaySection(
  next: ClipAudio,
  base: ClipAudio["delay"],
  patch: z.infer<typeof delayPatch> | null | undefined,
) {
  if (patch === null) {
    delete next.delay;
    return;
  }
  if (!patch) return;
  next.delay = { ...AUDIO_DEFAULTS.delay, ...base, ...definedEntries(patch) };
}

function applyDuckSection(
  next: ClipAudio,
  document: EditorDocument,
  clip: MediaClip,
  patch: z.infer<typeof duckPatch> | null | undefined,
) {
  if (patch === null) {
    delete next.duck;
    return;
  }
  if (!patch) return;
  const { sourceTrackId, ...rest } = patch;
  const merged = {
    ...AUDIO_DEFAULTS.duck,
    ...next.duck,
    ...definedEntries(rest),
  } as NonNullable<ClipAudio["duck"]>;
  if (sourceTrackId === null) delete merged.sourceTrackId;
  else if (sourceTrackId !== undefined) {
    const track = document.tracks.find((candidate) => candidate.id === sourceTrackId);
    if (!track || track.id === clip.trackId || track.kind === "title") {
      fail("VIDEO_EDITOR_AUDIO_DUCK_SOURCE");
    }
    merged.sourceTrackId = sourceTrackId;
  }
  next.duck = merged;
}

const setClipAudio = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_audio"),
      clipId: identifier,
      /** Clear every stored audio setting first, then apply the rest of this operation. */
      reset: z.boolean().optional(),
      pan: optionalRanged(AUDIO_RANGES.pan),
      eq: eqPatch.nullable().optional(),
      compressor: compressorPatch.nullable().optional(),
      reverb: reverbPatch.nullable().optional(),
      delay: delayPatch.nullable().optional(),
      duck: duckPatch.nullable().optional(),
    })
    .strict(),
  (document, operation) => {
    const clip = mediaClip(document, operation.clipId);
    const touches =
      operation.reset === true ||
      [
        operation.pan,
        operation.eq,
        operation.compressor,
        operation.reverb,
        operation.delay,
        operation.duck,
      ].some((value) => value !== undefined);
    if (!touches) return null;
    const base: ClipAudio = operation.reset ? { pan: 0 } : (clip.audio ?? { pan: 0 });
    const next: ClipAudio = { ...base };
    if (operation.pan !== undefined) next.pan = roundTime(operation.pan);
    applyEqSection(next, base.eq, operation.eq);
    applyCompressorSection(next, base.compressor, operation.compressor);
    applyReverbSection(next, base.reverb, operation.reverb);
    applyDelaySection(next, base.delay, operation.delay);
    applyDuckSection(next, document, clip, operation.duck);
    const pruned = pruneClipAudio(next);
    const { audio: _previous, ...rest } = clip;
    const updated: MediaClip = pruned ? { ...rest, audio: pruned } : rest;
    if (sameJson(updated, clip)) return null;
    return {
      document: replaceClip(document, updated),
      label: operation.reset && !pruned ? "Reset clip audio" : "Change clip audio",
    };
  },
);

const setClipFade = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_fade"),
      clipId: identifier,
      /** Seconds of fade-in at the clip start. 0 removes it. */
      fadeIn: optionalRanged(AUDIO_RANGES.fade),
      /** Seconds of fade-out at the clip end. 0 removes it. */
      fadeOut: optionalRanged(AUDIO_RANGES.fade),
    })
    .strict(),
  (document, operation) => {
    const clip = mediaClip(document, operation.clipId);
    if (operation.fadeIn === undefined && operation.fadeOut === undefined) return null;
    const fadeIn =
      operation.fadeIn === undefined ? (clip.fadeIn ?? 0) : roundTime(operation.fadeIn);
    const fadeOut =
      operation.fadeOut === undefined ? (clip.fadeOut ?? 0) : roundTime(operation.fadeOut);
    if (
      fadeIn > clip.duration + 0.001 ||
      fadeOut > clip.duration + 0.001 ||
      fadeIn + fadeOut > clip.duration + 0.001
    ) {
      return fail("VIDEO_EDITOR_AUDIO_FADE_RANGE");
    }
    if (fadeIn === (clip.fadeIn ?? 0) && fadeOut === (clip.fadeOut ?? 0)) return null;
    const { fadeIn: _in, fadeOut: _out, ...rest } = clip;
    const updated: MediaClip = {
      ...rest,
      ...(fadeIn > 0 ? { fadeIn } : {}),
      ...(fadeOut > 0 ? { fadeOut } : {}),
    };
    return { document: replaceClip(document, updated), label: "Change clip fades" };
  },
);

/**
 * After a split the left half keeps the fade-in and the right half keeps the fade-out; the
 * cut itself stays unfaded so the two halves still play as one continuous sound.
 */
function splitFades(input: { left: VideoClip; right: VideoClip; offset: number }) {
  const { left, right, offset } = input;
  if (left.kind !== "media" || right.kind !== "media") return { left, right };
  const { fadeOut: _leftOut, ...leftRest } = left;
  const { fadeIn: _rightIn, ...rightRest } = right;
  const fadeIn = left.fadeIn === undefined ? undefined : Math.min(left.fadeIn, offset);
  const fadeOut = right.fadeOut === undefined ? undefined : Math.min(right.fadeOut, right.duration);
  const nextLeft: MediaClip = {
    ...leftRest,
    ...(fadeIn !== undefined && fadeIn > 0 ? { fadeIn: roundTime(fadeIn) } : {}),
  };
  if (fadeIn === undefined || fadeIn <= 0) delete nextLeft.fadeIn;
  const nextRight: MediaClip = {
    ...rightRest,
    ...(fadeOut !== undefined && fadeOut > 0 ? { fadeOut: roundTime(fadeOut) } : {}),
  };
  if (fadeOut === undefined || fadeOut <= 0) delete nextRight.fadeOut;
  return { left: nextLeft, right: nextRight };
}

export const audioFeature = {
  id: "audio",
  title: "Audio fades and effects",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setClipAudio, setClipFade] as const,
  validators: [],
  hooks: { splitClip: splitFades },
  capabilities: {
    enums: {
      audioEqBands: AUDIO_EQ_BAND_IDS,
      audioSections: AUDIO_SECTIONS,
    },
    ranges: {
      "audio.fade": AUDIO_RANGES.fade,
      "audio.pan": AUDIO_RANGES.pan,
      "audio.eq.gain": AUDIO_RANGES.eqGain,
      "audio.compressor.threshold": AUDIO_RANGES.compressorThreshold,
      "audio.compressor.ratio": AUDIO_RANGES.compressorRatio,
      "audio.compressor.attack": AUDIO_RANGES.compressorAttack,
      "audio.compressor.release": AUDIO_RANGES.compressorRelease,
      "audio.compressor.knee": AUDIO_RANGES.compressorKnee,
      "audio.compressor.makeup": AUDIO_RANGES.compressorMakeup,
      "audio.reverb.mix": AUDIO_RANGES.reverbMix,
      "audio.reverb.decay": AUDIO_RANGES.reverbDecay,
      "audio.delay.time": AUDIO_RANGES.delayTime,
      "audio.delay.feedback": AUDIO_RANGES.delayFeedback,
      "audio.delay.mix": AUDIO_RANGES.delayMix,
      "audio.duck.amount": AUDIO_RANGES.duckAmount,
      "audio.duck.attack": AUDIO_RANGES.duckAttack,
      "audio.duck.release": AUDIO_RANGES.duckRelease,
    },
  },
  agentNotes: [
    "set_clip_fade {clipId, fadeIn?, fadeOut?} sets audio fade-in/out seconds on a media clip (0 removes; each at most the clip duration and together at most the duration, else VIDEO_EDITOR_AUDIO_FADE_RANGE). Fades are linear, applied in preview and export, and a split keeps the fade-in on the left half and the fade-out on the right half.",
    "set_clip_audio {clipId, pan?, eq?, compressor?, reverb?, delay?, duck?, reset?} edits a media clip's audio chain (gain -> fade -> pan -> EQ -> compressor -> reverb -> delay -> duck). Object sections merge into what is stored; null removes the section; reset:true clears everything first. eq has bands low, lowMid, mid, highMid, high in dB. reverb and delay are inert at mix 0. Ranges are in get_video_capabilities (audio.*).",
    "Clip volume above 1 (up to 2) is real gain through the audio graph, set with set_clip volume. Ducking (set_clip_audio duck {enabled, amount, attack, release, sourceTrackId?}) lowers the ducked clip by amount while other audible clips (or only those on sourceTrackId) are present; it follows when voice clips exist on the timeline, not how loud they are, and ignores muted, hidden and non-soloed tracks (VIDEO_EDITOR_AUDIO_DUCK_SOURCE when sourceTrackId is missing, the clip's own track, or a title track).",
  ],
} satisfies EditorFeature;
