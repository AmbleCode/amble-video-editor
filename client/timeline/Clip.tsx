import { Pressable, Text, View, type ViewStyle } from "react-native";
import { Waveform } from "../audio/waveform";
import { CLIP_INK, useEditorTheme } from "../theme";
import { useTouch } from "../touch";
import type { ClipDragMode } from "./use-timeline-drag";
import type { TimelineClipModel } from "./use-timeline-model";

/** Ids that start with this prefix opt a timeline element out of the Space-key guard. */
export const CLIP_ID_PREFIX = "ve-tl-clip-";

/** CSS that React Native's ViewStyle does not type but React Native Web passes through. */
function web(style: Record<string, string | number>): ViewStyle {
  return style as unknown as ViewStyle;
}

const HANDLE_WIDTH = 10;
const TOUCH_HANDLE_WIDTH = 22;

/**
 * One clip block on a track lane, positioned in pixels by the timeline model. Pressing the
 * body moves the clip, pressing near either edge trims it; both start a gesture in the
 * timeline's drag hook, which commits a single operation on release. A plain click still
 * selects. While the clip is dragged the block is a live copy; the place it came from stays
 * behind as a dashed outline (`ghost`).
 */
export function ClipBlock({
  model,
  onSelect,
  onDrag,
}: {
  model: TimelineClipModel;
  onSelect(id: string): void;
  onDrag?(clipId: string, mode: ClipDragMode, event: unknown): void;
}) {
  const theme = useEditorTheme();
  const handleWidth = useTouch() ? TOUCH_HANDLE_WIDTH : HANDLE_WIDTH;
  const { clip } = model;
  const frame: ViewStyle = {
    position: "absolute",
    top: 4,
    bottom: 4,
    left: model.leftPx,
    width: model.widthPx,
    borderRadius: 6,
  };
  if (model.ghost) {
    return (
      <View
        pointerEvents="none"
        style={[
          frame,
          {
            borderWidth: 1,
            borderStyle: "dashed",
            borderColor: theme.colors.foregroundMuted,
            opacity: 0.6,
          },
        ]}
      />
    );
  }
  const edge = Math.min(handleWidth, Math.max(4, model.widthPx / 3));
  const grab = model.locked || !onDrag ? undefined : onDrag;
  return (
    <Pressable
      nativeID={`${CLIP_ID_PREFIX}${clip.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${clip.kind === "title" ? "Title" : "Clip"} ${model.label}`}
      accessibilityState={{ selected: model.selected, disabled: model.locked }}
      onPress={() => onSelect(clip.id)}
      onPointerDown={grab ? (event) => grab(clip.id, "move", event) : undefined}
      style={[
        frame,
        web({
          touchAction: "none",
          userSelect: "none",
          cursor: model.locked ? "not-allowed" : model.dragging ? "grabbing" : "grab",
        }),
        {
          backgroundColor: model.color,
          paddingHorizontal: 6,
          justifyContent: "center",
          borderWidth: model.invalid ? 2 : model.selected || model.dragging ? 2 : 0,
          borderColor: model.invalid ? theme.colors.statusDanger : theme.colors.foreground,
          opacity: model.locked ? 0.65 : model.dragging ? 0.85 : 0.95,
          zIndex: model.dragging ? 5 : model.selected ? 2 : 1,
          overflow: "hidden",
        },
      ]}
    >
      {clip.kind === "media" ? <Waveform clip={clip} ink={CLIP_INK} /> : null}
      <Text numberOfLines={1} style={{ color: CLIP_INK, fontSize: 10, fontWeight: "600" }}>
        {model.label}
      </Text>
      {grab ? (
        <>
          <EdgeHandle
            side="left"
            width={edge}
            visible={model.selected}
            onDrag={(event) => grab(clip.id, "trim-start", event)}
            label={`Trim start of ${model.label}`}
          />
          <EdgeHandle
            side="right"
            width={edge}
            visible={model.selected}
            onDrag={(event) => grab(clip.id, "trim-end", event)}
            label={`Trim end of ${model.label}`}
          />
        </>
      ) : null}
    </Pressable>
  );
}

function EdgeHandle({
  side,
  width,
  visible,
  label,
  onDrag,
}: {
  side: "left" | "right";
  width: number;
  visible: boolean;
  label: string;
  onDrag(event: unknown): void;
}) {
  return (
    <View
      accessibilityLabel={label}
      onPointerDown={(event) => {
        // The body's handler would otherwise start a move as well.
        (event as { stopPropagation?: () => void }).stopPropagation?.();
        onDrag(event);
      }}
      style={[
        {
          position: "absolute",
          top: 0,
          bottom: 0,
          [side]: 0,
          width,
          alignItems: "center",
          justifyContent: "center",
        },
        web({ cursor: "ew-resize", touchAction: "none" }),
      ]}
    >
      {visible ? (
        <View
          style={{
            width: 3,
            height: 14,
            borderRadius: 2,
            backgroundColor: CLIP_INK,
            opacity: 0.55,
          }}
        />
      ) : null}
    </View>
  );
}
