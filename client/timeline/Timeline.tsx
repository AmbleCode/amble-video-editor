import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { resolveWorkRange } from "../../shared/features/markers";
import { listenTo } from "../dom";
import { timecode } from "../format";
import { useEditorState, type EditorApi } from "../state";
import { LAYOUT, editorTokens, useEditorTheme } from "../theme";
import { Ruler, RULER_HEIGHT } from "./ruler";
import { anchoredScroll, clampPps, effectivePps, fitPps, revealScroll } from "./scale";
import { TrackRow } from "./Track";
import { useTimelineDrag } from "./use-timeline-drag";
import { useTimelineModel } from "./use-timeline-model";

export interface TimelineProps {
  api: EditorApi;
}

function web(style: Record<string, string | number>): ViewStyle {
  return style as unknown as ViewStyle;
}

/** The scroll container needs both axes; React Native's ScrollView only styles one. */
const SCROLLER = web({ overflowX: "auto", overflowY: "auto" });

interface ScrollNode {
  scrollTo(options: { x?: number; y?: number; animated?: boolean }): void;
  getScrollableNode?(): unknown;
}

/**
 * Ruler, track rows and the playhead inside one scroll area. The track header column and
 * the ruler are sticky, so they stay in view while the lanes scroll in either direction.
 * Positions are in pixels at the current zoom (`scale.ts`); gestures live in
 * `use-timeline-drag.ts`. The model decides what is where; this only draws and wires.
 */
