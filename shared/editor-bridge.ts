// Messages between the add-on's panel and the editor interface it frames. Both sides are built
// from this file. The frame has its own origin and no network; everything it keeps goes through
// the panel to the computer that owns the workspace.

export const EDITOR_BRIDGE = "amble-video-editor";

export interface EditorMediaRef {
  /** The editor's id for the media item. */
  mediaId: string;
  /** Where its bytes are in the add-on's media store. */
  key: string;
  name: string;
  mime: string;
  bytes: number;
}

export interface EditorOpenReply {
  revision: number;
  /** The editor project as JSON, or null for a new one. */
  project: string | null;
  media: EditorMediaRef[];
}

export interface EditorSaveRequest {
  expectedRevision: number;
  project: string;
  media: EditorMediaRef[];
}

/** Frame to panel requests, and what each answers with. */
export interface EditorHostMethods {
  open: { params: Record<string, never>; result: EditorOpenReply };
  save: { params: EditorSaveRequest; result: { revision: number } };
  readMedia: { params: { key: string; bytes: number }; result: ArrayBuffer };
  writeMedia: {
    params: { mediaId: string; name: string; mime: string; data: ArrayBuffer };
    result: { key: string };
  };
  /** Saves a render on the workspace's computer, where the agent that asked for it can read it. */
  writeExport: {
    params: { name: string; data: ArrayBuffer };
    result: { path: string };
  };
}
export type EditorHostMethod = keyof EditorHostMethods;

/** A tool an agent asked for. `list` returns the tool catalogue. */
export type EditorAgentCall =
  | { kind: "list"; query?: string }
  | { kind: "run"; tool: string; args: Record<string, unknown> };

export type FrameMessage =
  | { channel: typeof EDITOR_BRIDGE; type: "ready" }
  | {
      channel: typeof EDITOR_BRIDGE;
      type: "request";
      id: number;
      method: EditorHostMethod;
      params: unknown;
    }
  | { channel: typeof EDITOR_BRIDGE; type: "status"; state: "saved" | "saving" | "failed" }
  | {
      channel: typeof EDITOR_BRIDGE;
      type: "answer";
      id: string;
      ok: boolean;
      result?: unknown;
      error?: string;
    };

export type PanelMessage =
  | {
      channel: typeof EDITOR_BRIDGE;
      type: "response";
      id: number;
      ok: boolean;
      result?: unknown;
      error?: string;
    }
  | { channel: typeof EDITOR_BRIDGE; type: "call"; id: string; call: EditorAgentCall };
