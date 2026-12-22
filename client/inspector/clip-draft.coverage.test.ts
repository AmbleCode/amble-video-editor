import { describe, expect, test } from "vitest";
import { buildClipOperation, draftFromClip, draftValidity } from "./clip-draft";
import { fixtureDocument } from "../timeline/test-support";

const doc = fixtureDocument();
const media = doc.clips.find((clip) => clip.id === "c2")!; // start 12, duration 6, inPoint 4
const title = doc.clips.find((clip) => clip.id === "t1")!;

describe("clip draft", () => {
  test("draftFromClip mirrors a media clip, a title and no clip", () => {
    expect(draftFromClip(media)).toMatchObject({ start: "12", length: "6", inPoint: "4", opacity: "1", volume: "1", title: "", fontSize: "64" });
    expect(draftFromClip(title)).toMatchObject({ title: "Hello" });
    expect(draftFromClip(null)).toMatchObject({ start: "0", length: "0", titlePosition: "bottom", titleColor: "#ffffff" });
  });

  test("draftValidity needs plain numbers, and a hex colour for titles", () => {
    const ok = draftFromClip(media);
    expect(draftValidity(media, ok)).toEqual({ numbersValid: true, titleValid: true });
    expect(draftValidity(media, { ...ok, start: "-1" }).numbersValid).toBe(false);
    expect(draftValidity(media, { ...ok, volume: "" }).numbersValid).toBe(false);
    expect(draftValidity(media, { ...ok, titleColor: "nope" }).titleValid).toBe(true); // media ignores title fields
    const draft = draftFromClip(title);
    expect(draftValidity(title, { ...draft, titleColor: "red" }).titleValid).toBe(false);
    expect(draftValidity(title, { ...draft, fontSize: "big" }).titleValid).toBe(false);
  });

  test("an untouched media draft changes nothing", () => {
    expect(buildClipOperation(media, draftFromClip(media))).toBeNull();
  });

  test("one change is one operation; several become a batch", () => {
    const base = draftFromClip(media);
    expect(buildClipOperation(media, { ...base, start: "20" })).toEqual({ type: "move_clip", clipId: "c2", start: 20 });
    expect(buildClipOperation(media, { ...base, length: "3" })).toEqual({ type: "trim_clip", clipId: "c2", inPoint: 4, duration: 3 });
    expect(buildClipOperation(media, { ...base, inPoint: "5" })).toEqual({ type: "trim_clip", clipId: "c2", inPoint: 5, duration: 6 });
    expect(buildClipOperation(media, { ...base, opacity: "0.5", volume: "1.5" })).toEqual({
      type: "set_clip",
      clipId: "c2",
      opacity: 0.5,
      volume: 1.5,
    });
    const both = buildClipOperation(media, { ...base, start: "20", opacity: "0.5" });
    expect(both).toMatchObject({ type: "batch" });
    if (both?.type === "batch") expect(both.operations.map((op) => op.type)).toEqual(["move_clip", "set_clip"]);
  });

  test("unreadable numbers fall back to the clip's own values instead of producing NaN", () => {
    const base = draftFromClip(media);
    expect(buildClipOperation(media, { ...base, start: "abc", length: "", opacity: "-1" })).toBeNull();
  });

  test("a title always sends its text settings, with blank text keeping the old text", () => {
    const op = buildClipOperation(title, { ...draftFromClip(title), title: "   ", titleColor: "#112233", titlePosition: "top" });
    expect(op).toEqual({
      type: "set_title",
      clipId: "t1",
      text: "Hello",
      fontSize: 64,
      color: "#112233",
      position: "top",
    });
  });
});
