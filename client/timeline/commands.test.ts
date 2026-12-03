import { describe, expect, test } from "vitest";
import {
  clearRange,
  deleteSelected,
  jumpToEdit,
  nudgeSelected,
  setRangeIn,
  splitAtPlayhead,
  toggleMarker,
  trimToPlayhead,
  zoomBy,
  zoomToFit,
} from "./commands";
import { edit, fakeApi, fixtureDocument } from "./test-support";

function locked(document = fixtureDocument(), trackId = "V1") {
  return {
    ...document,
    tracks: document.tracks.map((track) =>
      track.id === trackId ? { ...track, locked: true } : track,
    ),
  };
}

describe("timeline commands", () => {
  test("toggleMarker adds at the playhead and removes the marker that is already there", () => {
    const add = fakeApi(fixtureDocument(), { playhead: 6 });
    toggleMarker(add.api);
    expect(add.applied).toEqual([{ type: "add_marker", time: 6 }]);
    const document = edit(fixtureDocument(), { type: "add_marker", time: 6 }, ["m1"]);
    const remove = fakeApi(document, { playhead: 6.01 });
    toggleMarker(remove.api);
    expect(remove.applied).toEqual([{ type: "remove_marker", markerId: "m1" }]);
  });

  test("setRangeIn and clearRange use the project length and the current range", () => {
    const fake = fakeApi(fixtureDocument(), { playhead: 3 });
    setRangeIn(fake.api);
    expect(fake.applied).toEqual([{ type: "set_range", in: 3, out: 18 }]);
    clearRange(fake.api);
    expect(fake.applied).toHaveLength(1);
    const ranged = fakeApi(edit(fixtureDocument(), { type: "set_range", in: 1, out: 5 }));
    clearRange(ranged.api);
    expect(ranged.applied).toEqual([{ type: "clear_range" }]);
  });

  test("an impossible in point explains itself instead of failing silently", () => {
    const fake = fakeApi(fixtureDocument(), { playhead: 18 });
    setRangeIn(fake.api);
    expect(fake.applied).toEqual([]);
    expect(fake.api.store.get().notice).toContain("in point");
  });

  test("split, trim and delete explain themselves when they cannot act", () => {
    const none = fakeApi(fixtureDocument(), { playhead: 11 });
    splitAtPlayhead(none.api);
    expect(none.applied).toEqual([]);
    expect(none.api.store.get().notice).toContain("split");

    const outside = fakeApi(fixtureDocument(), { selected: "c1", playhead: 11 });
    trimToPlayhead(outside.api, "end");
    expect(outside.applied).toEqual([]);
    expect(outside.api.store.get().notice).toContain("playhead");

    const unselected = fakeApi(fixtureDocument(), { playhead: 4 });
    trimToPlayhead(unselected.api, "start");
    deleteSelected(unselected.api);
    expect(unselected.applied).toEqual([]);

    const lockedTrack = fakeApi(locked(), { selected: "c1", playhead: 4 });
    trimToPlayhead(lockedTrack.api, "end");
    deleteSelected(lockedTrack.api);
    nudgeSelected(lockedTrack.api, 1);
    expect(lockedTrack.applied).toEqual([]);
    expect(lockedTrack.api.store.get().notice).toContain("locked");
  });

  test("nudge moves the selected clip through the same planner as dragging", () => {
    const fake = fakeApi(fixtureDocument(), { selected: "c1" });
    nudgeSelected(fake.api, 1);
    expect(fake.applied).toEqual([{ type: "move_clip", clipId: "c1", start: 1 }]);
  });

  test("jumpToEdit visits clip edges and markers in order and stops at the ends", () => {
    const document = edit(fixtureDocument(), { type: "add_marker", time: 6.5 }, ["m1"]);
    const fake = fakeApi(document, { playhead: 0 });
    const seen: number[] = [];
    for (let step = 0; step < 12; step += 1) {
      jumpToEdit(fake.api, 1);
      seen.push(fake.api.store.get().playhead);
    }
    expect(seen.slice(0, 8)).toEqual([2, 5, 6.5, 8, 10, 12, 18, 18]);
    jumpToEdit(fake.api, -1);
    expect(fake.api.store.get().playhead).toBe(12);
  });

  test("zoom steps in from the fitted view and back out to fit", () => {
    const fake = fakeApi(fixtureDocument());
    fake.api.store.set({ timelineViewport: 640 });
    zoomBy(fake.api, 1);
    const zoomed = fake.api.store.get().timelineZoom!;
    expect(zoomed).toBeCloseTo((640 / 20) * 1.25);
    zoomBy(fake.api, -1);
    expect(fake.api.store.get().timelineZoom).toBeNull();
    zoomBy(fake.api, 1);
    zoomToFit(fake.api);
    expect(fake.api.store.get().timelineZoom).toBeNull();
  });
});
