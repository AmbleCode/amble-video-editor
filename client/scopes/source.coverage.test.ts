import { afterEach, describe, expect, test } from "vitest";
import type { DomCanvas } from "../dom";
import { readPreviewPixels, setScopeCanvas } from "./source";

function canvas(over: Partial<DomCanvas> & { image?: unknown; throws?: boolean; noContext?: boolean } = {}) {
  return {
    width: 2,
    height: 1,
    getContext: () =>
      over.noContext
        ? null
        : {
            getImageData: (_x: number, _y: number, w: number, h: number) => {
              if (over.throws) throw new Error("SecurityError");
              return over.image ?? { data: new Uint8ClampedArray(w * h * 4).fill(7), width: w, height: h };
            },
          },
    ...over,
  } as unknown as DomCanvas;
}

describe("scope source", () => {
  afterEach(() => setScopeCanvas(null));

  test("no canvas registered gives null", () => {
    expect(readPreviewPixels()).toBeNull();
  });

  test("reads the full frame of the registered canvas", () => {
    setScopeCanvas(canvas({ width: 3, height: 2 }));
    const frame = readPreviewPixels()!;
    expect(frame.width).toBe(3);
    expect(frame.height).toBe(2);
    expect(frame.data).toHaveLength(24);
    expect(frame.data[0]).toBe(7);
  });

  test("an empty, context-less or tainted canvas gives null", () => {
    setScopeCanvas(canvas({ width: 0 }));
    expect(readPreviewPixels()).toBeNull();
    setScopeCanvas(canvas({ height: 0 }));
    expect(readPreviewPixels()).toBeNull();
    setScopeCanvas(canvas({ noContext: true }));
    expect(readPreviewPixels()).toBeNull();
    setScopeCanvas(canvas({ throws: true }));
    expect(readPreviewPixels()).toBeNull();
  });

  test("unregistering clears it", () => {
    setScopeCanvas(canvas());
    setScopeCanvas(null);
    expect(readPreviewPixels()).toBeNull();
  });
});
