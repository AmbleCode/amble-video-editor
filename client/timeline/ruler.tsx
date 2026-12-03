import { memo, useMemo, type Ref } from "react";
import { Text, View, type ViewStyle } from "react-native";
import type { TimelineMarker, WorkRange } from "../../shared/features/markers";
import { LAYOUT, useEditorTheme } from "../theme";
import { buildRulerTicks } from "./scale";

export const RULER_HEIGHT = 30;
/** Hit size of a marker flag or range handle. Wide enough for a finger. */
const HANDLE_HIT = 16;

function web(style: Record<string, string | number>): ViewStyle {
  return style as unknown as ViewStyle;
}

export interface RulerProps {
  pps: number;
  fps: number;
  contentWidth: number;
  contentSeconds: number;
  /** Seconds currently on screen (plus a margin); only ticks in this window are drawn. */
  visibleFrom: number;
  visibleTo: number;
  markers: readonly TimelineMarker[];
  /** The work range, already reflecting an in-progress handle drag. */
  range: WorkRange | null;
  /** Marker being dragged and where it is now, if any. */
  draggedMarker: { id: string; time: number } | null;
  /** Pixel position of the playhead inside the lane. */
  playheadX: number;
  /** Timecode of the playhead, shown in the corner. */
  timecode: string;
  rulerRef: Ref<View>;
  onScrub(event: unknown): void;
  onMarker(markerId: string, event: unknown): void;
  onRange(edge: "in" | "out", event: unknown): void;
}

/**
 * The time ruler: zoom-aware timecode ticks, marker flags, and the in/out range. Pressing
 * anywhere on the strip starts a scrub (the playhead follows the pointer); markers and
 * range handles start their own drags. Sticky to the top and, for its corner, the left edge
 * of the scrolling timeline.
 */
export const Ruler = memo(function Ruler(props: RulerProps) {
  const theme = useEditorTheme();
  const { pps, fps, visibleFrom, visibleTo, contentSeconds } = props;
  const ticks = useMemo(
    () =>
      buildRulerTicks({ pps, fps, fromTime: visibleFrom, toTime: visibleTo, limit: contentSeconds })
        .ticks,
    [pps, fps, visibleFrom, visibleTo, contentSeconds],
  );
  const range = props.range;
  return (
    <View
      style={[
        { flexDirection: "row", height: RULER_HEIGHT, backgroundColor: theme.colors.surface1 },
        web({ position: "sticky", top: 0, zIndex: 8 }),
      ]}
    >
      <View
        style={[
          {
            width: LAYOUT.trackHeaderWidth,
            borderRightWidth: 1,
            borderBottomWidth: 1,
            borderColor: theme.colors.border,
            justifyContent: "center",
            paddingHorizontal: 8,
            backgroundColor: theme.colors.surface1,
          },
          web({ position: "sticky", left: 0, zIndex: 9 }),
        ]}
      >
        <Text
          accessibilityLabel={`Playhead ${props.timecode}`}
          style={{ color: theme.colors.foreground, fontSize: 11, fontVariant: ["tabular-nums"] }}
        >
          {props.timecode}
        </Text>
      </View>
      <View
        ref={props.rulerRef}
        accessibilityRole="adjustable"
        accessibilityLabel="Timeline position"
        onPointerDown={props.onScrub}
        style={[
          {
            width: props.contentWidth,
            height: RULER_HEIGHT,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            overflow: "hidden",
          },
          web({ touchAction: "none", userSelect: "none", cursor: "col-resize" }),
        ]}
      >
        {range ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: range.in * props.pps,
              width: Math.max(1, (range.out - range.in) * props.pps),
              backgroundColor: theme.colors.accent,
              opacity: 0.2,
            }}
          />
        ) : null}
        {ticks.map((tick) => (
          <View
            key={tick.time}
            pointerEvents="none"
            style={{ position: "absolute", left: tick.x, top: 0, bottom: 0 }}
          >
            <View
              style={{
                width: 1,
                height: tick.major ? 9 : 4,
                backgroundColor: tick.major ? theme.colors.foregroundMuted : theme.colors.border,
              }}
            />
            {tick.major ? (
              <Text
                numberOfLines={1}
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: 9,
                  marginLeft: 3,
                  marginTop: 1,
                }}
              >
                {tick.label}
              </Text>
            ) : null}
          </View>
        ))}
        {props.markers.map((marker) => {
          const time =
            props.draggedMarker?.id === marker.id ? props.draggedMarker.time : marker.time;
          return (
            <View
              key={marker.id}
              accessibilityRole="button"
              accessibilityLabel={`Marker ${marker.label || `at ${time.toFixed(2)} seconds`}`}
              onPointerDown={(event) => {
                (event as { stopPropagation?: () => void }).stopPropagation?.();
                props.onMarker(marker.id, event);
              }}
              style={[
                {
                  position: "absolute",
                  bottom: 0,
                  left: time * props.pps - HANDLE_HIT / 2,
                  width: HANDLE_HIT,
                  height: 14,
                  alignItems: "center",
                  justifyContent: "flex-end",
                },
                web({ cursor: "pointer", touchAction: "none" }),
              ]}
            >
              <View
                style={{
                  width: 9,
                  height: 9,
                  transform: [{ rotate: "45deg" }],
                  backgroundColor: marker.color ?? theme.colors.statusWarning,
                  marginBottom: 2,
                }}
              />
              {marker.label ? (
                <Text
                  numberOfLines={1}
                  style={{
                    position: "absolute",
                    left: HANDLE_HIT,
                    bottom: 2,
                    color: theme.colors.foreground,
                    fontSize: 9,
                  }}
                >
                  {marker.label}
                </Text>
              ) : null}
            </View>
          );
        })}
        {range ? (
          <>
            <RangeHandle
              label="In point"
              x={range.in * props.pps}
              side="in"
              onPress={props.onRange}
            />
            <RangeHandle
              label="Out point"
              x={range.out * props.pps}
              side="out"
              onPress={props.onRange}
            />
          </>
        ) : null}
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: props.playheadX - 1,
            width: 2,
            backgroundColor: theme.colors.accent,
          }}
        />
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            left: props.playheadX - 6,
            width: 12,
            height: 11,
            borderBottomLeftRadius: 6,
            borderBottomRightRadius: 6,
            backgroundColor: theme.colors.accent,
          }}
        />
      </View>
    </View>
  );
});

function RangeHandle({
  label,
  x,
  side,
  onPress,
}: {
  label: string;
  x: number;
  side: "in" | "out";
  onPress(edge: "in" | "out", event: unknown): void;
}) {
  const theme = useEditorTheme();
  return (
    <View
      accessibilityRole="button"
      accessibilityLabel={label}
      onPointerDown={(event) => {
        (event as { stopPropagation?: () => void }).stopPropagation?.();
        onPress(side, event);
      }}
      style={[
        {
          position: "absolute",
          top: 0,
          bottom: 0,
          // The in handle hangs to the right of its edge, the out handle to the left.
          left: side === "in" ? x - 1 : x - HANDLE_HIT + 1,
          width: HANDLE_HIT,
          flexDirection: "row",
          justifyContent: side === "in" ? "flex-start" : "flex-end",
        },
        web({ cursor: "ew-resize", touchAction: "none" }),
      ]}
    >
      <View style={{ width: 3, backgroundColor: theme.colors.accent }} />
    </View>
  );
}
