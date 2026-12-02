import { useSyncExternalStore } from "react";
import type {
  EditorDocument,
  EditorOperation,
  EditorSnapshot,
  ExportJobView,
  VideoAsset,
  VideoClip,
} from "../shared/editor";
import type { DomFile } from "./dom";
import type { ExportRequest } from "./export/types";
import type { LayoutMode } from "./layout/mode";
import type { ImportQueueItem, RecordedClip } from "./media/types";
import type { ProjectActions } from "./projects/types";

// A tiny external store for panel UI state (selection, playhead, notices, drafts).
// Server state (the project document) stays in react-query. Components read slices
// with `useEditorState(store, selector)`; the selector must return a stable value
// (a primitive or an existing object), never a freshly built one.

export interface EditorUiState {
  selectedClipId: string | null;
  playhead: number;
  playing: boolean;
  busy: string | null;
  notice: string | null;
  error: string | null;
  workspacePath: string;
  titleText: string;
  exporting: string | null;
  exportProgress: number | null;
  /** Active left tool (see layout/tools.ts). */
  toolId: string;
  /** Preferred inspector tab (see inspector/index.ts); falls back when it does not apply. */
  inspectorTab: string;
  /** Timeline scale in pixels per second; `null` fits the project to the viewport (stream A). */
  timelineZoom: number | null;
  /** Measured width in pixels of the timeline's scrolling lane area, 0 until measured. */
  timelineViewport: number;
  /** Snap clip edges, playhead, markers and the ruler while dragging. */
  timelineSnap: boolean;
  /** Loop the in/out range during playback. */
  timelineLoop: boolean;
  /** The keyboard shortcut help overlay is open. */
  shortcutsOpen: boolean;
  /**
   * Every selected clip id (stream B). `selectedClipId` stays the primary clip and the one
   * the inspector shows. Read it through `currentSelection()` (timeline/selection.ts): it
   * tolerates code that only sets `selectedClipId`.
   */
  selectedClipIds: string[];
  /** The track pastes land on and menus act on; set by clicking a track header or clip. */
  focusedTrackId: string | null;
  /** Copied or cut clip data, ready for `paste_clips`; null when nothing was copied. */
  clipboard: VideoClip[] | null;
  /** Files going through the media import queue (stream F). */
  importQueue: ImportQueueItem[];
}

export const INITIAL_UI_STATE: EditorUiState = {
  selectedClipId: null,
  playhead: 0,
  playing: false,
  busy: null,
  notice: null,
  error: null,
  workspacePath: "",
  titleText: "Title",
  exporting: null,
  exportProgress: null,
  toolId: "media",
  inspectorTab: "transform",
  timelineZoom: null,
  timelineViewport: 0,
  timelineSnap: true,
  timelineLoop: true,
  shortcutsOpen: false,
  selectedClipIds: [],
  focusedTrackId: null,
  clipboard: null,
  importQueue: [],
};

export type EditorStatePatch =
  | Partial<EditorUiState>
  | ((state: EditorUiState) => Partial<EditorUiState>);

export interface EditorStore {
  get(): EditorUiState;
  set(patch: EditorStatePatch): void;
  subscribe(listener: () => void): () => void;
}

export function createEditorStore(initial: Partial<EditorUiState> = {}): EditorStore {
  let state: EditorUiState = { ...INITIAL_UI_STATE, ...initial };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      const next = typeof patch === "function" ? patch(state) : patch;
      const keys = Object.keys(next) as (keyof EditorUiState)[];
      if (keys.every((key) => Object.is(state[key], next[key]))) return;
      state = { ...state, ...next };
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useEditorState<T>(store: EditorStore, select: (state: EditorUiState) => T): T {
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.get()),
    () => select(store.get()),
  );
}

/** Media bin actions (client/media/use-media-actions.ts). */
export interface MediaActions {
  importFile(assetId?: string, kind?: VideoAsset["kind"]): Promise<void>;
  importWorkspace(path: string): void;
  forgetAsset(asset: VideoAsset): void;
  addToTimeline(asset: VideoAsset): void;
  /** Stream F: import several files in order (picker, drag and drop). Skips non-media. */
  importFiles(files: DomFile[]): Promise<void>;
  /** Stream F: turn a finished recording into an asset. */
  importRecording(recording: RecordedClip): Promise<void>;
  /** Stream F: a small PNG data URL for an asset, or null (audio, or not available). */
  thumbnail(asset: VideoAsset): Promise<string | null>;
  /** Stream F: forget finished and failed queue rows. */
  clearImportQueue(): void;
}

/** Export job actions (client/export/use-export-runner.ts). */
export interface ExportActions {
  start(format: "webm" | "mp4", request?: ExportRequest): Promise<void>;
  save(job: ExportJobView): Promise<void>;
  cancel(job: ExportJobView): void;
  check(job: ExportJobView): void;
}

/**
 * Everything a tool panel, inspector tab or timeline control may use. One stable
 * object per render; add members here (append-only) rather than passing new props.
 */
export interface EditorApi {
  store: EditorStore;
  snapshot: EditorSnapshot;
  document: EditorDocument;
  duration: number;
  /** The selected clip, or null. */
  clip: VideoClip | null;
  workspaceName: string;
  /** Not the three-column arrangement: tools and inspector share a dock. */
  compact: boolean;
  /** Arrangement chosen from the panel's measured size (layout/mode.ts); set by the shell. */
  layoutMode?: LayoutMode;
  /** The panel is too low for roomy headers and footers. */
  short?: boolean;
  /** Apply one operation (or a batch) through the shared handler. */
  apply(operation: EditorOperation): void;
  /** Run an action that returns a fresh snapshot with busy/error handling. */
  run(label: string, action: () => Promise<EditorSnapshot>): Promise<void>;
  undo(): void;
  redo(): void;
  refresh(): void;
  refreshing: boolean;
  select(clipId: string | null): void;
  seek(time: number): void;
  togglePlay(): void;
  media: MediaActions;
  exports: ExportActions;
  scope: { projectId: string; workspaceId: string; videoProjectId?: string };
  /** Stream F: switch, create, package and template video projects. */
  projects: ProjectActions;
}
