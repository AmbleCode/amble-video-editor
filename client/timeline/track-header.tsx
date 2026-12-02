import { useEffect, useRef } from "react";
import { RULER_HEIGHT } from "./ruler";
import { scrollIntoView } from "../dom";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import type { EditorOperation } from "../../shared/editor";
import { Glyph, type GlyphName } from "../icons";
import { LAYOUT, useEditorTheme } from "../theme";
import { useTouch } from "../touch";
import type { TrackRowOps } from "./track-ops";
import type { TimelineRowModel } from "./use-timeline-model";

/** Keeps the menu in view while the lanes scroll sideways (React Native Web passes it on). */
const STICKY = { position: "sticky", left: 0, zIndex: 7 } as unknown as ViewStyle;

function HeaderIcon({
  glyph,
  label,
  active,
  onPress,
}: {
  glyph: GlyphName;
  label: string;
  active?: boolean;
  onPress?(): void;
}) {
  const theme = useEditorTheme();
  const touch = useTouch();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active, disabled: !onPress }}
      disabled={!onPress}
      onPress={onPress}
      style={{
        width: touch ? 28 : 22,
        height: touch ? 28 : 20,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
        opacity: onPress ? 1 : 0.4,
      }}
    >
      <Glyph
        name={glyph}
        size={10}
        color={active ? theme.colors.accentForeground : theme.colors.foreground}
      />
    </Pressable>
  );
}

/**
 * The contents of a track header (stream B): name and state tags, then eye, mute, solo,
 * lock and the track menu button. Eye and mute use `set_track`; solo and lock use
 * `set_track_state`. Pressing the name focuses the track, so pastes and menus target it.
 */
export function TrackHeaderContent({
  row,
  ops,
  onTrack,
}: {
  row: TimelineRowModel;
  ops: TrackRowOps;
  onTrack(operation: EditorOperation): void;
}) {
  const theme = useEditorTheme();
  const { track } = row;
  const tags = [
    track.kind,
    track.muted ? "muted" : null,
    track.hidden ? "hidden" : null,
    track.solo ? "solo" : null,
    track.locked ? "locked" : null,
  ].filter(Boolean);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Track ${track.name}`}
        accessibilityState={{ selected: ops.focused }}
        onPress={ops.focusTrack}
      >
        <Text
          numberOfLines={1}
          style={{
            color: ops.focused ? theme.colors.accent : theme.colors.foreground,
            fontSize: 11,
            fontWeight: "600",
          }}
        >
          {track.name}
          <Text
            style={{ color: theme.colors.foregroundMuted, fontWeight: "400" }}
          >{`  ${tags.join(" · ")}`}</Text>
        </Text>
      </Pressable>
      <View style={{ flexDirection: "row", gap: 4 }}>
        <HeaderIcon
          glyph={track.hidden ? "eyeOff" : "eye"}
          label={track.hidden ? `Show ${track.name}` : `Hide ${track.name}`}
          active={!track.hidden}
          onPress={() => onTrack({ type: "set_track", trackId: track.id, hidden: !track.hidden })}
        />
        <HeaderIcon
          glyph="mute"
          label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
          active={track.muted}
          onPress={() => onTrack({ type: "set_track", trackId: track.id, muted: !track.muted })}
        />
        <HeaderIcon
          glyph="solo"
          label={track.solo ? `Unsolo ${track.name}` : `Solo ${track.name}`}
          active={!!track.solo}
          onPress={() => onTrack({ type: "set_track_state", trackId: track.id, solo: !track.solo })}
        />
        <HeaderIcon
          glyph="lock"
          label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
          active={!!track.locked}
          onPress={() =>
            onTrack({ type: "set_track_state", trackId: track.id, locked: !track.locked })
          }
        />
        {ops.api ? (
          <HeaderIcon
            glyph="more"
            label={`Track menu ${track.name}`}
            active={ops.menu?.kind === "track"}
            onPress={ops.toggleTrackMenu}
          />
        ) : null}
      </View>
    </>
  );
}

/**
 * The inline menu under a row: track actions, clip actions or lane actions. It sits in the
 * flow instead of floating, so a scrolling timeline card never clips it.
 */
export function RowMenuStrip({ ops }: { ops: TrackRowOps }) {
  const theme = useEditorTheme();
  const touch = useTouch();
  const stripRef = useRef<View>(null);
  const open = Boolean(ops.menu) && ops.menuItems.length > 0;
  // A low timeline shows a row or two: bring the menu into view where it opened.
  useEffect(() => {
    if (open) scrollIntoView(stripRef.current);
  }, [open, ops.menu]);
  if (!open) return null;
  // Never wider than the visible timeline, or its last actions could not be scrolled to.
  const visible = (ops.api?.store.get().timelineViewport ?? 0) + LAYOUT.trackHeaderWidth;
  const button = { minHeight: touch ? 36 : undefined, justifyContent: "center" as const };
  return (
    <View
      ref={stripRef}
      accessibilityLabel={`${ops.menuTitle} menu`}
      style={[
        {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 8,
          paddingVertical: 6,
          alignSelf: "flex-start",
          maxWidth: visible > LAYOUT.trackHeaderWidth ? Math.min(760, visible) : 760,
          backgroundColor: theme.colors.surface2,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        },
        STICKY,
        // Scrolled into view below the sticky ruler, not under it.
        { scrollMarginTop: RULER_HEIGHT } as object,
      ]}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, marginRight: 4 }}>
        {ops.menuTitle}
      </Text>
      {ops.menuItems.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          accessibilityState={{ disabled: !!item.disabled }}
          disabled={item.disabled}
          onPress={item.run}
          style={{
            ...button,
            paddingHorizontal: 9,
            paddingVertical: 4,
            borderRadius: 6,
            backgroundColor: theme.colors.surface0,
            borderWidth: 1,
            borderColor: theme.colors.border,
            opacity: item.disabled ? 0.4 : 1,
          }}
        >
          <Text
            style={{
              color: item.danger ? theme.colors.statusDanger : theme.colors.foreground,
              fontSize: 11,
            }}
          >
            {item.label}
          </Text>
        </Pressable>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close menu"
        onPress={ops.closeMenu}
        style={{ ...button, paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Close</Text>
      </Pressable>
    </View>
  );
}
