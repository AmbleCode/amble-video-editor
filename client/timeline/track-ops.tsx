import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { browserWindow, elementRect, listenWindow, readPointer, trackPointerDrag } from "../dom";
import { createEditorStore, useEditorState, type EditorApi } from "../state";
import {
  closeGaps,
  copySelection,
  cutSelection,
  deleteSelection,
  duplicateSelection,
  pasteAtPlayhead,
  rippleDeleteSelection,
  selectedClips,
  splitSelection,
} from "./clip-actions";
import { isLocked } from "./clipboard";
import { effectivePps, xToTime } from "./scale";
import { currentSelection, modeFor, selectClip, type PointerModifiers } from "./selection";
import type { TimelineClipModel, TimelineRowModel } from "./use-timeline-model";

// Track and clip controls for one timeline row (stream B): selection with modifier keys,
// the track menu, the clip context menu. Track.tsx calls `useTrackRowOps` and draws what it
// returns, so the interaction code in Track.tsx (stream A) stays small.

const TrackOpsContext = createContext<EditorApi | null>(null);

/** Gives timeline rows the editor API. Rows outside a provider fall back to plain clicks. */
export function TrackOpsProvider({ api, children }: { api: EditorApi; children: ReactNode }) {
  return <TrackOpsContext.Provider value={api}>{children}</TrackOpsContext.Provider>;
}

export function useTrackOps(): EditorApi | null {
  return useContext(TrackOpsContext);
}

const FALLBACK_STORE = createEditorStore();

// ------------------------------------------------------------------- pointer modifiers

/** Modifier keys of the latest pointer press, read at selection time. */
const pointer = { shift: false, toggle: false, at: 0, seq: 0, handled: -1 };
let listeners = 0;
let stopListening: (() => void) | null = null;
const STALE_MS = 800;

function trackModifiers(): () => void {
  listeners += 1;
  if (!stopListening) {
    const browser = browserWindow();
    if (browser) {
      stopListening = listenWindow(
        browser,
        "pointerdown",
        (event) => {
          const press = readPointer(event);
          if (!press) return;
          pointer.shift = press.shiftKey;
          pointer.toggle = press.ctrlKey || press.metaKey;
          pointer.at = Date.now();
          pointer.seq += 1;
        },
        { capture: true },
      );
    }
  }
  return () => {
    listeners -= 1;
    if (listeners === 0 && stopListening) {
      stopListening();
      stopListening = null;
    }
  };
}

/**
 * Modifiers of the press that caused this selection. `repeat` is true when the same press
 * already selected (a drag handler selects on pointer down, the click selects again), so
 * a Ctrl-click does not toggle twice.
 */
export function takeModifiers(now = Date.now()): { modifiers: PointerModifiers; repeat: boolean } {
  const fresh = now - pointer.at <= STALE_MS;
  const modifiers = fresh
    ? { shift: pointer.shift, toggle: pointer.toggle }
    : { shift: false, toggle: false };
  const repeat = fresh && pointer.handled === pointer.seq;
  if (fresh) pointer.handled = pointer.seq;
  return { modifiers, repeat };
}

// ------------------------------------------------------------------------- menus

export type RowMenu =
  | { kind: "track" }
  | { kind: "clip"; clipId: string }
  | { kind: "lane"; time: number };

/** How long a finger rests, and how far it may wander, to count as a long press. */
const HOLD_MS = 550;
const HOLD_SLOP = 8;

export interface MenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  run(): void;
}

export interface TrackRowOps {
  /** Present inside a provider; header controls that need it hide otherwise. */
  api: EditorApi | null;
  focused: boolean;
  menu: RowMenu | null;
  menuTitle: string;
  menuItems: MenuItem[];
  closeMenu(): void;
  toggleTrackMenu(): void;
  focusTrack(): void;
  /** Wraps a block's model so multi-selected clips draw as selected. */
  decorate(model: TimelineClipModel): TimelineClipModel;
  select(clipId: string): void;
  /** Ref + handlers to spread on the lane view. */
  laneRef: { current: unknown };
  laneProps: { onContextMenu(event: unknown): void; onPointerDown(event: unknown): void };
}

