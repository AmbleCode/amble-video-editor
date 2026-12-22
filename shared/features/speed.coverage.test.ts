import { describe, expect, test } from "vitest";
import { sourceSpan } from "./speed";

describe("sourceSpan with an unusable speed", () => {
  test("treats zero, negative and non-finite speeds as 1x", () => {
    for (const speed of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(sourceSpan({ duration: 4, speed })).toBe(4);
    }
    expect(sourceSpan({ duration: 4, speed: 2 })).toBe(8);
    expect(sourceSpan({ duration: 4 })).toBe(4);
  });
});
