import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { TITLE_PRESETS, fontStack, type TitlePreset } from "../../shared/features/text";
import type { EditorApi } from "../state";
import { useEditorState } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import type { ToolPanelProps } from "../layout/tools";

/** "Add a title" box. Used by the Text tool and the Text inspector tab. Stream E owns it. */
export function AddTitleBox({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const titleText = useEditorState(api.store, (state) => state.titleText);
  const busy = useEditorState(api.store, (state) => state.busy);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  return (
    <View style={styles.section}>
      <Text style={styles.text}>Add a title</Text>
      <TextInput
        value={titleText}
        onChangeText={(value) => api.store.set({ titleText: value })}
        maxLength={500}
        placeholder="Title text"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={styles.input}
      />
      <Action
        label="Add title at playhead"
        disabled={!!busy || !titleText.trim()}
        onPress={() =>
          api.apply({ type: "add_title", text: titleText.trim(), start: playhead, duration: 3 })
        }
      />
    </View>
  );
}

/** Tile background is fixed dark so every preset (mostly light text) previews legibly in both themes. */
const TILE_BACKGROUND = "#171a21";

function PresetTile({
  preset,
  onAdd,
  disabled,
}: {
  preset: TitlePreset;
  onAdd(): void;
  disabled: boolean;
}) {
  const theme = useEditorTheme();
  const s = preset.style;
  const boxed = (s.boxOpacity ?? 0.72) > 0;
  const text = preset.sample.length > 16 ? `${preset.sample.slice(0, 15)}…` : preset.sample;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Add ${preset.label} title`}
      disabled={disabled}
      onPress={onAdd}
      style={{
        width: "48.5%",
        height: 62,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: TILE_BACKGROUND,
        alignItems: s.align === "left" ? "flex-start" : "center",
        justifyContent: "center",
        paddingHorizontal: 6,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          backgroundColor: boxed ? (s.background ?? "#000000") : "transparent",
          opacity: boxed ? Math.max(0.6, s.boxOpacity ?? 0.72) : 1,
          borderRadius: Math.min(12, (s.boxRadius ?? 0) * 24),
          paddingHorizontal: boxed ? 6 : 0,
          paddingVertical: boxed ? 2 : 0,
          maxWidth: "100%",
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            color: s.color ?? "#ffffff",
            fontFamily: fontStack(s.font ?? undefined),
            fontWeight: String(s.weight ?? 600) as "600",
            fontStyle: s.italic ? "italic" : "normal",
            fontSize: Math.max(11, Math.min(20, (s.fontSize ?? 48) / 6)),
            ...(s.uppercase ? { textTransform: "uppercase" as const } : {}),
          }}
        >
          {text}
        </Text>
      </View>
      <Text style={{ position: "absolute", bottom: 2, fontSize: 9, color: "#9aa3b2" }}>
        {preset.label}
      </Text>
    </Pressable>
  );
}

export function TextTool({ api }: ToolPanelProps) {
  const theme = useEditorTheme();
  const busy = useEditorState(api.store, (state) => state.busy);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  const titleText = useEditorState(api.store, (state) => state.titleText);
  const typed = titleText.trim() && titleText.trim() !== "Title" ? titleText.trim() : null;
  return (
    <ScrollView contentContainerStyle={{ padding: 12, gap: 8 }}>
      <AddTitleBox api={api} />
      <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
        Title templates
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        {typed ? "Uses the text above." : "Type text above to use your own words."} Adds 3 seconds
        at the playhead.
      </Text>
      <View
        style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: "space-between" }}
      >
        {TITLE_PRESETS.map((preset) => (
          <PresetTile
            key={preset.id}
            preset={preset}
            disabled={!!busy}
            onAdd={() =>
              api.apply({
                type: "add_styled_title",
                text: typed ?? preset.sample,
                start: playhead,
                duration: 3,
                preset: preset.id,
              })
            }
          />
        ))}
      </View>
    </ScrollView>
  );
}