export function useTrackRowOps(
  row: TimelineRowModel,
  onSelect: (clipId: string) => void,
): TrackRowOps {
  const api = useTrackOps();
  const store = api?.store ?? FALLBACK_STORE;
  const selectedClipId = useEditorState(store, (state) => state.selectedClipId);
  const selectedClipIds = useEditorState(store, (state) => state.selectedClipIds);
  const focusedTrackId = useEditorState(store, (state) => state.focusedTrackId);
  const clipboardCount = useEditorState(store, (state) => state.clipboard?.length ?? 0);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const laneRef = useRef<unknown>(null);
  const trackId = row.track.id;

  useEffect(() => trackModifiers(), []);

  const selected = useMemo(
    () => new Set(currentSelection({ selectedClipId, selectedClipIds })),
    [selectedClipId, selectedClipIds],
  );

  const focusTrack = useCallback(() => store.set({ focusedTrackId: trackId }), [store, trackId]);

  const select = useCallback(
    (clipId: string) => {
      if (!api) {
        onSelect(clipId);
        return;
      }
      const { modifiers, repeat } = takeModifiers();
      const mode = modeFor(modifiers);
      if (mode === "replace") {
        onSelect(clipId);
        store.set({ selectedClipIds: [clipId], focusedTrackId: trackId });
        return;
      }
      if (repeat) return;
      const state = store.get();
      const next = selectClip(api.document, state, clipId, mode);
      store.set({ ...next, selectedClipIds: [...next.selectedClipIds], focusedTrackId: trackId });
    },
    [api, onSelect, store, trackId],
  );

  const decorate = useCallback(
    (model: TimelineClipModel): TimelineClipModel =>
      model.selected || model.ghost || !selected.has(model.clip.id)
        ? model
        : { ...model, selected: true },
    [selected],
  );

  const onContextMenu = useCallback(
    (event: unknown) => {
      if (!api) return;
      const press = readPointer(event);
      const rect = elementRect(laneRef.current);
      if (!press || !rect) return;
      (event as { preventDefault?: () => void }).preventDefault?.();
      const x = press.clientX - rect.left;
      const hit = row.clips.find(
        (model) => !model.ghost && x >= model.leftPx && x <= model.leftPx + model.widthPx,
      );
      store.set({ focusedTrackId: trackId });
      if (hit) {
        // Right-clicking inside the selection keeps it; elsewhere it selects just that clip.
        const inside = currentSelection(store.get()).includes(hit.clip.id);
        if (!inside) {
          onSelect(hit.clip.id);
          store.set({ selectedClipIds: [hit.clip.id] });
        }
        setMenu({ kind: "clip", clipId: hit.clip.id });
        return;
      }
      const state = store.get();
      const pps = effectivePps(state.timelineZoom, state.timelineViewport, api.duration);
      setMenu({ kind: "lane", time: Math.round(Math.max(0, xToTime(x, pps)) * 1000) / 1000 });
    },
    [api, onSelect, row.clips, store, trackId],
  );

  // Touch has no right click (iOS Safari sends no contextmenu), so a held press opens the menu.
  const cancelHold = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelHold.current?.(), []);
  const onPointerDown = useCallback(
    (event: unknown) => {
      cancelHold.current?.();
      const press = readPointer(event);
      const browser = browserWindow();
      if (!press || !browser || press.pointerType !== "touch") return;
      const stop = () => {
        clearTimeout(timer);
        untrack();
        cancelHold.current = null;
      };
      const timer = setTimeout(() => {
        stop();
        onContextMenu(press);
      }, HOLD_MS);
      const untrack = trackPointerDrag(browser, press, {
        onMove(next) {
          if (Math.hypot(next.clientX - press.clientX, next.clientY - press.clientY) > HOLD_SLOP) {
            stop();
          }
        },
        onEnd: stop,
      });
      cancelHold.current = stop;
    },
    [onContextMenu],
  );

  const items = useMemo(
    () => (api ? buildMenuItems(api, row, menu, clipboardCount, () => setMenu(null)) : []),
    [api, row, menu, clipboardCount],
  );
  const count = menu?.kind === "clip" && api ? selectedClips(api).length : 0;
  const menuTitle =
    menu?.kind === "clip"
      ? count > 1
        ? `${count} clips selected`
        : "Clip"
      : menu?.kind === "lane"
        ? `${row.track.name} at ${menu.time.toFixed(2)}s`
        : row.track.name;

  return {
    api,
    focused: focusedTrackId === trackId,
    menu,
    menuTitle,
    menuItems: items,
    closeMenu: () => setMenu(null),
    toggleTrackMenu: () =>
      setMenu((current) => (current?.kind === "track" ? null : { kind: "track" })),
    focusTrack,
    decorate,
    select,
    laneRef,
    laneProps: { onContextMenu, onPointerDown },
  };
}

