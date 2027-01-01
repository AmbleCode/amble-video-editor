// Ported from Augani/openreel-video apps/web/src/components/editor/quick-edit.test.ts
// @367d7e90 (MIT, Copyright (c) 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel),
// adapted to planSplit / MIN_SPLIT_SIDE / minClipSeconds in client/timeline/edit-plan.ts.
// Upstream requires one frame on both sides of a quick edit; Amble requires MIN_SPLIT_SIDE
// (50 ms) on both sides of a split and one frame (never under 50 ms) for a drag-trim. The
// "one frame" cases are therefore expressed with those two constants.
import { describe, expect, test } from "vitest";
import type { EditorDocument } from "../../shared/editor";
import { MIN_SPLIT_SIDE, minClipSeconds, planSplit } from "./edit-plan";
import { fixtureDocument } from "./test-support";

// c1 spans [0, 10) on V1 in the fixture; the other clips are not under these playheads.
const canSplit = (document: EditorDocument, time: number) =>
  planSplit(document, time, "c1") !== null;

describe("quick edit boundaries (OpenReel quick-edit)", () => {
  const document = fixtureDocument();

  test("needs the minimum on both sides of the playhead", () => {
    expect(canSplit(document, MIN_SPLIT_SIDE)).toBe(true);
    expect(canSplit(document, 10 - MIN_SPLIT_SIDE)).toBe(true);
    expect(canSplit(document, MIN_SPLIT_SIDE / 2)).toBe(false);
    expect(canSplit(document, 10 - MIN_SPLIT_SIDE / 2)).toBe(false);
  });

  test("rejects outside, nonfinite and too-short edit positions", () => {
    for (const time of [-1, 0, 10, 11, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(planSplit(document, time, "c1"), String(time)).toBeNull();
    }
  });

  test("the shortest drag-produced clip is one frame but never under 50 ms", () => {
    expect(minClipSeconds(30)).toBe(0.05);
    expect(minClipSeconds(60)).toBe(0.05);
    expect(minClipSeconds(10)).toBeCloseTo(0.1, 9);
    // Upstream: a frame rate of 0 falls back to 30 fps; Amble clamps to 1 fps.
    expect(minClipSeconds(0)).toBe(1);
  });
});
