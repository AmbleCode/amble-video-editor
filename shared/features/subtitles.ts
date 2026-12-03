import { z } from "zod";
import type { EditorDocument } from "../editor";
import { VIDEO_EDITOR_MAX_DURATION } from "../limits";
import { durationNumber, fail, hexColor, identifier, ranged, roundTime } from "./common";
import { sameJson } from "./overlay-ops";
import {
  MAX_CUE_TEXT,
  formatSrt,
  formatVtt,
  parseSubtitles,
  type ParsedCue,
} from "./subtitle-formats";
import {
  DEFAULT_TEXT_STYLE,
  TEXT_FONT_IDS,
  TEXT_POSITIONS,
  TEXT_RANGES,
  TEXT_STYLE_KEYS,
  pruneDefaults,
  resolveTextStyle,
  textStyleShape,
  type ResolvedTextStyle,
  type TextPosition,
} from "./text";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream E owns this file: captions and subtitles. Cues live on the document (not on
// clips) so SRT/WebVTT import and export and the captions panel edit one list. Cue times
// are absolute timeline seconds. Cues may overlap (they are drawn stacked). Local
// auto-captioning (client/captions/) and agents both fill the list through add_subtitle.

export const MAX_SUBTITLE_CUES = 2_000;
export const MAX_CUES_PER_OPERATION = 200;
export const MAX_SUBTITLE_IMPORT_CHARS = 600_000;
export const SUBTITLE_FORMATS = ["srt", "vtt"] as const;
export const CAPTION_RANGES = {
  fontSize: [8, 400],
  shift: [-3600, 3600],
} as const;

/** Caption look: the title-style fields plus size, colour, background and position. */
export const captionStyleSchema = z
  .strictObject({
    fontSize: ranged(CAPTION_RANGES.fontSize).optional(),
    color: hexColor.optional(),
    background: hexColor.optional(),
    position: z.enum(TEXT_POSITIONS).optional(),
    ...textStyleShape,
  })
  .strict();
export type CaptionStyle = z.infer<typeof captionStyleSchema>;
const CAPTION_KEYS = ["fontSize", "color", "background", "position", ...TEXT_STYLE_KEYS] as const;
type CaptionKey = (typeof CAPTION_KEYS)[number];

export const captionStylePatchSchema = z
  .strictObject(
    Object.fromEntries(
      CAPTION_KEYS.map((key) => [
        key,
        key === "fontSize" || key === "color" || key === "background" || key === "position"
          ? (captionStyleSchema.shape[key] as z.ZodType).nullable().optional()
          : (textStyleShape[key] as z.ZodType).nullable().optional(),
      ]),
    ) as { [K in CaptionKey]: z.ZodOptional<z.ZodNullable<(typeof captionStyleSchema.shape)[K]>> },
  )
  .strict();
export type CaptionStylePatch = z.infer<typeof captionStylePatchSchema>;

export const subtitleCueSchema = z
  .strictObject({
    id: identifier,
    /** Absolute timeline seconds. */
    start: durationNumber,
    end: durationNumber,
    text: z.string().min(1).max(MAX_CUE_TEXT),
    /** Per-cue override of the document caption style. */
    style: captionStyleSchema.optional(),
  })
  .strict();
export type SubtitleCue = z.infer<typeof subtitleCueSchema>;

export const subtitlesDocumentShape = {
  subtitles: z.array(subtitleCueSchema).max(MAX_SUBTITLE_CUES).optional(),
  /** The caption look for every cue without its own style. */
  subtitleStyle: captionStyleSchema.optional(),
};

/** Caption defaults: a readable boxed white line near the bottom. */
export const DEFAULT_CAPTION = Object.freeze({
  fontSize: 44,
  color: "#ffffff",
  background: "#000000",
  position: "bottom" as TextPosition,
  text: Object.freeze({
    ...DEFAULT_TEXT_STYLE,
    boxOpacity: 0.6,
    boxPadding: 0.3,
    boxRadius: 0.15,
  }) as ResolvedTextStyle,
});
export interface ResolvedCaptionStyle {
  fontSize: number;
  color: string;
  background: string;
  position: TextPosition;
  text: ResolvedTextStyle;
}

/** Cue style over the document style over the defaults. */
export function resolveCaptionStyle(
  documentStyle: CaptionStyle | undefined,
  cueStyle: CaptionStyle | undefined,
): ResolvedCaptionStyle {
  const merged = { ...(documentStyle ?? {}), ...(cueStyle ?? {}) };
  return {
    fontSize: merged.fontSize ?? DEFAULT_CAPTION.fontSize,
    color: merged.color ?? DEFAULT_CAPTION.color,
    background: merged.background ?? DEFAULT_CAPTION.background,
    position: merged.position ?? DEFAULT_CAPTION.position,
    text: resolveTextStyle(merged, DEFAULT_CAPTION.text),
  };
}

export interface CaptionPreset {
  id: string;
  label: string;
  style: CaptionStylePatch;
}

export const CAPTION_PRESETS: readonly CaptionPreset[] = [
  { id: "classic", label: "Classic", style: {} },
  {
    id: "outline",
    label: "Outline",
    style: {
      boxOpacity: 0,
      weight: 700,
      outline: { color: "#000000", width: 4 },
      shadow: { color: "#000000", blur: 6, x: 0, y: 2, opacity: 0.6 },
    },
  },
  {
    id: "yellow",
    label: "Yellow",
    style: {
      color: "#ffe14d",
      boxOpacity: 0,
      weight: 700,
      outline: { color: "#000000", width: 4 },
    },
  },
  {
    id: "solid",
    label: "Solid box",
    style: { boxOpacity: 1, background: "#111111", boxRadius: 0.1, boxPadding: 0.35 },
  },
  {
    id: "minimal",
    label: "Minimal",
    style: {
      fontSize: 36,
      boxOpacity: 0,
      weight: 500,
      shadow: { color: "#000000", blur: 8, x: 0, y: 2, opacity: 0.75 },
    },
  },
  {
    id: "bold-pop",
    label: "Bold pop",
    style: {
      fontSize: 64,
      font: "display",
      weight: 900,
      uppercase: true,
      boxOpacity: 0,
      letterSpacing: 0.03,
      outline: { color: "#000000", width: 6 },
      animation: { preset: "pop", duration: 0.25 },
      position: "middle",
    },
  },
  {
    id: "top-banner",
    label: "Top banner",
    style: { position: "top", background: "#1d4ed8", boxOpacity: 0.9, boxRadius: 0.1 },
  },
];
export const CAPTION_PRESET_IDS = CAPTION_PRESETS.map((preset) => preset.id);

function captionPreset(id: string): CaptionPreset {
  const preset = CAPTION_PRESETS.find((candidate) => candidate.id === id);
  if (!preset) fail("VIDEO_EDITOR_PRESET_UNKNOWN");
  return preset;
}

const CAPTION_DEFAULT_STYLE: ResolvedTextStyle = DEFAULT_CAPTION.text;

/** Merges a patch into a caption style; null resets a field; default values are not stored. */
export function applyCaptionPatch(
  style: CaptionStyle | undefined,
  patch: CaptionStylePatch,
): CaptionStyle | undefined {
  const next: Record<string, unknown> = { ...(style ?? {}) };
  for (const key of CAPTION_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  if (typeof next.font === "string" && !TEXT_FONT_IDS.includes(next.font))
    fail("VIDEO_EDITOR_FONT_UNKNOWN");
  const pruned = pruneDefaults(next, CAPTION_DEFAULT_STYLE);
  for (const [key, value] of Object.entries({
    fontSize: DEFAULT_CAPTION.fontSize,
    color: DEFAULT_CAPTION.color,
    background: DEFAULT_CAPTION.background,
    position: DEFAULT_CAPTION.position,
  })) {
    if (pruned[key] === value) delete pruned[key];
  }
  return Object.keys(pruned).length === 0 ? undefined : (pruned as CaptionStyle);
}

function sortCues(cues: SubtitleCue[]): SubtitleCue[] {
  return cues
    .map((cue, index) => ({ cue, index }))
    .sort((a, b) => a.cue.start - b.cue.start || a.cue.end - b.cue.end || a.index - b.index)
    .map((entry) => entry.cue);
}

function withCues(document: EditorDocument, cues: SubtitleCue[]): EditorDocument {
  const sorted = sortCues(cues);
  const { subtitles: _previous, ...rest } = document;
  return (sorted.length === 0 ? rest : { ...rest, subtitles: sorted }) as EditorDocument;
}

function cuesOf(document: EditorDocument): SubtitleCue[] {
  return document.subtitles ?? [];
}

function checkedTimes(start: number, end: number): { start: number; end: number } {
  const s = roundTime(start);
  const e = roundTime(end);
  if (
    !Number.isFinite(s) ||
    !Number.isFinite(e) ||
    s < 0 ||
    e > VIDEO_EDITOR_MAX_DURATION ||
    e - s < 0.02
  ) {
    fail("VIDEO_EDITOR_SUBTITLE_RANGE");
  }
  return { start: s, end: e };
}

function checkedText(text: string): string {
  const cleaned = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
  if (cleaned.length === 0) fail("VIDEO_EDITOR_SUBTITLE_TEXT");
  if (cleaned.length > MAX_CUE_TEXT) fail("VIDEO_EDITOR_SUBTITLE_TEXT");
  return cleaned;
}

function findCue(cues: readonly SubtitleCue[], id: string): SubtitleCue {
  const cue = cues.find((candidate) => candidate.id === id);
  if (!cue) fail("VIDEO_EDITOR_SUBTITLE_NOT_FOUND");
  return cue;
}

/** Cues showing at `time` (start inclusive, end exclusive), in list order. */
export function activeCues(cues: readonly SubtitleCue[] | undefined, time: number): SubtitleCue[] {
  if (!cues) return [];
  return cues.filter((cue) => time >= cue.start && time < cue.end);
}

/** Where to cut `text` when a cue is split at `ratio` (0-1) of its duration: nearest space, else the exact index. */
export function splitTextAt(text: string, ratio: number): [string, string] {
  const target = Math.max(1, Math.min(text.length - 1, Math.round(text.length * ratio)));
  let best = -1;
  for (let offset = 0; offset < text.length; offset += 1) {
    for (const candidate of [target - offset, target + offset]) {
      if (candidate > 0 && candidate < text.length && /\s/.test(text[candidate]!)) {
        best = candidate;
        break;
      }
    }
    if (best !== -1) break;
  }
  const index = best === -1 ? target : best;
  return [text.slice(0, index).trim(), text.slice(index).trim()];
}

const cueInput = z
  .strictObject({
    start: durationNumber,
    end: durationNumber,
    text: z
      .string()
      .min(1)
      .max(MAX_CUE_TEXT * 2),
    style: captionStyleSchema.optional(),
  })
  .strict();

const addSubtitle = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("add_subtitle"),
      cues: z.array(cueInput).min(1).max(MAX_CUES_PER_OPERATION),
    })
    .strict(),
  (document, operation, context) => {
    const existing = cuesOf(document);
    if (existing.length + operation.cues.length > MAX_SUBTITLE_CUES)
      fail("VIDEO_EDITOR_SUBTITLE_LIMIT");
    const added: SubtitleCue[] = operation.cues.map((cue) => {
      const times = checkedTimes(cue.start, cue.end);
      const next: SubtitleCue = { id: context.id(), ...times, text: checkedText(cue.text) };
      if (cue.style) {
        const style = applyCaptionPatch(undefined, cue.style as CaptionStylePatch);
        if (style) next.style = style;
      }
      return next;
    });
    return {
      document: withCues(document, [...existing, ...added]),
      label: added.length === 1 ? "Add caption" : `Add ${added.length} captions`,
    };
  },
);

