import { useSyncExternalStore } from "react";
import { coarsePointer, watchViewport } from "./dom";

/** Smallest comfortable size for a finger, in CSS pixels. */
export const TOUCH_TARGET = 40;

export function useTouch(): boolean {
  return useSyncExternalStore(watchViewport, coarsePointer, () => false);
}
