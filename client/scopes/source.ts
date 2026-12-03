import type { DomCanvas } from "../dom";

// The preview owns the canvas; scopes only read it. Same pattern as the waveform source: the
// preview registers its canvas while mounted, and the Color tab asks for a snapshot.
let current: DomCanvas | null = null;

export function setScopeCanvas(canvas: DomCanvas | null): void {
  current = canvas;
}

/** Pixels of the preview as last drawn, or null when no preview is mounted or readable. */
export function readPreviewPixels(): {
  data: Uint8ClampedArray;
  width: number;
  height: number;
} | null {
  const canvas = current;
  if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
  const context = canvas.getContext("2d");
  if (!context) return null;
  // The full frame is read once per click; computeScopes samples it down.
  try {
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return { data: image.data, width: image.width, height: image.height };
  } catch {
    return null; // a tainted canvas (cross-origin media) refuses to be read
  }
}