const updateSubtitle = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("update_subtitle"),
      cueId: identifier,
      start: durationNumber.optional(),
      end: durationNumber.optional(),
      text: z
        .string()
        .min(1)
        .max(MAX_CUE_TEXT * 2)
        .optional(),
      /** A patch for this cue's own style; `null` removes the cue's style override. */
      style: captionStylePatchSchema.nullable().optional(),
    })
    .strict(),
  (document, operation) => {
    const cues = cuesOf(document);
    const cue = findCue(cues, operation.cueId);
    const times = checkedTimes(operation.start ?? cue.start, operation.end ?? cue.end);
    const next: SubtitleCue = {
      ...cue,
      ...times,
      text: operation.text === undefined ? cue.text : checkedText(operation.text),
    };
    if (operation.style === null) delete next.style;
    else if (operation.style) {
      const style = applyCaptionPatch(cue.style, operation.style);
      if (style) next.style = style;
      else delete next.style;
    }
    if (sameJson(next, cue)) return null;
    return {
      document: withCues(
        document,
        cues.map((candidate) => (candidate.id === cue.id ? next : candidate)),
      ),
      label: "Edit caption",
    };
  },
);

const removeSubtitle = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("remove_subtitle"),
      cueIds: z.array(identifier).min(1).max(MAX_SUBTITLE_CUES).optional(),
      /** Remove every cue. */
      all: z.boolean().optional(),
    })
    .strict(),
  (document, operation) => {
    const cues = cuesOf(document);
    if (!operation.all && !operation.cueIds) fail("VIDEO_EDITOR_SUBTITLE_NOT_FOUND");
    if (operation.all) {
      if (cues.length === 0) return null;
      return { document: withCues(document, []), label: "Clear captions" };
    }
    const ids = new Set(operation.cueIds);
    for (const id of ids) findCue(cues, id);
    return {
      document: withCues(
        document,
        cues.filter((cue) => !ids.has(cue.id)),
      ),
      label: ids.size === 1 ? "Remove caption" : `Remove ${ids.size} captions`,
    };
  },
);

