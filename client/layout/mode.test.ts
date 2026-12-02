import { describe, expect, it } from "vitest";
import { isPhonePortrait, resolveLayoutMode, sideDockWidth, timelineHeight } from "./mode";

describe("video editor layout mode", () => {
  it("follows the panel size, including a phone held sideways", () => {
    expect(resolveLayoutMode(390, 740)).toBe("stacked");
    expect(resolveLayoutMode(500, 800)).toBe("stacked");
    expect(resolveLayoutMode(667, 320)).toBe("side");
    expect(resolveLayoutMode(844, 340)).toBe("side");
    expect(resolveLayoutMode(1024, 500)).toBe("side");
    expect(resolveLayoutMode(1440, 850)).toBe("wide");
  });

  it("keeps the side dock and timeline inside a small panel", () => {
    expect(sideDockWidth(520)).toBe(232);
    expect(sideDockWidth(1400)).toBe(340);
    expect(timelineHeight("side", 320)).toBe(141);
    expect(timelineHeight("side", 200)).toBe(136);
    expect(timelineHeight("wide", 900)).toBe(290);
  });

  it("asks only a touch phone held upright to rotate", () => {
    expect(isPhonePortrait({ width: 390, height: 844, touch: true })).toBe(true);
    expect(isPhonePortrait({ width: 844, height: 390, touch: true })).toBe(false);
    expect(isPhonePortrait({ width: 390, height: 844, touch: false })).toBe(false);
    expect(isPhonePortrait({ width: 820, height: 1180, touch: true })).toBe(false);
  });
});
