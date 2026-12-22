import { expect, test } from "vitest";
import { withPositionIds } from "./list-keys";

test("withPositionIds gives each value a stable positional id", () => {
  expect(withPositionIds(["a", "a", "b"], "row")).toEqual([
    { id: "row-0", value: "a" },
    { id: "row-1", value: "a" },
    { id: "row-2", value: "b" },
  ]);
  expect(withPositionIds([], "x")).toEqual([]);
});
