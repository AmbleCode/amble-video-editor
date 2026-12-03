import type { EditorUiState } from "./state";

/** UI state kept while the panel is closed and reopened in the same session. */
export type PanelDraft = Pick<
  EditorUiState,
  "workspacePath" | "titleText" | "selectedClipId" | "playhead"
>;

const MAX_DRAFTS = 100;
const panelDrafts = new Map<string, PanelDraft>();

export function loadDraft(key: string): PanelDraft | undefined {
  return panelDrafts.get(key);
}

export function saveDraft(key: string, draft: PanelDraft): void {
  if (!panelDrafts.has(key) && panelDrafts.size >= MAX_DRAFTS) {
    const oldest = panelDrafts.keys().next().value;
    if (oldest) panelDrafts.delete(oldest);
  }
  panelDrafts.set(key, draft);
}
