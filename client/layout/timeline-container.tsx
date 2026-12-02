import { ScrollView, Text, View } from "react-native";
import { useEditorState, type EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { toggleShortcuts } from "../timeline/commands";
import { ShortcutHelp } from "../timeline/shortcut-help";
import { Timeline } from "../timeline/Timeline";
import { TimelineToolbar } from "../timeline/toolbar";
import { useRangeLoop } from "../timeline/use-range-loop";

/** The timeline card: toolbar (edit, markers and range, snap and zoom) above the ruler and tracks. Stream A owns it. */
export function TimelineCard({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const shortcutsOpen = useEditorState(api.store, (state) => state.shortcutsOpen);
  useRangeLoop(api);
  return (
    // The wrapper lets the shortcut list rise above the card instead of being clipped by it.
    <View style={{ flex: 1, minHeight: 0, position: "relative" }}>
      <View style={[styles.card, { flex: 1, minHeight: 0 }]}>
        <View
          style={[
            styles.cardHeader,
            { paddingVertical: api.short ? 2 : 6, gap: 8, alignItems: "flex-start" },
          ]}
        >
          {api.compact ? (
            <ScrollView
              horizontal
              style={{ flex: 1 }}
              contentContainerStyle={{ alignItems: "center", gap: 6 }}
              accessibilityLabel="Timeline tools"
            >
              {api.layoutMode === "stacked" ? <Text style={styles.cardTitle}>Timeline</Text> : null}
              <TimelineToolbar api={api} />
            </ScrollView>
          ) : (
            <View style={[styles.row, { flex: 1, flexWrap: "wrap", alignItems: "center" }]}>
              <Text style={[styles.cardTitle, { marginRight: 6 }]}>Timeline</Text>
              <TimelineToolbar api={api} />
            </View>
          )}
          {api.compact ? null : (
            <Text style={styles.subtitle}>
              {api.document.tracks.length} tracks · {api.document.clips.length} clips
            </Text>
          )}
        </View>
        <Timeline api={api} />
      </View>
      {shortcutsOpen ? <ShortcutHelp onClose={() => toggleShortcuts(api, false)} /> : null}
    </View>
  );
}