const setSubtitleStyle = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_subtitle_style"),
      /** A preset id (enums.captionPresets). It replaces the style it is applied to. */
      preset: z.string().min(1).max(40).optional(),
      style: captionStylePatchSchema.optional(),
      /** Style only these cues (a per-cue override) instead of the whole document. */
      cueIds: z.array(identifier).min(1).max(MAX_SUBTITLE_CUES).optional(),
    })
    .strict(),
  (document, operation) => {
    const cues = cuesOf(document);
    const restyle = (current: CaptionStyle | undefined): CaptionStyle | undefined => {
      let style = current;
      if (operation.preset)
        style = applyCaptionPatch(undefined, captionPreset(operation.preset).style);
      if (operation.style) style = applyCaptionPatch(style, operation.style);
      return style;
    };
    if (operation.cueIds) {
      const ids = new Set(operation.cueIds);
      for (const id of ids) findCue(cues, id);
      const next = cues.map((cue) => {
        if (!ids.has(cue.id)) return cue;
        const style = restyle(cue.style);
        const { style: _old, ...rest } = cue;
        return style ? { ...rest, style } : rest;
      });
      if (sameJson(next, cues)) return null;
      return { document: withCues(document, next), label: "Style captions" };
    }
    const style = restyle(document.subtitleStyle);
    if (sameJson(style, document.subtitleStyle)) return null;
    const { subtitleStyle: _previous, ...rest } = document;
    return {
      document: (style ? { ...rest, subtitleStyle: style } : rest) as EditorDocument,
      label: "Style captions",
    };
  },
);

