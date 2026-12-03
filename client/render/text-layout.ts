// Stream E: laying out and painting one styled block of text. Used by the title stage and
// the caption frame stage (neither imports the other; both import this helper).
//
// Layout is a pure function of a measuring callback, so it is unit-tested with a fake
// context. Painting follows the stored style: font stack, weight, italic, alignment, line
// height, letter spacing, outline, shadow, background box and the animation frame.

import type { DomCanvasContext } from "../dom";
import { fontStack, type ResolvedTextStyle, type TextPosition } from "../../shared/features/text";
import { NEUTRAL_TEXT_FRAME, type TextAnimationFrame } from "../../shared/features/text-animation";
import { hexToRgba, roundedRectPath, type Box } from "./overlay-geometry";

export interface TextLine {
  /** Index range of this line in the display text. */
  start: number;
  end: number;
  text: string;
  /** Rendered width in pixels, including letter spacing. */
  width: number;
}

export interface TextLayout {
  lines: TextLine[];
  fontPx: number;
  /** Distance between baselines. */
  lineHeightPx: number;
  spacingPx: number;
  /** Widest line. */
  contentWidth: number;
  contentHeight: number;
}

export function fontCss(style: ResolvedTextStyle, fontPx: number): string {
  return `${style.italic ? "italic " : ""}${style.weight} ${fontPx}px ${fontStack(style.font)}`;
}

function nativeSpacing(ctx: DomCanvasContext): boolean {
  return typeof ctx.letterSpacing === "string";
}

/** Splits `text` into lines no wider than `maxWidth`, keeping index ranges for reveal animations. */
export function wrapLines(
  text: string,
  maxWidth: number,
  measure: (value: string) => number,
): Array<{ start: number; end: number; text: string; width: number }> {
  const lines: Array<{ start: number; end: number; text: string; width: number }> = [];
  let paragraphStart = 0;
  for (const paragraph of text.split("\n")) {
    const words: Array<{ start: number; end: number }> = [];
    const pattern = /\S+/g;
    for (let match = pattern.exec(paragraph); match; match = pattern.exec(paragraph)) {
      words.push({
        start: paragraphStart + match.index,
        end: paragraphStart + match.index + match[0].length,
      });
    }
    let current: { start: number; end: number } | null = null;
    const push = (range: { start: number; end: number }) => {
      const value = text.slice(range.start, range.end);
      lines.push({ start: range.start, end: range.end, text: value, width: measure(value) });
    };
    for (const word of words) {
      if (!current) {
        current = { ...word };
        continue;
      }
      const candidate = text.slice(current.start, word.end);
      if (measure(candidate) <= maxWidth) current.end = word.end;
      else {
        push(current);
        current = { ...word };
      }
    }
    if (current) push(current);
    // A single word wider than the line is broken by characters.
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.width <= maxWidth || line.text.length < 2 || line.text.includes(" ")) continue;
      const pieces: typeof lines = [];
      let from = line.start;
      for (let at = line.start + 1; at <= line.end; at += 1) {
        if (measure(text.slice(from, at)) > maxWidth && at - 1 > from) {
          const cut = at - 1;
          pieces.push({
            start: from,
            end: cut,
            text: text.slice(from, cut),
            width: measure(text.slice(from, cut)),
          });
          from = cut;
        }
      }
      pieces.push({
        start: from,
        end: line.end,
        text: text.slice(from, line.end),
        width: measure(text.slice(from, line.end)),
      });
      lines.splice(index, 1, ...pieces);
      index += pieces.length - 1;
    }
    if (words.length === 0) {
      // An empty line keeps its vertical space.
      lines.push({ start: paragraphStart, end: paragraphStart, text: "", width: 0 });
    }
    paragraphStart += paragraph.length + 1;
  }
  return lines;
}

