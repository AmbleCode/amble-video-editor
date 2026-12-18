// Turns a project saved by the earlier Amble editor into the framed editor's project format.
// Pure and read-only: the earlier files are never written. Anything with no equivalent is listed
// in `notes` so the person is told, and it stays available in the earlier editor.
import type { EditorDocument, VideoClip } from "./editor";
import type { ClipKeyframes, Keyframe as SourceKeyframe } from "./features/keyframes";
import { resolveTransform } from "./features/transform";
import { sourceSpan } from "./features/speed";

export interface ImportedMedia {
  mediaId: string;
  key: string;
  name: string;
  mime: string;
  bytes: number;
}

export interface ImportedProject {
  id: string;
  name: string;
  /** Editor project, as the editor's own file format stores it. */
  project: Record<string, unknown>;
  media: ImportedMedia[];
  notes: string[];
}

type MediaClip = Extract<VideoClip, { kind: "media" }>;
type TitleClip = Extract<VideoClip, { kind: "title" }>;
type ShapeClip = Extract<VideoClip, { kind: "shape" }>;
type Note = (text: string) => void;
type Json = Record<string, unknown>;

const DEFAULT_SHAPE_TILE = 0.15;

const FONTS: Record<string, string> = {
  sans: "Arial",
  serif: "Georgia",
  mono: "Courier New",
};

const FAMILY_OF_EASING: Record<string, string> = {
  quad: "Quad",
  cubic: "Cubic",
  quart: "Quart",
  quint: "Quint",
  sine: "Sine",
  expo: "Expo",
  circ: "Circ",
  back: "Back",
  elastic: "Elastic",
  bounce: "Bounce",
};

const TRANSITIONS: Record<string, { type: string; direction?: string }> = {
  fade: { type: "crossfade" },
  dissolve: { type: "crossfade" },
  "wipe-left": { type: "wipe", direction: "left" },
  "wipe-right": { type: "wipe", direction: "right" },
  "wipe-up": { type: "wipe", direction: "up" },
  "wipe-down": { type: "wipe", direction: "down" },
  "slide-left": { type: "slide", direction: "left" },
  "slide-right": { type: "slide", direction: "right" },
  "slide-up": { type: "slide", direction: "up" },
  "slide-down": { type: "slide", direction: "down" },
  "zoom-in": { type: "zoom", direction: "in" },
  "zoom-out": { type: "zoom", direction: "out" },
  "push-left": { type: "push", direction: "left" },
  "push-right": { type: "push", direction: "right" },
  "push-up": { type: "push", direction: "up" },
  "push-down": { type: "push", direction: "down" },
  iris: { type: "circleReveal" },
  "dip-black": { type: "dipToBlack" },
  "dip-white": { type: "dipToWhite" },
};

