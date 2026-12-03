// Stream E: small pure drawing helpers shared by the text, shapes and subtitles stages.
// They only use the path API every canvas has (no roundRect, no Path2D), so a fake context
// can record them in tests. Not a stage; stages never import each other, they import this.

import type { DomCanvasContext } from "../dom";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Pt {
  x: number;
  y: number;
}

/** #rrggbb and an alpha 0-1 to an rgba() colour. Falls back to the input for odd values. */
export function hexToRgba(hex: string, alpha: number): string {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return hex;
  const value = parseInt(match[1]!, 16);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${a})`;
}

/** Adds a rounded rectangle subpath (radius clamped to half the shorter side). */
export function roundedRectPath(
  ctx: DomCanvasContext,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
  ctx.lineTo(x + w, y + h - r);
  ctx.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
  ctx.lineTo(x, y + r);
  ctx.arc(x + r, y + r, r, Math.PI, (Math.PI * 3) / 2);
  ctx.closePath();
}

/** Vertices of a regular polygon inscribed in the box ellipse, first vertex at the top. */
export function polygonPoints(box: Box, sides: number): Pt[] {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const n = Math.max(3, Math.round(sides));
  const points: Pt[] = [];
  for (let i = 0; i < n; i += 1) {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    points.push({ x: cx + (Math.cos(angle) * box.w) / 2, y: cy + (Math.sin(angle) * box.h) / 2 });
  }
  return points;
}

/** Vertices of a star (outer and inner points alternating), first point at the top. */
export function starPoints(box: Box, points: number, innerRatio: number): Pt[] {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const n = Math.max(3, Math.round(points));
  const result: Pt[] = [];
  for (let i = 0; i < n * 2; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / n;
    const radius = i % 2 === 0 ? 1 : innerRatio;
    result.push({
      x: cx + (Math.cos(angle) * box.w * radius) / 2,
      y: cy + (Math.sin(angle) * box.h * radius) / 2,
    });
  }
  return result;
}

export function polyPath(ctx: DomCanvasContext, points: readonly Pt[]): void {
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.closePath();
}