export function layoutText(
  ctx: DomCanvasContext,
  text: string,
  style: ResolvedTextStyle,
  fontPx: number,
  maxWidth: number,
  extraSpacingEm = 0,
): TextLayout {
  ctx.font = fontCss(style, fontPx);
  if (nativeSpacing(ctx)) ctx.letterSpacing = "0px";
  const spacingPx = (style.letterSpacing + extraSpacingEm) * fontPx;
  const measure = (value: string) => ctx.measureText(value).width + value.length * spacingPx;
  const lines = wrapLines(text, maxWidth, measure);
  const lineHeightPx = fontPx * style.lineHeight;
  return {
    lines,
    fontPx,
    lineHeightPx,
    spacingPx,
    contentWidth: Math.min(maxWidth, Math.max(0, ...lines.map((line) => line.width))),
    contentHeight: lineHeightPx * lines.length,
  };
}

export interface TextBlockSpec {
  text: string;
  style: ResolvedTextStyle;
  /** Font size in project pixels (scaled by `scale`). */
  fontSize: number;
  color: string;
  background: string;
  position: TextPosition;
  canvasWidth: number;
  canvasHeight: number;
  /** Canvas pixels per project pixel. */
  scale: number;
  /** Clip alpha before the animation's own alpha. */
  alpha: number;
  frame?: TextAnimationFrame;
  /** `ctx.filter` fragments from earlier stages. */
  filters?: readonly string[];
  /** Pixels to push the block away from its anchor (used to stack overlapping captions). */
  stackOffset?: number;
  /** Called inside save() once the block's box is known, to apply composite and transform. */
  beforeDraw?(box: Box): void;
}

export interface TextBlockResult {
  /** The painted box (including padding) before the animation moved it. */
  box: Box;
  fontPx: number;
}

const SAFE_HEIGHT = 0.76;

/** Lays out and paints one block. Returns its box, or null when nothing was drawn. */
export function renderTextBlock(
  ctx: DomCanvasContext,
  spec: TextBlockSpec,
): TextBlockResult | null {
  const { style, canvasWidth: width, canvasHeight: height } = spec;
  const display = style.uppercase ? spec.text.toUpperCase() : spec.text;
  if (display.trim().length === 0) return null;
  const frame = spec.frame ?? NEUTRAL_TEXT_FRAME;
  let fontPx = Math.max(8, spec.fontSize * spec.scale);
  const maxLine = width * style.maxWidth;
  const paddingFor = (px: number) =>
    style.boxPadding > 0 ? Math.max(8, px * style.boxPadding) : 0;
  let layout = layoutText(ctx, display, style, fontPx, maxLine, frame.spacing);
  if (style.autoFit) {
    for (let attempt = 0; attempt < 14; attempt += 1) {
      if (layout.contentHeight + paddingFor(fontPx) * 2 <= height * SAFE_HEIGHT || fontPx <= 8)
        break;
      fontPx = Math.max(8, fontPx * 0.9);
      layout = layoutText(ctx, display, style, fontPx, maxLine, frame.spacing);
    }
  }
  if (layout.lines.length === 0) return null;
  const padding = paddingFor(fontPx);
  const boxWidth = layout.contentWidth + padding * 2;
  const boxHeight = layout.contentHeight + padding * 2;
  const margin = width * ((1 - style.maxWidth) / 2);
  const x =
    style.align === "left"
      ? margin
      : style.align === "right"
        ? width - margin - boxWidth
        : (width - boxWidth) / 2;
  const stack = spec.stackOffset ?? 0;
  const y =
    spec.position === "top"
      ? height * 0.12 + stack
      : spec.position === "middle"
        ? (height - boxHeight) / 2 + stack
        : height * 0.88 - boxHeight - stack;
  const box: Box = { x, y, w: boxWidth, h: boxHeight };
  const alpha = Math.max(0, Math.min(1, spec.alpha * frame.alpha));
  if (alpha <= 0) return { box, fontPx };

  ctx.save();
  spec.beforeDraw?.(box);
  const filters = [...(spec.filters ?? [])];
  if (frame.blur > 0.001) filters.push(`blur(${(frame.blur * fontPx).toFixed(2)}px)`);
  if (filters.length > 0) ctx.filter = filters.join(" ");
  // Animation transform about the box centre.
  const cx = x + boxWidth / 2;
  const cy = y + boxHeight / 2;
  const animated =
    frame.dx !== 0 ||
    frame.dy !== 0 ||
    frame.scaleX !== 1 ||
    frame.scaleY !== 1 ||
    frame.rotate !== 0 ||
    frame.skew !== 0;
  if (animated) {
    ctx.translate(cx + frame.dx * fontPx, cy + frame.dy * fontPx);
    if (frame.rotate !== 0) ctx.rotate((frame.rotate * Math.PI) / 180);
    if (frame.skew !== 0) ctx.transform(1, 0, frame.skew, 1, 0, 0);
    ctx.scale(Math.max(0.001, frame.scaleX), Math.max(0.001, frame.scaleY));
    ctx.translate(-cx, -cy);
  }
  if (frame.wipe !== null) {
    ctx.beginPath();
    ctx.rect(x - 4, y - 4, (boxWidth + 8) * frame.wipe, boxHeight + 8);
    ctx.clip();
  }
  if (style.boxOpacity > 0) {
    ctx.globalAlpha = alpha * style.boxOpacity;
    ctx.fillStyle = spec.background;
    if (style.boxRadius > 0) {
      ctx.beginPath();
      roundedRectPath(ctx, x, y, boxWidth, boxHeight, style.boxRadius * fontPx);
      ctx.fill();
    } else {
      ctx.fillRect(x, y, boxWidth, boxHeight);
    }
  }
  ctx.globalAlpha = alpha;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = fontCss(style, fontPx);
  const native = nativeSpacing(ctx);
  if (native) ctx.letterSpacing = `${layout.spacingPx}px`;
  const lineOffset = (layout.lineHeightPx - fontPx * 1.2) / 2;
  const contentX = x + padding;
  layout.lines.forEach((line, index) => {
    const visibleEnd =
      frame.visibleChars === null ? line.end : Math.min(line.end, frame.visibleChars);
    if (visibleEnd <= line.start) return;
    const text = display.slice(line.start, visibleEnd);
    const lineX =
      style.align === "left"
        ? contentX
        : style.align === "right"
          ? contentX + layout.contentWidth - line.width
          : contentX + (layout.contentWidth - line.width) / 2;
    const lineY = y + padding + index * layout.lineHeightPx + lineOffset;
    paintLine(ctx, text, lineX, lineY, layout.spacingPx, native, spec);
  });
  if (native) ctx.letterSpacing = "0px";
  ctx.restore();
  return { box, fontPx };
}

