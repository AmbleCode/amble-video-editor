import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useCommit } from "../inspector/visual-controls";
import type { ToolPanelProps } from "../layout/tools";
import { useEditorState } from "../state";
import { withPositionIds } from "../list-keys";
import { useEditorTheme, useStyles } from "../theme";
import { LIBRARY_FILTERS, lookSwatch, searchLibrary, type LibraryFilter } from "./effects-library";
import { Chip, ChipRow } from "../inspector/visual-controls";
import { findLook } from "../../shared/looks";
import { resolveFilters } from "../../shared/features/filters";

/**
 * Looks and effects library. Pick a clip on the timeline, then press a card: a look
 * replaces the clip's filters and colour, an effect adds one thing on top. Every press is
 * one operation, so it is one undo step.
 */
export function EffectsTool({ api }: ToolPanelProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const commit = useCommit(api);
  const busy = !!useEditorState(api.store, (state) => state.busy);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const clip = api.clip;
  const results = useMemo(() => searchLibrary(query, filter, clip), [query, filter, clip]);
  const swatches = useMemo(
    () => new Map(results.looks.map((look) => [look.id, lookSwatch(look)])),
    [results.looks],
  );
  const activeLook = clip ? resolveFilters(clip).preset : null;
  const disabled = !clip || busy;

  return (
    <ScrollView contentContainerStyle={{ padding: 12, gap: 10 }}>
      <TextInput
        accessibilityLabel="Search effects"
        value={query}
        onChangeText={setQuery}
        placeholder="Search looks and effects"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={styles.input}
      />
      <ChipRow>
        {LIBRARY_FILTERS.map((entry) => (
          <Chip
            key={entry.id}
            label={entry.label}
            accessibilityLabel={`Show ${entry.label}`}
            selected={filter === entry.id}
            onPress={() => setFilter(entry.id)}
          />
        ))}
      </ChipRow>
      <Text style={styles.muted}>
        {clip
          ? "Press a card to apply it to the selected clip."
          : "Select a clip on the timeline to apply a look."}
      </Text>
      {activeLook && clip ? (
        <Chip
          label={`Remove look${findLook(activeLook) ? `: ${findLook(activeLook)!.name}` : ""}`}
          accessibilityLabel="Remove look"
          onPress={() => {
            commit({
              type: "batch",
              operations: [
                { type: "reset_clip_filters", clipId: clip.id },
                { type: "reset_clip_color", clipId: clip.id },
              ],
            });
          }}
        />
      ) : null}
      {results.looks.length > 0 ? <Text style={styles.cardTitle}>Looks</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {results.looks.map((look) => {
          const colors = swatches.get(look.id)!;
          const selected = activeLook === look.id;
          return (
            <Pressable
              key={look.id}
              accessibilityRole="button"
              accessibilityLabel={`Apply look ${look.name}`}
              accessibilityState={{ disabled, selected }}
              disabled={disabled}
              onPress={() =>
                clip && commit({ type: "apply_clip_look", clipId: clip.id, look: look.id })
              }
              style={{
                width: "47%",
                borderRadius: 9,
                borderWidth: 2,
                borderColor: selected ? theme.colors.accent : theme.colors.border,
                backgroundColor: theme.colors.surface0,
                overflow: "hidden",
                opacity: disabled ? 0.55 : 1,
              }}
            >
              <View style={{ flexDirection: "row", height: 34 }}>
                {withPositionIds(colors, "swatch").map(({ id, value: color }) => (
                  <View key={id} style={{ flex: 1, backgroundColor: color }} />
                ))}
              </View>
              <Text
                numberOfLines={1}
                style={{ color: theme.colors.foreground, fontSize: 11, padding: 6 }}
              >
                {look.name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {results.effects.length > 0 ? <Text style={styles.cardTitle}>Effects</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {results.effects.map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={`Add effect ${item.name}`}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={() => clip && commit(item.operation(clip.id))}
            style={{
              width: "47%",
              borderRadius: 9,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface2,
              paddingVertical: 10,
              paddingHorizontal: 8,
              opacity: disabled ? 0.55 : 1,
            }}
          >
            <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 11 }}>
              {item.name}
            </Text>
          </Pressable>
        ))}
      </View>
      {results.looks.length === 0 && results.effects.length === 0 ? (
        <Text style={styles.muted}>Nothing matches that search.</Text>
      ) : null}
    </ScrollView>
  );
}