export function Timeline({ api }: TimelineProps) {
  const theme = useEditorTheme();
  const { store, document } = api;
  const playhead = useEditorState(store, (state) => state.playhead);
  const selectedClipId = useEditorState(store, (state) => state.selectedClipId);
  const zoom = useEditorState(store, (state) => state.timelineZoom);
  const viewport = useEditorState(store, (state) => state.timelineViewport);
  const snapEnabled = useEditorState(store, (state) => state.timelineSnap);
  const busy = useEditorState(store, (state) => state.busy !== null);
  const pps = effectivePps(zoom, viewport, api.duration);

  const scrollRef = useRef<ScrollNode | null>(null);
  const lanesRef = useRef<View>(null);
  const rulerRef = useRef<View>(null);
  const scrollX = useRef(0);
  const [windowKey, setWindowKey] = useState(0);

  const drag = useTimelineDrag({
    document,
    pps,
    snapEnabled,
    playhead,
    busy,
    getLanes: () => lanesRef.current,
    getRuler: () => rulerRef.current,
    onApply: api.apply,
    onSelect: api.select,
    onSeek: api.seek,
    onNotice: (notice) => store.set({ notice, error: null }),
    formatTime: (time) => timecode(time, document.fps),
  });
  const gesture = drag.state;

  const model = useTimelineModel({
    document,
    duration: api.duration,
    playhead,
    selectedClipId,
    pps,
    viewport,
    drag: gesture.clip,
  });

  // Measure the lane area (the scroller minus the sticky header column).
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const width = Math.max(
        0,
        Math.round(event.nativeEvent.layout.width - LAYOUT.trackHeaderWidth),
      );
      store.set({ timelineViewport: width });
    },
    [store],
  );

  const onScroll = useCallback((event: { nativeEvent: { contentOffset: { x: number } } }) => {
    scrollX.current = event.nativeEvent.contentOffset.x;
    const half = Math.max(1, latest.current.viewport / 2);
    setWindowKey(Math.floor(scrollX.current / half));
  }, []);

  // Latest values for the native wheel handler and the scroll effects.
  const latest = useRef({ pps, viewport, duration: api.duration, playhead, zoom });
  latest.current = { pps, viewport, duration: api.duration, playhead, zoom };
  const anchor = useRef<{ time: number; x: number } | null>(null);
  const lastPps = useRef(pps);

  // Keep the point the user is looking at in place when the scale changes.
  useLayoutEffect(() => {
    if (lastPps.current === pps) return;
    const current = latest.current;
    const playheadX = current.playhead * pps - scrollX.current;
    const fallback =
      lastPps.current > 0 && playheadX >= 0 && playheadX <= current.viewport
        ? { time: current.playhead, x: current.playhead * lastPps.current - scrollX.current }
        : {
            time: (scrollX.current + current.viewport / 2) / lastPps.current,
            x: current.viewport / 2,
          };
    const target = anchor.current ?? fallback;
    anchor.current = null;
    lastPps.current = pps;
    scrollRef.current?.scrollTo({ x: anchoredScroll(target.time, target.x, pps), animated: false });
  }, [pps]);

  // Follow the playhead off screen (playback, keyboard steps) but never during a scrub.
  useEffect(() => {
    if (gesture.scrubbing) return;
    const next = revealScroll(
      playhead,
      latest.current.pps,
      scrollX.current,
      latest.current.viewport,
    );
    if (next !== null) scrollRef.current?.scrollTo({ x: next, animated: false });
  }, [playhead, gesture.scrubbing]);

  // Ctrl/Cmd + wheel (and a trackpad pinch, which browsers report the same way) zooms around the pointer.
  useEffect(() => {
    const node = scrollRef.current?.getScrollableNode?.();
    if (!node) return;
    return listenTo(
      node,
      "wheel",
      (raw: never) => {
        const event = raw as unknown as {
          ctrlKey: boolean;
          metaKey: boolean;
          deltaY: number;
          clientX: number;
          preventDefault(): void;
        };
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const current = latest.current;
        const rect = (
          node as { getBoundingClientRect(): { left: number } }
        ).getBoundingClientRect();
        const x = Math.max(0, event.clientX - rect.left - LAYOUT.trackHeaderWidth);
        const fit = fitPps(current.viewport, current.duration);
        const next = clampPps(current.pps * Math.exp(-event.deltaY * 0.01), fit);
        if (Math.abs(next - current.pps) < 1e-9) return;
        anchor.current = { time: (scrollX.current + x) / current.pps, x };
        store.set({ timelineZoom: next <= fit * 1.0001 ? null : next });
      },
      { passive: false },
    );
  }, [store]);

  const half = Math.max(1, viewport / 2);
  const visibleFrom = Math.max(0, (windowKey * half - viewport) / pps);
  const visibleTo = (windowKey * half + viewport * 2.5) / pps;
  const range = useMemo(() => {
    const stored = resolveWorkRange(document);
    if (!stored || !gesture.range) return stored;
    return gesture.range.edge === "in"
      ? { in: gesture.range.time, out: stored.out }
      : { in: stored.in, out: gesture.range.time };
  }, [document, gesture.range]);
  const markers = document.markers ?? [];
  const guide = gesture.guide;
  const hintX = gesture.clip
    ? gesture.clip.start * pps
    : gesture.marker
      ? gesture.marker.time * pps
      : gesture.range
        ? gesture.range.time * pps
        : null;

  return (
    <ScrollView
      ref={scrollRef as never}
      onLayout={onLayout}
      onScroll={onScroll}
      scrollEventThrottle={32}
      style={[
        { flex: 1, backgroundColor: editorTokens(theme).tlBg },
        SCROLLER,
        web({ userSelect: "none" }),
      ]}
      contentContainerStyle={{
        width: LAYOUT.trackHeaderWidth + model.contentWidth,
        minHeight: "100%",
      }}
    >
      <Ruler
        pps={pps}
        fps={document.fps}
        contentWidth={model.contentWidth}
        contentSeconds={model.contentSeconds}
        visibleFrom={visibleFrom}
        visibleTo={visibleTo}
        markers={markers}
        range={range}
        draggedMarker={gesture.marker}
        playheadX={model.playheadX}
        timecode={timecode(playhead, document.fps)}
        rulerRef={rulerRef}
        onScrub={drag.beginScrub}
        onMarker={drag.beginMarker}
        onRange={drag.beginRange}
      />
      <View ref={lanesRef}>
        {model.rows.map((row) => (
          <TrackRow
            key={row.track.id}
            row={row}
            onSelect={api.select}
            onTrack={api.apply}
            lane={{ width: model.contentWidth, onClipDrag: drag.beginClip }}
          />
        ))}
      </View>
      <View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            top: RULER_HEIGHT,
            bottom: 0,
            left: LAYOUT.trackHeaderWidth,
            right: 0,
          },
          web({ zIndex: 4 }),
        ]}
      >
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: model.playheadX - 1,
            width: 2,
            backgroundColor: theme.colors.accent,
          }}
        />
        {guide !== null ? (
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: guide * pps - 0.5,
              width: 1,
              backgroundColor: theme.colors.statusWarning,
            }}
          />
        ) : null}
        {gesture.hint !== null && hintX !== null ? (
          <View
            style={{
              position: "absolute",
              top: 2,
              left: hintX + 6,
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: 5,
              backgroundColor: theme.colors.surface2,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Text
              accessibilityLiveRegion="polite"
              style={{ color: theme.colors.foreground, fontSize: 10 }}
            >
              {gesture.hint}
            </Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}