function rgba(hex: string, opacity: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${opacity})`;
}

function easing(frame: SourceKeyframe, note: Note): Json {
  const name = frame.easing ?? "linear";
  if (name === "bezier") {
    const [x1, y1, x2, y2] = frame.bezier ?? [0.25, 0.1, 0.25, 1];
    return { easing: "bezier", bezierHandles: { out: { x: x1, y: y1 }, in: { x: x2, y: y2 } } };
  }
  if (name === "steps") {
    note("Stepped keyframes hold each value instead of stepping between them.");
    return { easing: "hold" };
  }
  const match = /^([a-z]+)-(in-out|in|out)$/u.exec(name);
  const family = match ? FAMILY_OF_EASING[match[1]!] : undefined;
  if (match && family) {
    const side = { in: "In", out: "Out", "in-out": "InOut" }[match[2]!];
    return { easing: `ease${side}${family}` };
  }
  return { easing: name };
}

function keyframesOf(
  clip: { id: string; keyframes?: ClipKeyframes | undefined },
  size: { width: number; height: number },
  offset: { x: number; y: number },
  note: Note,
  scale: { x: number; y: number } = { x: 1, y: 1 },
): { keyframes: Json[]; volume: { time: number; value: number }[] } {
  const keyframes: Json[] = [];
  let volume: { time: number; value: number }[] = [];
  const add = (property: string, frames: SourceKeyframe[], value: (input: number) => number) => {
    frames.forEach((frame, index) => {
      keyframes.push({
        id: `${clip.id}:${property}:${index}`,
        time: frame.t,
        property,
        value: value(frame.value),
        ...easing(frame, note),
      });
    });
  };
  for (const [property, frames] of Object.entries(clip.keyframes ?? {})) {
    if (property === "transform.x") add("position.x", frames, (v) => v * size.width + offset.x);
    else if (property === "transform.y")
      add("position.y", frames, (v) => v * size.height + offset.y);
    else if (property === "transform.scale") {
      add("scale.x", frames, (v) => v * scale.x);
      add("scale.y", frames, (v) => v * scale.y);
    } else if (property === "transform.rotation") add("rotation", frames, (v) => v);
    else if (property === "opacity") add("opacity", frames, (v) => v);
    else if (property === "volume") volume = frames.map((f) => ({ time: f.t, value: f.value }));
    else note(`Animation of "${property}" was not carried over.`);
  }
  return { keyframes, volume };
}

function effectsOf(clip: VideoClip, note: Note): Json[] {
  const filters = "filters" in clip ? clip.filters : undefined;
  if ("color" in clip && clip.color) note("Colour grading and LUTs were not carried over.");
  if ("mask" in clip && clip.mask) note("Masks were not carried over.");
  if (!filters) return [];
  const effects: Json[] = [];
  const add = (type: string, params: Json) =>
    effects.push({ id: `${clip.id}:${type}`, type, params, enabled: true });
  if (filters.brightness) add("brightness", { value: filters.brightness * 100 });
  if (filters.contrast) add("contrast", { value: 1 + filters.contrast });
  if (filters.saturation) add("saturation", { value: 1 + filters.saturation });
  if (filters.hue) add("hue", { rotation: filters.hue });
  if (filters.blur) add("blur", { radius: filters.blur });
  if (filters.grayscale) add("grayscale", { amount: filters.grayscale });
  if (filters.sepia) add("sepia", { amount: filters.sepia });
  if (filters.invert) add("invert", { amount: filters.invert });
  if (filters.vignette) add("vignette", { amount: filters.vignette });
  if (filters.grain) add("grain", { amount: filters.grain });
  if (filters.sharpen) add("sharpen", { amount: filters.sharpen });
  return effects;
}

/** The picture's placement, and how far its anchor sits from the middle of the frame. */
function mediaPlacement(document: EditorDocument, clip: MediaClip) {
  const { width, height } = document;
  const asset = document.assets.find((candidate) => candidate.id === clip.assetId);
  const transform = resolveTransform(clip);
  const crop = clip.crop;
  // The earlier editor scaled about a point of the fitted picture; keep that point in place.
  const cropped = {
    width: (asset?.width ?? width) * (1 - (crop?.l ?? 0) - (crop?.r ?? 0)),
    height: (asset?.height ?? height) * (1 - (crop?.t ?? 0) - (crop?.b ?? 0)),
  };
  const fit = clip.fit ?? "contain";
  const fitted = Math.min(width / cropped.width, height / cropped.height);
  const picture =
    fit === "contain"
      ? { width: cropped.width * fitted, height: cropped.height * fitted }
      : { width, height };
  const offset = {
    x: (transform.anchorX - 0.5) * picture.width,
    y: (transform.anchorY - 0.5) * picture.height,
  };
  return {
    offset,
    transform: {
      position: {
        x: transform.x * width + offset.x,
        y: transform.y * height + offset.y,
      },
      scale: {
        x: transform.scale * (transform.flipH ? -1 : 1),
        y: transform.scale * (transform.flipV ? -1 : 1),
      },
      rotation: transform.rotation,
      anchor: { x: transform.anchorX, y: transform.anchorY },
      opacity: clip.opacity,
      fitMode: fit,
      ...(crop
        ? {
            crop: { x: crop.l, y: crop.t, width: 1 - crop.l - crop.r, height: 1 - crop.t - crop.b },
          }
        : {}),
    },
  };
}

function chromaKeyOf(key: NonNullable<MediaClip["chromaKey"]>): Json {
  const channel = (at: number) => Number.parseInt(key.color.slice(at, at + 2), 16) / 255;
  return {
    enabled: key.enabled,
    keyColor: { r: channel(1), g: channel(3), b: channel(5) },
    tolerance: key.similarity,
    edgeSoftness: key.smoothness,
    spillSuppression: key.spill,
  };
}

/** Volume, fades and their automation. */
function soundOf(clip: MediaClip, automation: { time: number; value: number }[]): Json {
  const faded = clip.fadeIn || clip.fadeOut;
  return {
    volume: clip.muted ? 0 : clip.volume,
    ...(faded ? { fade: { fadeIn: clip.fadeIn ?? 0, fadeOut: clip.fadeOut ?? 0 } } : {}),
    ...(automation.length ? { automation: { volume: automation } } : {}),
  };
}

function mediaClip(document: EditorDocument, clip: MediaClip, note: Note): Json {
  const placement = mediaPlacement(document, clip);
  const animated = keyframesOf(clip, document, placement.offset, note);
  const speed = clip.speed ?? 1;
  if (clip.audio) note("Clip pan, equaliser and audio effects were not carried over.");
  return {
    id: clip.id,
    mediaId: clip.assetId,
    trackId: clip.trackId,
    startTime: clip.start,
    duration: clip.duration,
    inPoint: clip.inPoint,
    outPoint: clip.inPoint + sourceSpan(clip),
    effects: effectsOf(clip, note),
    audioEffects: [],
    transform: placement.transform,
    ...(clip.blendMode ? { blendMode: clip.blendMode } : {}),
    ...soundOf(clip, animated.volume),
    keyframes: animated.keyframes,
    ...(speed !== 1 ? { speed } : {}),
    ...(clip.reverse ? { reversed: true } : {}),
    ...(clip.chromaKey ? { chromaKey: chromaKeyOf(clip.chromaKey) } : {}),
  };
}

/** Where a title or shape sits: fractions of the frame, measured from the top left. */
function overlayTransform(
  clip: TitleClip | ShapeClip,
  base: { x: number; y: number },
  scale: { x: number; y: number },
): Json {
  const transform = resolveTransform(clip);
  return {
    position: { x: base.x + transform.x, y: base.y + transform.y },
    scale: {
      x: scale.x * transform.scale * (transform.flipH ? -1 : 1),
      y: scale.y * transform.scale * (transform.flipV ? -1 : 1),
    },
    rotation: transform.rotation,
    anchor: { x: 0.5, y: 0.5 },
    opacity: clip.opacity,
  };
}

/** Titles and shapes are placed in frame fractions, so their animation is too. */
function overlayKeyframes(
  clip: TitleClip | ShapeClip,
  base: { x: number; y: number },
  scale: { x: number; y: number },
  note: Note,
): Json[] {
  return keyframesOf(clip, { width: 1, height: 1 }, base, note, scale).keyframes;
}

type Title = TitleClip["title"];

function titleBox(title: Title): Json {
  const opacity = title.boxOpacity ?? 0.72;
  if (opacity <= 0) return {};
  const padding = (title.boxPadding ?? 0.3) * title.fontSize;
  return {
    backgroundBox: {
      color: rgba(title.background, opacity),
      paddingX: padding,
      paddingY: padding,
      radius: (title.boxRadius ?? 0) * title.fontSize,
    },
  };
}

function titleEdges({ outline, shadow }: Title): Json {
  return {
    ...(outline ? { strokeColor: outline.color, strokeWidth: outline.width } : {}),
    ...(shadow
      ? {
          shadowColor: rgba(shadow.color, shadow.opacity),
          shadowBlur: shadow.blur,
          shadowOffsetX: shadow.x,
          shadowOffsetY: shadow.y,
        }
      : {}),
  };
}

function titleStyleOf(title: Title): Json {
  return {
    fontFamily: FONTS[title.font ?? "sans"] ?? "Arial",
    fontSize: title.fontSize,
    fontWeight: Math.round((title.weight ?? 600) / 100) * 100,
    fontStyle: title.italic ? "italic" : "normal",
    color: title.color,
    textAlign: title.align ?? "center",
    verticalAlign: "middle",
    lineHeight: title.lineHeight ?? 1.2,
    letterSpacing: (title.letterSpacing ?? 0) * title.fontSize,
    ...titleBox(title),
    ...titleEdges(title),
  };
}

function titleAnimation({ animation }: Title): Json {
  if (!animation || animation.preset === "none") return {};
  const out = animation.out && animation.out !== "none" ? animation.out : null;
  return {
    animation: {
      preset: animation.preset,
      params: {},
      inDuration: animation.duration,
      outDuration: out ? animation.duration : 0,
      ...(out ? { out: { preset: out, params: {} } } : {}),
    },
  };
}

function textClip(clip: TitleClip, note: Note): Json {
  const title = clip.title;
  const y = { top: 0.15, middle: 0.5, bottom: 0.85 }[title.position];
  return {
    id: clip.id,
    trackId: clip.trackId,
    startTime: clip.start,
    duration: clip.duration,
    text: title.uppercase ? title.text.toUpperCase() : title.text,
    style: titleStyleOf(title),
    transform: overlayTransform(clip, { x: 0.5, y }, { x: 1, y: 1 }),
    ...titleAnimation(title),
    keyframes: overlayKeyframes(clip, { x: 0.5, y }, { x: 1, y: 1 }, note),
    effects: effectsOf(clip, note),
    ...(clip.blendMode ? { blendMode: clip.blendMode } : {}),
  };
}

function shapeClip(
  document: EditorDocument,
  clip: ShapeClip,
  note: Note,
): { shape?: Json; text?: Json } {
  const shape = clip.shape;
  const center = { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
  const base = {
    id: clip.id,
    trackId: clip.trackId,
    startTime: clip.start,
    duration: clip.duration,
    effects: effectsOf(clip, note),
    ...(clip.blendMode ? { blendMode: clip.blendMode } : {}),
  };
  const shortSide = Math.min(document.width, document.height);
  const box = { width: shape.width * document.width, height: shape.height * document.height };
  if (shape.type === "sticker") {
    return {
      text: {
        ...base,
        text: shape.emoji ?? "⭐",
        style: {
          fontFamily: "Arial",
          fontSize: Math.round(Math.min(box.width, box.height)),
          fontWeight: 400,
          fontStyle: "normal",
          color: shape.fill,
          textAlign: "center",
          verticalAlign: "middle",
          lineHeight: 1.2,
          letterSpacing: 0,
        },
        transform: overlayTransform(clip, center, { x: 1, y: 1 }),
        keyframes: overlayKeyframes(clip, center, { x: 1, y: 1 }, note),
      },
    };
  }
  if (shape.type === "svg") {
    note("Imported SVG drawings were not carried over.");
    return {};
  }
  if (shape.type === "speech-bubble") note("Speech bubbles became rounded rectangles.");
  const boxed = ["rectangle", "ellipse", "speech-bubble"].includes(shape.type);
  const type = shape.type === "speech-bubble" ? "rectangle" : shape.type;
  const tile = shortSide * DEFAULT_SHAPE_TILE;
  const scale = boxed ? { x: 1, y: 1 } : { x: box.width / tile, y: box.height / tile };
  return {
    shape: {
      ...base,
      type: "shape",
      shapeType: type,
      style: {
        fill: { type: "solid", color: shape.fill, opacity: shape.fillOpacity ?? 1 },
        stroke: { color: shape.stroke, width: shape.strokeWidth, opacity: 1 },
        ...(shape.cornerRadius
          ? { cornerRadius: (shape.cornerRadius * Math.min(box.width, box.height)) / 2 }
          : {}),
        ...(shape.sides ? { points: shape.sides } : {}),
        ...(shape.innerRadius ? { innerRadius: shape.innerRadius } : {}),
        ...(shape.shadow
          ? {
              shadow: {
                color: rgba(shape.shadow.color, shape.shadow.opacity),
                blur: shape.shadow.blur,
                offsetX: shape.shadow.x,
                offsetY: shape.shadow.y,
              },
            }
          : {}),
      },
      ...(boxed
        ? {
            extent: {
              width: (box.width * 1080) / shortSide,
              height: (box.height * 1080) / shortSide,
            },
          }
        : {}),
      transform: overlayTransform(clip, center, scale),
      keyframes: overlayKeyframes(clip, center, scale, note),
    },
  };
}

function transitionsOf(document: EditorDocument, trackId: string, note: Note): Json[] {
  const clips = document.clips
    .filter((clip) => clip.trackId === trackId)
    .sort((a, b) => a.start - b.start);
  const result: Json[] = [];
  for (const clip of clips) {
    const transition = "transition" in clip ? clip.transition : undefined;
    for (const edge of ["in", "out"] as const) {
      const value = transition?.[edge];
      if (!value) continue;
      const mapped = TRANSITIONS[value.type];
      if (!mapped || clip.kind !== "media") {
        note("Some transitions were not carried over.");
        continue;
      }
      const before =
        edge === "in"
          ? clips.find(
              (other) =>
                other.kind === "media" &&
                Math.abs(other.start + other.duration - clip.start) <= 0.011,
            )
          : undefined;
      result.push({
        id: `${clip.id}:${edge}`,
        ...(before ? { clipAId: before.id, clipBId: clip.id } : { clipAId: clip.id, edge }),
        type: mapped.type,
        duration: value.duration,
        params: mapped.direction ? { direction: mapped.direction } : {},
      });
    }
  }
  return result;
}

export function importEditorDocument(input: {
  id: string;
  document: EditorDocument;
  now: number;
}): ImportedProject {
  const { document } = input;
  const notes = new Set<string>();
  const note: Note = (text) => notes.add(text);

  const media: ImportedMedia[] = [];
  const items = document.assets.map((asset) => {
    if (asset.source.kind === "store" && !asset.missing) {
      media.push({
        mediaId: asset.id,
        key: asset.source.key,
        name: asset.name,
        mime: asset.mime,
        bytes: asset.bytes,
      });
    } else note(`"${asset.name}" needs to be added again: its file is not in the editor.`);
    return {
      id: asset.id,
      name: asset.name,
      type: asset.kind,
      fileHandle: null,
      blob: null,
      metadata: {
        duration: asset.duration ?? 0,
        width: asset.width ?? 0,
        height: asset.height ?? 0,
        frameRate: asset.kind === "video" ? document.fps : 0,
        codec: "",
        sampleRate: 48_000,
        channels: 2,
        fileSize: asset.bytes,
      },
      thumbnailUrl: null,
      waveformData: null,
    };
  });

  const textClips: Json[] = [];
  const shapeClips: Json[] = [];
  const clipsByTrack = new Map<string, Json[]>();
  for (const clip of document.clips) {
    if (clip.kind === "media") {
      const list = clipsByTrack.get(clip.trackId) ?? [];
      list.push(mediaClip(document, clip, note));
      clipsByTrack.set(clip.trackId, list);
    } else if (clip.kind === "title") textClips.push(textClip(clip, note));
    else if (clip.kind === "shape") {
      const converted = shapeClip(document, clip, note);
      if (converted.shape) shapeClips.push(converted.shape);
      if (converted.text) textClips.push(converted.text);
    } else note("Adjustment layers were not carried over.");
  }

  // The earlier editor drew later tracks on top; this one draws the first track on top.
  const tracks = document.tracks.toReversed().map((track) => ({
    id: track.id,
    type: track.kind === "title" ? "text" : track.kind,
    name: track.name,
    clips: clipsByTrack.get(track.id) ?? [],
    transitions: transitionsOf(document, track.id, note),
    locked: track.locked ?? false,
    hidden: track.hidden,
    muted: track.muted,
    solo: track.solo ?? false,
  }));

  const captionStyle = document.subtitleStyle;
  const subtitles = (document.subtitles ?? []).map((cue) => {
    const style = { ...captionStyle, ...cue.style };
    return {
      id: cue.id,
      text: cue.text,
      startTime: cue.start,
      endTime: cue.end,
      style: {
        fontFamily: FONTS[style.font ?? "sans"] ?? "Arial",
        fontSize: style.fontSize ?? 44,
        color: style.color ?? "#ffffff",
        backgroundColor: rgba(style.background ?? "#000000", style.boxOpacity ?? 0.6),
        position: style.position === "middle" ? "center" : (style.position ?? "bottom"),
      },
    };
  });

  if (document.masterAudio) note("Master audio settings were not carried over.");
  if (document.range) note("The in and out range was not carried over.");

  const duration = document.clips.reduce(
    (longest, clip) => Math.max(longest, clip.start + clip.duration),
    0,
  );
  return {
    id: input.id,
    name: document.title,
    media,
    notes: [...notes],
    project: {
      id: input.id,
      name: document.title,
      createdAt: input.now,
      modifiedAt: input.now,
      settings: {
        width: document.width,
        height: document.height,
        frameRate: document.fps,
        sampleRate: 48_000,
        channels: 2,
      },
      mediaLibrary: { items },
      timeline: {
        tracks,
        subtitles,
        duration,
        markers: (document.markers ?? []).map((marker) => ({
          id: marker.id,
          time: marker.time,
          label: marker.label,
          color: marker.color ?? "#f59e0b",
        })),
        ...(document.background.toLowerCase() === "#000000"
          ? {}
          : { backgroundFillMode: "color", layoutBackgroundColor: document.background }),
      },
      textClips,
      shapeClips,
      motionCompositions: [],
      motionInstances: [],
    },
  };
}
