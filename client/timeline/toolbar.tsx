import { useRef } from "react";
import { View, type ViewStyle } from "react-native";
import { markerAt } from "../../shared/features/markers";
import { browserWindow, elementRect, readPointer, trackPointerDrag } from "../dom";
import { useEditorState, type EditorApi } from "../state";
import { editorTokens, useEditorTheme } from "../theme";
import { IconButton } from "../ui";
import {
  clearRange,
  deleteSelected,
  setRangeIn,
  setRangeOut,
  splitAtPlayhead,
  toggleLoop,
  toggleMarker,
  toggleShortcuts,
  toggleSnap,
  trimToPlayhead,
  zoomBy,
  zoomToFit,
} from "./commands";
import { clamp, effectivePps, fitPps, ppsToSlider, sliderToPps, zoomBounds } from "./scale";

function web(style: Record<string, string | number>): ViewStyle {
  return style as unknown as ViewStyle;
}

function Divider() {
  const theme = useEditorTheme();
  return (
    <View
      style={{ width: 1, height: 20, backgroundColor: theme.colors.border, marginHorizontal: 2 }}
    />
  );
}

/**
 * Zoom slider. Logarithmic from "fit" to frame level, so every notch is the same factor.
 * Drag the thumb or press the track; the zoom buttons and +/- keys are the keyboard route.
 */
function ZoomSlider({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const zoom = useEditorState(api.store, (state) => state.timelineZoom);
  const viewport = useEditorState(api.store, (state) => state.timelineViewport);
  const trackRef = useRef<View>(null);
  const fit = fitPps(viewport, api.duration);
  const bounds = zoomBounds(fit);
  const pps = effectivePps(zoom, viewport, api.duration);
  const position = ppsToSlider(pps, bounds);

  const setFrom = (clientX: number) => {
    const rect = elementRect(trackRef.current);
    if (!rect || rect.width <= 0) return;
    const next = sliderToPps(clamp((clientX - rect.left) / rect.width, 0, 1), bounds);
    api.store.set({ timelineZoom: next <= bounds.min * 1.0001 ? null : next });
  };

  return (
    <View
      ref={trackRef}
      accessibilityRole="adjustable"
      accessibilityLabel="Timeline zoom"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(position * 100) }}
      onPointerDown={(event) => {
        const pointer = readPointer(event);
        const browser = browserWindow();
        if (!pointer || !browser || pointer.button !== 0) return;
        setFrom(pointer.clientX);
        trackPointerDrag(browser, pointer, {
          onMove: (next) => setFrom(next.clientX),
          onEnd: () => undefined,
        });
      }}
      style={[
        { width: 112, height: 32, justifyContent: "center" },
        web({ touchAction: "none", cursor: "pointer", userSelect: "none" }),
      ]}
    >
      <View style={{ height: 4, borderRadius: 2, backgroundColor: editorTokens(theme).bg3 }}>
        <View
          style={{
            width: `${position * 100}%`,
            height: 4,
            borderRadius: 2,
            backgroundColor: theme.colors.accent,
          }}
        />
      </View>
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: `${position * 100}%`,
          marginLeft: -7,
          width: 14,
          height: 14,
          borderRadius: 7,
          backgroundColor: theme.colors.foreground,
          borderWidth: 2,
          borderColor: theme.colors.accent,
        }}
      />
    </View>
  );
}

/**
 * The timeline toolbar. The buttons call the same commands as the keyboard shortcuts
 * (`commands.ts`), so a click and a key press cannot disagree.
 */
export function TimelineToolbar({ api }: { api: EditorApi }) {
  const busy = useEditorState(api.store, (state) => state.busy);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  const snap = useEditorState(api.store, (state) => state.timelineSnap);
  const loop = useEditorState(api.store, (state) => state.timelineLoop);
  const shortcutsOpen = useEditorState(api.store, (state) => state.shortcutsOpen);
  const { clip, document } = api;
  const disabled = !!busy;
  const marked = !!markerAt(document, playhead, 0.5 / Math.max(1, document.fps));
  const hasRange = !!document.range;
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: api.compact ? "nowrap" : "wrap",
        alignItems: "center",
        gap: 6,
        flexShrink: api.compact ? 0 : 1,
      }}
    >
      <IconButton
        ghost
        glyph="scissors"
        label="Split at playhead"
        disabled={disabled || document.clips.length === 0}
        onPress={() => splitAtPlayhead(api)}
      />
      <IconButton
        ghost
        glyph="trimStart"
        label="Trim start to playhead"
        disabled={disabled || !clip}
        onPress={() => trimToPlayhead(api, "start")}
      />
      <IconButton
        ghost
        glyph="trimEnd"
        label="Trim end to playhead"
        disabled={disabled || !clip}
        onPress={() => trimToPlayhead(api, "end")}
      />
      <IconButton
        ghost
        glyph="trash"
        label="Delete clip"
        disabled={disabled || !clip}
        onPress={() => deleteSelected(api)}
      />
      {/* Stream B: clip-operation buttons (duplicate, ripple, copy and paste) go here. */}
      <Divider />
      <IconButton
        ghost
        glyph="marker"
        label={marked ? "Remove marker at playhead" : "Add marker"}
        active={marked}
        disabled={disabled}
        onPress={() => toggleMarker(api)}
      />
      <IconButton
        ghost
        glyph="rangeIn"
        label="Set in point"
        disabled={disabled}
        onPress={() => setRangeIn(api)}
      />
      <IconButton
        ghost
        glyph="rangeOut"
        label="Set out point"
        disabled={disabled}
        onPress={() => setRangeOut(api)}
      />
      <IconButton
        ghost
        glyph="clearRange"
        label="Clear in and out points"
        disabled={disabled || !hasRange}
        onPress={() => clearRange(api)}
      />
      <IconButton
        ghost
        glyph="loop"
        label="Loop in and out points"
        active={loop}
        onPress={() => toggleLoop(api)}
      />
      <Divider />
      <IconButton
        ghost
        glyph="snap"
        label={snap ? "Turn snapping off" : "Turn snapping on"}
        active={snap}
        onPress={() => toggleSnap(api)}
      />
      <IconButton ghost glyph="zoomOut" label="Zoom out" onPress={() => zoomBy(api, -1)} />
      <ZoomSlider api={api} />
      <IconButton ghost glyph="zoomIn" label="Zoom in" onPress={() => zoomBy(api, 1)} />
      <IconButton ghost glyph="fit" label="Fit timeline" onPress={() => zoomToFit(api)} />
      <IconButton
        ghost
        glyph="keyboard"
        label="Keyboard shortcuts"
        active={shortcutsOpen}
        onPress={() => toggleShortcuts(api)}
      />
    </View>
  );
}