function buildMenuItems(
  api: EditorApi,
  row: TimelineRowModel,
  menu: RowMenu | null,
  clipboardCount: number,
  close: () => void,
): MenuItem[] {
  if (!menu) return [];
  const { document } = api;
  const track = row.track;
  const locked = isLocked(document, track.id);
  const hasClipboard = clipboardCount > 0;
  const act = (run: () => void) => () => {
    close();
    run();
  };
  if (menu.kind === "clip") {
    return [
      {
        id: "duplicate",
        label: "Duplicate",
        disabled: locked,
        run: act(() => duplicateSelection(api)),
      },
      {
        id: "ripple",
        label: "Ripple delete",
        disabled: locked,
        run: act(() => rippleDeleteSelection(api)),
      },
      { id: "split", label: "Split clip", disabled: locked, run: act(() => splitSelection(api)) },
      { id: "copy", label: "Copy", run: act(() => copySelection(api)) },
      { id: "cut", label: "Cut", disabled: locked, run: act(() => cutSelection(api)) },
      {
        id: "paste",
        label: "Paste",
        disabled: locked || !hasClipboard,
        run: act(() => pasteAtPlayhead(api, { trackId: track.id })),
      },
      {
        id: "delete",
        label: "Delete",
        danger: true,
        disabled: locked,
        run: act(() => deleteSelection(api)),
      },
    ];
  }
  if (menu.kind === "lane") {
    return [
      {
        id: "paste-here",
        label: "Paste here",
        disabled: locked || !hasClipboard,
        run: act(() => pasteAtPlayhead(api, { trackId: track.id, time: menu.time })),
      },
      {
        id: "close-gap",
        label: "Close gap here",
        disabled: locked,
        run: act(() => closeGaps(api, track.id, menu.time)),
      },
      {
        id: "close-gaps",
        label: "Close all gaps",
        disabled: locked,
        run: act(() => closeGaps(api, track.id, null)),
      },
    ];
  }
  const index = document.tracks.findIndex((candidate) => candidate.id === track.id);
  const full = document.tracks.length >= 12;
  const clipCount = document.clips.filter((clip) => clip.trackId === track.id).length;
  const addTrack = (kind: "video" | "audio" | "title") =>
    act(() => api.apply({ type: "add_track", kind, index: index + 1 }));
  return [
    { id: "add-video", label: "Add video track", disabled: full, run: addTrack("video") },
    { id: "add-audio", label: "Add audio track", disabled: full, run: addTrack("audio") },
    { id: "add-title", label: "Add title track", disabled: full, run: addTrack("title") },
    {
      id: "add-adjustment",
      label: "Add adjustment layer",
      run: act(() =>
        api.apply({
          type: "add_adjustment_layer",
          start: Math.round(api.store.get().playhead * 1000) / 1000,
          duration: 5,
        }),
      ),
    },
    {
      id: "move-up",
      label: "Move track up",
      disabled: index <= 0,
      run: act(() => api.apply({ type: "reorder_track", trackId: track.id, index: index - 1 })),
    },
    {
      id: "move-down",
      label: "Move track down",
      disabled: index < 0 || index >= document.tracks.length - 1,
      run: act(() => api.apply({ type: "reorder_track", trackId: track.id, index: index + 1 })),
    },
    {
      id: "close-gaps",
      label: "Close all gaps",
      disabled: locked,
      run: act(() => closeGaps(api, track.id, null)),
    },
    {
      id: "paste",
      label: "Paste at playhead",
      disabled: locked || !hasClipboard,
      run: act(() => pasteAtPlayhead(api, { trackId: track.id })),
    },
    {
      id: "remove",
      label:
        clipCount > 0
          ? `Remove track and ${clipCount} clip${clipCount === 1 ? "" : "s"}`
          : "Remove track",
      danger: true,
      disabled: locked || document.tracks.length <= 1,
      run: act(() =>
        api.apply({
          type: "remove_track",
          trackId: track.id,
          ...(clipCount > 0 ? { deleteClips: true } : {}),
        }),
      ),
    },
  ];
}