const importSrt = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("import_srt"),
      /** The whole .srt or .vtt file as text (format is detected from the content). */
      text: z.string().min(1).max(MAX_SUBTITLE_IMPORT_CHARS),
      /** "append" keeps the current cues (default); "replace" swaps them. */
      mode: z.enum(["append", "replace"]).optional(),
      /** Seconds added to every imported time (negative moves earlier). */
      offset: ranged(CAPTION_RANGES.shift).optional(),
    })
    .strict(),
  (document, operation, context) => {
    const parsed = parseSubtitles(operation.text);
    const offset = operation.offset ?? 0;
    const cues: SubtitleCue[] = [];
    for (const cue of parsed.cues) {
      const start = roundTime(cue.start + offset);
      const end = roundTime(cue.end + offset);
      if (end <= 0.02 || start > VIDEO_EDITOR_MAX_DURATION || end > VIDEO_EDITOR_MAX_DURATION)
        continue;
      cues.push({ id: context.id(), start: Math.max(0, start), end, text: cue.text });
    }
    if (cues.length === 0) fail("VIDEO_EDITOR_SUBTITLE_IMPORT_EMPTY");
    const base = operation.mode === "replace" ? [] : cuesOf(document);
    if (base.length + cues.length > MAX_SUBTITLE_CUES) fail("VIDEO_EDITOR_SUBTITLE_LIMIT");
    return {
      document: withCues(document, [...base, ...cues]),
      label: `Import ${cues.length} captions`,
    };
  },
);

