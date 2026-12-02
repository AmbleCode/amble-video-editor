import { useEffect, useRef } from "react";
import { resolveWorkRange } from "../../shared/features/markers";
import { useEditorState, type EditorApi } from "../state";

/** How far past the out point (or before the in point) playback may drift before it is pulled back. */
const SLACK = 0.001;

/**
 * Loops preview playback over the in/out range while "Loop" is on. The playback loop in
 * `client/preview/use-preview.ts` derives the playhead from its own start time, so jumping
 * the playhead mid-play would be overwritten on the next frame; instead the loop stops
 * playback, parks the playhead on the in point and starts again, which restarts that clock.
 * Playback that starts outside the range jumps to the in point first. A range that ends at
 * the project end also loops: the player stops on its own at the end, and that stop is
 * turned back into a restart.
 */
export function useRangeLoop(api: EditorApi): void {
  const { store } = api;
  const playing = useEditorState(store, (state) => state.playing);
  const playhead = useEditorState(store, (state) => state.playhead);
  const loop = useEditorState(store, (state) => state.timelineLoop);
  const range = resolveWorkRange(api.document);
  const duration = api.duration;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasPlaying = useRef(false);

  useEffect(() => {
    const stoppedAtEnd =
      wasPlaying.current && !playing && duration > 0 && playhead >= duration - SLACK;
    wasPlaying.current = playing;
    if (!loop || !range || timer.current) return;
    const outside = playing && (playhead >= range.out - SLACK || playhead < range.in - SLACK);
    const ranToEnd = stoppedAtEnd && range.out >= duration - SLACK;
    if (!outside && !ranToEnd) return;
    store.set({ playing: false, playhead: range.in });
    timer.current = setTimeout(() => {
      timer.current = null;
      store.set({ playing: true });
    }, 16);
  }, [duration, loop, playhead, playing, range, store]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
}
