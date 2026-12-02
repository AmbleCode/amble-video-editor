import type { ComponentType } from "react";
import type { VideoClip } from "../../shared/editor";
import type { EditorApi } from "../state";
import type { ClipDraft } from "./clip-draft";

/** Props every inspector tab receives. */
export interface InspectorTabProps {
  api: EditorApi;
  /** The selected clip, or null when nothing is selected. */
  clip: VideoClip | null;
  /** Shared text drafts for the clip; "Apply clip" in the inspector footer applies them. */
  draft: ClipDraft;
  busy: boolean;
}

export interface InspectorTab {
  id: string;
  label: string;
  /** Whether the tab is shown for the current selection. */
  appliesTo(clip: VideoClip | null): boolean;
  Component: ComponentType<InspectorTabProps>;
}
