import { ScrollView, Text, View } from "react-native";
import { viewportInfo } from "../dom";
import { groupedShortcuts } from "../shortcuts";
import { useEditorTheme } from "../theme";
import { Action } from "../ui";

/**
 * The keyboard shortcut list, generated from the registry in `client/shortcuts.ts` so it can
 * never drift from what the keys do. Opened with `?` or the keyboard button, closed with
 * Esc or Close.
 */
export function ShortcutHelp({ onClose }: { onClose(): void }) {
  const theme = useEditorTheme();
  const groups = groupedShortcuts();
  return (
    <View
      accessibilityViewIsModal
      accessibilityLabel="Keyboard shortcuts"
      style={{
        position: "absolute",
        right: 8,
        bottom: 8,
        width: 560,
        maxWidth: "98%",
        height: Math.max(220, Math.min(380, viewportInfo().height - 96)),
        borderRadius: 14,
        boxShadow: "0 24px 60px rgba(0, 0, 0, 0.45)",
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        zIndex: 60,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
          Keyboard shortcuts
        </Text>
        <Action label="Close" onPress={onClose} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 12, gap: 12 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          Active while the editor has focus or the pointer is over it, and never while you are
          typing in a field.
        </Text>
        {groups.map((group) => (
          <View key={group.group} style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {group.group}
            </Text>
            {group.items.map((item) => (
              <View
                key={item.id}
                style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}
              >
                <Text
                  style={{
                    width: 190,
                    color: theme.colors.accent,
                    fontSize: 11,
                    fontWeight: "600",
                  }}
                >
                  {item.keys}
                </Text>
                <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {item.description}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
