import { describe, expect, test } from "vitest";
import { collectSnapPoints, snapEdges, snapThreshold, snapTime } from "./snap";
import { edit, fixtureDocument } from "./test-support";

describe("snap points", () => {
  test("collects origin, playhead, every clip edge, markers and the range", () => {
    let document = fixtureDocument();
    document = edit(document, { type: "add_marker", time: 7 }, ["m1"]);
    document = edit(document, { type: "set_range", in: 1, out: 9 });
    const points = collectSnapPoints(document, { playhead: 6.5 });
    const times = (kind: string) =>
      points
        .filter((point) => point.kind === kind)
        .map((point) => point.time)
        .sort((a, b) => a - b);
    expect(times("origin")).toEqual([0]);
    expect(times("playhead")).toEqual([6.5]);
    expect(times("marker")).toEqual([7]);
    expect(times("range")).toEqual([1, 9]);
    expect(times("clip")).toEqual([0, 0, 2, 5, 8, 10, 12, 18]);
  });

  test("leaves out the clips being dragged", () => {
    const points = collectSnapPoints(fixtureDocument(), { playhead: 0, excludeClipIds: ["c1"] });
    expect(
      points.filter((point) => point.kind === "clip").map((point) => point.time),
    ).not.toContain(10);
  });
});

describe("snapping", () => {
  const points = [
    { time: 10, kind: "clip" as const },
    { time: 10.1, kind: "marker" as const },
    { time: 20, kind: "playhead" as const },
  ];

  test("the radius is a pixel distance, so it shrinks in seconds as you zoom in", () => {
    expect(snapThreshold(40)).toBeCloseTo(0.2);
    expect(snapThreshold(400)).toBeCloseTo(0.02);
    expect(snapThreshold(0)).toBe(0);
  });

  test("pulls the nearest edge onto the nearest point within the threshold", () => {
    const hit = snapEdges([9.95, 14], points, 0.2);
    expect(hit?.point).toEqual({ time: 10, kind: "clip" });
    expect(hit?.delta).toBeCloseTo(0.05);
    expect(hit?.edge).toBe(0);
  });

  test("either edge of a clip may snap", () => {
    const hit = snapEdges([14, 19.9], points, 0.2);
    expect(hit?.point.kind).toBe("playhead");
    expect(hit?.edge).toBe(1);
  });

  test("returns null outside the threshold or with a zero threshold", () => {
    expect(snapEdges([15], points, 0.2)).toBeNull();
    expect(snapEdges([10], points, 0)).toBeNull();
  });

  test("the ruler grid is only a fallback when no point is close", () => {
    expect(snapEdges([10.05], points, 0.2, 5)?.point.kind).toBe("clip");
    const grid = snapEdges([14.9], points, 0.2, 5);
    expect(grid?.point).toEqual({ time: 15, kind: "ruler" });
    expect(grid?.delta).toBeCloseTo(0.1);
    expect(snapEdges([13], points, 0.2, 5)).toBeNull();
  });

  test("snapTime returns the snapped time and the point, or the input untouched", () => {
    expect(snapTime(19.95, points, 0.2)).toEqual({
      time: 20,
      point: { time: 20, kind: "playhead" },
    });
    expect(snapTime(15.5, points, 0.2)).toEqual({ time: 15.5, point: null });
  });
});
