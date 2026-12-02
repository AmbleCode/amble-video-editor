import { View, type ViewStyle } from "react-native";
import type { EditorOperation } from "../../shared/editor";
import { LAYOUT, editorTokens, useEditorTheme } from "../theme";
import { useTouch } from "../touch";
import { ClipBlock } from "./Clip";
import { RowMenuStrip, TrackHeaderContent } from "./track-header";
import { useTrackRowOps } from "./track-ops";
import type { ClipDragMode } from "./use-timeline-drag";
import type { TimelineRowModel } from "./use-timeline-model";

/** Stream A: how the lane is laid out and how clip gestures are reported. */
export interface TrackLane {
  /** Lane width in pixels (the timeline's content width). Omit to fill the row. */
  width?: number;
  onClipDrag?(clipId: string, mode: ClipDragMode, event: unknown): void;
}

/** The header column stays in view while the lanes scroll sideways. */
const STICKY_LEFT = { position: "sticky", left: 0, zIndex: 6 } as unknown as ViewStyle;

/**
 * A track header and its lane of clips. Stream B owns the header contents and the menus
 * (track-header.tsx, track-ops.tsx: eye, mute, solo, lock, track menu, clip context menu,
 * multi-select); stream A owns the lane geometry and the drag gestures.
 */
export function TrackRow({
  row,
  onSelect,
  onTrack,
  lane,
}: {
  row: TimelineRowModel;
  onSelect(id: string): void;
  onTrack(operation: EditorOperation): void;
  lane?: TrackLane;
}) {
  const theme = useEditorTheme();
  const { track } = row;
  const ops = useTrackRowOps(row, onSelect);
  const height = useTouch() ? LAYOUT.trackHeightTouch : LAYOUT.trackHeight;
  return (
    <View>
      <View style={{ flexDirection: "row", height, alignItems: "stretch" }}>
        <View
          style={[
            {
              width: LAYOUT.trackHeaderWidth,
              paddingHorizontal: 8,
              justifyContent: "center",
              gap: 3,
              borderRightWidth: 1,
              borderRightColor: theme.colors.border,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            },
            STICKY_LEFT,
          ]}
        >
          <TrackHeaderContent row={row} ops={ops} onTrack={onTrack} />
        </View>
        <View
          ref={ops.laneRef as never}
          {...ops.laneProps}
          style={{
            ...(lane?.width === undefined ? { flex: 1 } : { width: lane.width }),
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            backgroundColor: track.locked ? theme.colors.surface1 : editorTokens(theme).trackBg,
            opacity: track.hidden ? 0.5 : 1,
          }}
        >
          {row.clips.map((model) => (
            <ClipBlock
              key={`${model.clip.id}${model.ghost ? ":origin" : ""}`}
              model={ops.decorate(model)}
              onSelect={ops.select}
              onDrag={lane?.onClipDrag}
            />
          ))}
        </View>
      </View>
      <RowMenuStrip ops={ops} />
    </View>
  );
}