function drawRun(
  ctx: DomCanvasContext,
  text: string,
  x: number,
  y: number,
  spacingPx: number,
  native: boolean,
  stroke: boolean,
): void {
  const paint = (value: string, at: number) => {
    if (stroke) ctx.strokeText(value, at, y);
    else ctx.fillText(value, at, y);
  };
  if (native || spacingPx === 0) {
    paint(text, x);
    return;
  }
  let cursor = x;
  for (const character of Array.from(text)) {
    paint(character, cursor);
    cursor += ctx.measureText(character).width + spacingPx;
  }
}

function paintLine(
  ctx: DomCanvasContext,
  text: string,
  x: number,
  y: number,
  spacingPx: number,
  native: boolean,
  spec: TextBlockSpec,
): void {
  const { style, scale } = spec;
  const alphaNow = ctx.globalAlpha;
  const shadow = style.shadow;
  const applyShadow = () => {
    if (!shadow) return;
    ctx.shadowColor = hexToRgba(shadow.color, shadow.opacity);
    ctx.shadowBlur = shadow.blur * scale;
    ctx.shadowOffsetX = shadow.x * scale;
    ctx.shadowOffsetY = shadow.y * scale;
  };
  const clearShadow = () => {
    ctx.shadowColor = "rgba(0, 0, 0, 0)";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  };
  ctx.globalAlpha = alphaNow;
  if (style.outline) {
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1, style.outline.width * scale * 2);
    ctx.strokeStyle = style.outline.color;
    applyShadow();
    drawRun(ctx, text, x, y, spacingPx, native, true);
    clearShadow();
    ctx.fillStyle = spec.color;
    drawRun(ctx, text, x, y, spacingPx, native, false);
    return;
  }
  ctx.fillStyle = spec.color;
  applyShadow();
  drawRun(ctx, text, x, y, spacingPx, native, false);
  clearShadow();
}