const splitSubtitle = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("split_subtitle"),
      cueId: identifier,
      /** Timeline second to cut at; it must be inside the cue. */
      at: durationNumber,
      /** Character index to cut the text at; default is proportional, at the nearest space. */
      textIndex: z.number().int().min(1).max(MAX_CUE_TEXT).optional(),
    })
    .strict(),
  (document, operation, context) => {
    const cues = cuesOf(document);
    const cue = findCue(cues, operation.cueId);
    if (cues.length >= MAX_SUBTITLE_CUES) fail("VIDEO_EDITOR_SUBTITLE_LIMIT");
    const at = roundTime(operation.at);
    if (at - cue.start < 0.02 || cue.end - at < 0.02) fail("VIDEO_EDITOR_SUBTITLE_RANGE");
    const [first, second] =
      operation.textIndex === undefined
        ? splitTextAt(cue.text, (at - cue.start) / (cue.end - cue.start))
        : [
            cue.text.slice(0, operation.textIndex).trim(),
            cue.text.slice(operation.textIndex).trim(),
          ];
    if (!first || !second) fail("VIDEO_EDITOR_SUBTITLE_TEXT");
    const left: SubtitleCue = { ...cue, end: at, text: first };
    const right: SubtitleCue = { ...cue, id: context.id(), start: at, text: second };
    return {
      document: withCues(document, [
        ...cues.filter((candidate) => candidate.id !== cue.id),
        left,
        right,
      ]),
      label: "Split caption",
    };
  },
);

const mergeSubtitles = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("merge_subtitles"),
      /** Two or more cues; the first (by start time) survives, spanning all of them. */
      cueIds: z.array(identifier).min(2).max(50),
    })
    .strict(),
  (document, operation) => {
    const cues = cuesOf(document);
    const chosen = [...new Set(operation.cueIds)].map((id) => findCue(cues, id));
    if (chosen.length < 2) fail("VIDEO_EDITOR_SUBTITLE_NOT_FOUND");
    const ordered = sortCues(chosen);
    const text = ordered.map((cue) => cue.text).join("\n");
    if (text.length > MAX_CUE_TEXT) fail("VIDEO_EDITOR_SUBTITLE_TEXT");
    const merged: SubtitleCue = {
      ...ordered[0]!,
      start: Math.min(...ordered.map((cue) => cue.start)),
      end: Math.max(...ordered.map((cue) => cue.end)),
      text,
    };
    const drop = new Set(ordered.slice(1).map((cue) => cue.id));
    return {
      document: withCues(
        document,
        cues.filter((cue) => !drop.has(cue.id)).map((cue) => (cue.id === merged.id ? merged : cue)),
      ),
      label: `Merge ${ordered.length} captions`,
    };
  },
);

