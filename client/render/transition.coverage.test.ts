import { describe, expect, test } from "vitest";
import type { DomCanvasContext } from "../dom";
import type { TransitionPose } from "../../shared/features/transition";
import { applyPoseToState, poseIsInvisible, revealEffect, tintEffect } from "./transition";
import type { RenderFrameState } from "./types";

const pose = (over: Partial<TransitionPose> = {}): TransitionPose => ({
  alpha: 1,
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  tint: null,
  reveal: null,
  ...over,
});

function recordingContext() {
  const calls: Array<[string, ...unknown[]]> = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      return (...args: unknown[]) => {
        calls.push([key, ...args]);
      };
    },
    set(target, key: string, value) {
      target[key] = value;
      calls.push([`set:${key}`, value]);
      return true;
    },
  }) as unknown as DomCanvasContext;
  return { ctx, calls };
}

function frame(): RenderFrameState {
  return {
    alpha: 0.5,
    dest: { x: 100, y: 100, w: 200, h: 100 },
    anchor: { x: 200, y: 150 },
    effects: [],
  } as unknown as RenderFrameState;
}

describe("transition poses", () => {
  test("poseIsInvisible", () => {
    expect(poseIsInvisible(pose())).toBe(false);
    expect(poseIsInvisible(pose({ alpha: 0 }))).toBe(true);
    expect(poseIsInvisible(pose({ reveal: { kind: "rect", x0: 0, y0: 0, x1: 0, y1: 1 } }))).toBe(true);
    expect(poseIsInvisible(pose({ reveal: { kind: "rect", x0: 0, y0: 0, x1: 1, y1: 0 } }))).toBe(true);
    expect(poseIsInvisible(pose({ reveal: { kind: "rect", x0: 0, y0: 0, x1: 0.5, y1: 1 } }))).toBe(false);
    expect(poseIsInvisible(pose({ reveal: { kind: "circle", radius: 0 } }))).toBe(true);
    expect(poseIsInvisible(pose({ reveal: { kind: "circle", radius: 0.2 } }))).toBe(false);
    expect(poseIsInvisible(pose({ reveal: { kind: "dither", amount: 0 } }))).toBe(true);
    expect(poseIsInvisible(pose({ reveal: { kind: "dither", amount: 0.3 } }))).toBe(false);
  });

  test("an identity pose only multiplies alpha", () => {
    const state = frame();
    applyPoseToState(state, pose({ alpha: 0.5 }), 1000, 500);
    expect(state.alpha).toBe(0.25);
    expect(state.dest).toEqual({ x: 100, y: 100, w: 200, h: 100 });
    expect(state.effects).toHaveLength(0);
  });

  test("offset moves and scale resizes about the centre, pivot follows", () => {
    const state = frame();
    applyPoseToState(state, pose({ offsetX: 0.1, offsetY: -0.2, scale: 0.5 }), 1000, 500);
    expect(state.dest).toEqual({ x: 250, y: 25, w: 100, h: 50 });
    // The pivot was the centre (200,150): scaled about the centre it stays, then shifts.
    expect(state.anchor).toEqual({ x: 300, y: 50 });
  });

  test("reveal and tint become pixel effects", () => {
    const state = frame();
    applyPoseToState(
      state,
      pose({ reveal: { kind: "circle", radius: 0.5 }, tint: { color: "#000000", amount: 0.4 } }),
      100,
      100,
    );
    expect(state.effects.map((effect) => effect.id)).toEqual([
      "transition-circle",
      "transition-tint",
    ]);
  });
});

describe("transition pixel effects", () => {
  test("rect reveal keeps only the visible rectangle", () => {
    const { ctx, calls } = recordingContext();
    revealEffect({ kind: "rect", x0: 0.25, y0: 0, x1: 0.75, y1: 0.5 }).apply(ctx, 200, 100);
    expect(calls).toContainEqual(["set:globalCompositeOperation", "destination-in"]);
    expect(calls).toContainEqual(["fillRect", 50, 0, 100, 50]);
    expect(calls[0]![0]).toBe("save");
    expect(calls.at(-1)![0]).toBe("restore");
  });

  test("an inverted rect reveal never draws a negative size", () => {
    const { ctx, calls } = recordingContext();
    revealEffect({ kind: "rect", x0: 0.8, y0: 0.8, x1: 0.2, y1: 0.2 }).apply(ctx, 100, 100);
    expect(calls).toContainEqual(["fillRect", 80, 80, 0, 0]);
  });

  test("circle reveal reaches the corners at radius 1", () => {
    const { ctx, calls } = recordingContext();
    revealEffect({ kind: "circle", radius: 1 }).apply(ctx, 300, 400);
    const arc = calls.find(([name]) => name === "arc")!;
    expect(arc[1]).toBe(150);
    expect(arc[2]).toBe(200);
    expect(arc[3]).toBeCloseTo(250, 6);
  });

  test("dither is stable between calls and removes more cells as the amount falls", () => {
    const cellsAt = (amount: number) => {
      const { ctx, calls } = recordingContext();
      revealEffect({ kind: "dither", amount }).apply(ctx, 320, 64);
      return calls.filter(([name]) => name === "fillRect").length;
    };
    expect(cellsAt(0.5)).toBe(cellsAt(0.5));
    expect(cellsAt(0)).toBe(32 * 7); // every cell removed
    expect(cellsAt(1)).toBe(0); // none removed
    expect(cellsAt(0.25)).toBeGreaterThan(cellsAt(0.75));
  });

  test("tint paints over existing pixels with the amount clamped", () => {
    const high = recordingContext();
    tintEffect("#ffffff", 3).apply(high.ctx, 10, 10);
    expect(high.calls).toContainEqual(["set:globalCompositeOperation", "source-atop"]);
    expect(high.calls).toContainEqual(["set:globalAlpha", 1]);
    expect(high.calls).toContainEqual(["fillRect", 0, 0, 10, 10]);
    const low = recordingContext();
    tintEffect("#000000", -1).apply(low.ctx, 10, 10);
    expect(low.calls).toContainEqual(["set:globalAlpha", 0]);
  });
});
