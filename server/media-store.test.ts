import { expect, test } from "vitest";
import { MediaStore } from "./media-store";

test("safeName keeps portable file names and avoids Windows device names", () => {
  expect(MediaStore.safeName("clip one.mp4")).toBe("clip one.mp4");
  expect(MediaStore.safeName("..\\..\\evil/../a.mp4")).toBe("a.mp4");
  expect(MediaStore.safeName("trailing. ")).toBe("trailing");
  expect(MediaStore.safeName("CON.mp4")).toBe("_CON.mp4");
  expect(MediaStore.safeName("nul")).toBe("_nul");
  expect(MediaStore.safeName("...")).toBe("media");
});
