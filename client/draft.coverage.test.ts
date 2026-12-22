import { expect, test } from "vitest";
import { loadDraft, saveDraft, type PanelDraft } from "./draft";

const draft = (n: number): PanelDraft => ({
  workspacePath: `/w/${n}`,
  titleText: `t${n}`,
  selectedClipId: null,
  playhead: n,
});

test("a saved draft is returned, and overwritten in place", () => {
  expect(loadDraft("draft-a")).toBeUndefined();
  saveDraft("draft-a", draft(1));
  expect(loadDraft("draft-a")).toEqual(draft(1));
  saveDraft("draft-a", draft(2));
  expect(loadDraft("draft-a")?.playhead).toBe(2);
});

test("the store is bounded to 100 drafts and drops the oldest", () => {
  for (let index = 0; index < 120; index += 1) saveDraft(`bounded-${index}`, draft(index));
  expect(loadDraft("bounded-0")).toBeUndefined();
  expect(loadDraft("bounded-19")).toBeUndefined();
  expect(loadDraft("bounded-119")).toEqual(draft(119));
  // Updating an existing key never evicts anything.
  saveDraft("bounded-119", draft(5));
  expect(loadDraft("bounded-60")).toBeDefined();
});