const shiftSubtitles = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("shift_subtitles"),
      delta: ranged(CAPTION_RANGES.shift),
      /** Cues to move; default is every cue. */
      cueIds: z.array(identifier).min(1).max(MAX_SUBTITLE_CUES).optional(),
    })
    .strict(),
  (document, operation) => {
    const cues = cuesOf(document);
    const ids = operation.cueIds ? new Set(operation.cueIds) : null;
    if (ids) for (const id of ids) findCue(cues, id);
    const delta = roundTime(operation.delta);
    if (delta === 0 || cues.length === 0) return null;
    const next = cues.map((cue) => {
      if (ids && !ids.has(cue.id)) return cue;
      return { ...cue, ...checkedTimes(cue.start + delta, cue.end + delta) };
    });
    return {
      document: withCues(document, next),
      label: `Shift captions ${delta > 0 ? "+" : ""}${delta}s`,
    };
  },
);

/** Cues as plain `{start,end,text}` for the SRT / WebVTT writers. */
export function cuesForExport(document: EditorDocument): ParsedCue[] {
  return cuesOf(document).map((cue) => ({ start: cue.start, end: cue.end, text: cue.text }));
}

export function exportSubtitles(
  document: EditorDocument,
  format: (typeof SUBTITLE_FORMATS)[number],
): string {
  const cues = cuesForExport(document);
  return format === "vtt" ? formatVtt(cues) : formatSrt(cues);
}

export const subtitlesFeature = {
  id: "subtitles",
  title: "Captions and subtitles",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [
    addSubtitle,
    updateSubtitle,
    removeSubtitle,
    setSubtitleStyle,
    importSrt,
    splitSubtitle,
    mergeSubtitles,
    shiftSubtitles,
  ] as const,
  validators: [
    (document) => {
      const ids = new Set<string>();
      for (const cue of document.subtitles ?? []) {
        if (cue.end <= cue.start) fail("VIDEO_EDITOR_SUBTITLE_RANGE");
        if (ids.has(cue.id)) fail("VIDEO_EDITOR_DUPLICATE_SUBTITLE");
        ids.add(cue.id);
      }
    },
  ],
  capabilities: {
    enums: { captionPresets: CAPTION_PRESET_IDS, subtitleFormats: SUBTITLE_FORMATS },
    ranges: {
      "subtitles.count": [0, MAX_SUBTITLE_CUES],
      "subtitles.perOperation": [1, MAX_CUES_PER_OPERATION],
      "subtitles.shift": CAPTION_RANGES.shift,
      "caption.fontSize": CAPTION_RANGES.fontSize,
      "caption.boxOpacity": TEXT_RANGES.boxOpacity,
    },
  },
  agentNotes: [
    "Captions are cues on the project (document.subtitles, absolute timeline seconds, may overlap) drawn over the video in preview and export. add_subtitle takes { type, cues: [{ start, end, text, style? }] } with up to 200 cues per call, so you can fill captions from a transcript in batches (the panel can also make them locally from a clip's speech after the person downloads the model: see get_caption_status; you cannot start that yourself, so transcribe elsewhere and add the cues); update_subtitle { cueId, start?, end?, text?, style? }, remove_subtitle { cueIds } or { all: true }, split_subtitle { cueId, at, textIndex? }, merge_subtitles { cueIds }, shift_subtitles { delta, cueIds? } moves cues by seconds.",
    "set_subtitle_style { preset?, style?, cueIds? } sets the caption look for the whole project (or only for cueIds): preset is one of enums.captionPresets, style takes fontSize, color, background, position (top|middle|bottom) and the title text-style fields (font, weight, italic, align, lineHeight, letterSpacing, outline, shadow, boxOpacity, boxPadding, boxRadius, maxWidth, autoFit, uppercase, animation); null resets a field. import_srt { text, mode?: append|replace, offset? } reads a whole SRT or WebVTT file. Use export_video_subtitles to read the captions back as SRT or WebVTT text.",
  ],
} satisfies EditorFeature;
