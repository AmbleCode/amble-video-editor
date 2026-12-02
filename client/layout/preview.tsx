import { useState } from "react";
import { Text, View } from "react-native";
import { fitBox, timecode } from "../format";
import { PreviewHandles } from "../preview/handles";
import { useEditorState, type EditorApi } from "../state";
import { editorTokens, useEditorTheme, useStyles } from "../theme";
import { IconButton } from "../ui";

const STACKED_STAGE_HEIGHT = 170;

/**
 * The Player card: canvas stage, timecode and transport buttons. The canvas itself is
 * attached to `hostRef` by client/preview/use-preview.ts.
 */
export function PreviewCard({
  api,
  hostRef,
}: {
  api: EditorApi;
  hostRef: (node: unknown) => void;
}) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const playing = useEditorState(api.store, (state) => state.playing);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const { document } = api;
  const ratio = document.width / document.height;
  const stacked = api.layoutMode === "stacked";
  const low = api.layoutMode === "side" && api.short === true;
  const inset = low ? 8 : 24;
  let stagePadding = api.compact ? 8 : 12;
  if (low) stagePadding = 4;
  const fitted = fitBox(Math.max(0, stage.width - inset), Math.max(0, stage.height - inset), ratio);
  const canvasStyle = { width: fitted.width, height: fitted.height };
  return (
    <View
      style={[
        styles.card,
        { minWidth: 0 },
        // The single column's row takes the card's own height; elsewhere it fills its area.
        stacked ? null : { flex: 1, minHeight: 0 },
        low ? { flexDirection: "row" } : null,
      ]}
    >
      <View style={[styles.cardHeader, low || stacked ? { display: "none" } : null]}>
        <Text style={styles.cardTitle}>Player</Text>
        <Text style={styles.subtitle}>
          {document.width}×{document.height} · {document.fps} fps
        </Text>
      </View>
      <View
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setStage((current) =>
            current.width === width && current.height === height ? current : { width, height },
          );
        }}
        style={{
          // The single column has no row height to take, so the canvas gets a fixed one.
          flex: stacked ? undefined : 1,
          height: stacked ? STACKED_STAGE_HEIGHT : undefined,
          backgroundColor: editorTokens(theme).stageBg,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          padding: stagePadding,
          minWidth: 0,
          minHeight: 0,
        }}
      >
        <View style={[canvasStyle, { position: "relative" }]}>
          <View
            style={{ flex: 1, backgroundColor: "#000000", borderRadius: 6, overflow: "hidden" }}
          >
            <View ref={hostRef} style={{ flex: 1 }} />
          </View>
          {/* Integration point (stream C1): on-canvas move/scale/rotate handles. */}
          <PreviewHandles api={api} />
        </View>
      </View>
      <View
        style={{
          flexDirection: low ? "column" : "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: low ? "center" : "space-between",
          paddingHorizontal: low ? 4 : 12,
          paddingVertical: low ? 4 : api.compact ? 6 : 10,
          borderTopWidth: low ? 0 : 1,
          borderLeftWidth: low ? 1 : 0,
          borderTopColor: theme.colors.border,
          borderLeftColor: theme.colors.border,
          gap: low ? 2 : 8,
        }}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.text,
            { fontSize: low ? 10 : 12, fontVariant: ["tabular-nums"], flexShrink: 0 },
          ]}
        >
          {timecode(playhead, document.fps)}
          {low ? null : (
            <Text style={styles.muted}>{`  / ${timecode(api.duration, document.fps)}`}</Text>
          )}
        </Text>
        <View style={styles.row}>
          <IconButton glyph="skipStart" label="Start" onPress={() => api.seek(0)} />
          <IconButton
            glyph={playing ? "pause" : "play"}
            label={playing ? "Pause" : "Play"}
            primary
            size={36}
            onPress={api.togglePlay}
          />
          <IconButton glyph="skipEnd" label="End" onPress={() => api.seek(api.duration)} />
        </View>
        {api.compact ? null : <View style={{ width: 120, flexShrink: 1 }} />}
      </View>
    </View>
  );
}
