import { Pressable, ScrollView, Text, View } from "react-native";
import { Glyph } from "../icons";
import { useEditorState } from "../state";
import { LAYOUT, editorTokens, useEditorTheme, useStyles } from "../theme";
import type { EditorApi } from "../state";
import { TOOLS, toolById } from "./tools";

const SIDE_RAIL_WIDTH = 56;

function ToolButton({
  tool,
  active,
  horizontal,
  onSelect,
}: {
  tool: (typeof TOOLS)[number];
  active: boolean;
  horizontal: boolean;
  onSelect(): void;
}) {
  const theme = useEditorTheme();
  const tokens = editorTokens(theme);
  const color = active ? tokens.accent : tokens.fg3;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${tool.label} tool`}
      accessibilityState={{ selected: active }}
      onPress={onSelect}
      style={{
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        paddingVertical: 9,
        paddingHorizontal: horizontal ? 14 : 0,
        borderRadius: 10,
        backgroundColor: active ? tokens.accentSoft : "transparent",
      }}
    >
      <Glyph name={tool.glyph} size={18} color={color} />
      <Text style={{ fontSize: 10, fontWeight: active ? "600" : "400", color }}>{tool.label}</Text>
    </Pressable>
  );
}

/**
 * The tool panel card. Three-column and side layouts show a vertical tool rail beside the
 * panel; the single column shows the tools as a scrolling row above it. Both are one tree, so
 * the open panel keeps its state when the editor changes size.
 */
export function ToolCard({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const tokens = editorTokens(theme);
  const toolId = useEditorState(api.store, (state) => state.toolId);
  const active = toolById(toolId);
  const Panel = active.Component;
  const strip = api.layoutMode === "stacked";
  const railWidth = api.layoutMode === "side" ? SIDE_RAIL_WIDTH : LAYOUT.railWidth;
  return (
    <View style={[styles.card, { flex: 1, minHeight: 0, flexDirection: strip ? "column" : "row" }]}>
      <ScrollView
        horizontal={strip}
        style={
          strip
            ? {
                flexGrow: 0,
                flexShrink: 0,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
              }
            : {
                width: railWidth,
                flexGrow: 0,
                flexShrink: 0,
                borderRightWidth: 1,
                borderRightColor: tokens.border,
              }
        }
        contentContainerStyle={{ padding: strip ? 6 : 4, gap: 4 }}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        accessibilityLabel="Editor tools"
      >
        {TOOLS.map((tool) => (
          <ToolButton
            key={tool.id}
            tool={tool}
            active={tool.id === active.id}
            horizontal={strip}
            onSelect={() => api.store.set({ toolId: tool.id })}
          />
        ))}
      </ScrollView>
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        {api.compact ? null : (
          <View style={[styles.cardHeader, { borderBottomWidth: 0, paddingTop: 14 }]}>
            <Text
              style={[styles.cardTitle, { fontSize: 18, fontWeight: "700", letterSpacing: -0.3 }]}
            >
              {active.label}
            </Text>
          </View>
        )}
        <Panel api={api} />
      </View>
    </View>
  );
}
