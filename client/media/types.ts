import type { DomBlob } from "../dom";

/** One file waiting for, or going through, the import queue. */
export interface ImportQueueItem {
  id: string;
  name: string;
  size: number;
  state: "waiting" | "uploading" | "done" | "failed";
  /** 0..1 while uploading. */
  progress: number;
  /** A VIDEO_EDITOR_* code when state is "failed". */
  error?: string;
}

/** A finished in-browser recording, ready to become an asset. */
export interface RecordedClip {
  blob: DomBlob;
  name: string;
  mime: string;
  /** Seconds, measured on the wall clock while recording. */
  duration: number;
  width: number | null;
  height: number | null;
}
