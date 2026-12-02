import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { Glyph, type GlyphName } from "./icons";
import { editorTokens, useEditorTheme } from "./theme";
import { TOUCH_TARGET, useTouch } from "./touch";

// Small shared controls. Every control reads the host PluginTheme through context, so
// dark/light and the Amble accent keep working.

export function Action({
  label,
  onPress,
  disabled,
  primary,
  ghost,
}: {
  label: string;
  onPress(): void;
  disabled?: boolean;
  primary?: boolean;
  /** Transparent until hovered/pressed, as upstream's toolbar buttons. */
  ghost?: boolean;
}) {
  const theme = useEditorTheme();
  const touch = useTouch();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: touch ? TOUCH_TARGET : undefined,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: primary ? 18 : 12,
        paddingVertical: primary ? 8 : 7,
        borderRadius: 8,
        backgroundColor: primary
          ? theme.colors.accent
          : ghost
            ? "transparent"
            : theme.colors.surface2,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        style={{
          color: primary ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: primary ? 13 : 12,
          fontWeight: (primary ? "600" : "500") as "600" | "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** Square icon button. `label` is the accessible name (kept identical to the old text button). */
export function IconButton({
  glyph,
  label,
  onPress,
  disabled,
  active,
  primary,
  ghost,
  size = 32,
}: {
  glyph: GlyphName;
  label: string;
  onPress?(): void;
  disabled?: boolean;
  /** Selected: soft accent fill with an accent glyph (upstream's toggled toolbar button). */
  active?: boolean;
  /** Solid accent fill (the one emphasised action). */
  primary?: boolean;
  /** Transparent at rest, as upstream's toolbar icon buttons. */
  ghost?: boolean;
  size?: number;
}) {
  const theme = useEditorTheme();
  const tokens = editorTokens(theme);
  const touch = useTouch();
  const box = touch ? Math.max(size, TOUCH_TARGET) : size;
  const filled = !!primary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled || !onPress, selected: !!active }}
      disabled={disabled || !onPress}
      onPress={onPress}
      style={{
        width: box,
        height: box,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: filled
          ? theme.colors.accent
          : active
            ? tokens.accentSoft
            : ghost
              ? "transparent"
              : theme.colors.surface2,
        opacity: disabled || !onPress ? 0.45 : 1,
      }}
    >
      <Glyph
        name={glyph}
        size={Math.round(size * 0.42)}
        color={
          filled
            ? theme.colors.accentForeground
            : active
              ? theme.colors.accent
              : theme.colors.foreground
        }
      />
    </Pressable>
  );
}

export function Field({
  label,
  value,
  setValue,
}: {
  label: string;
  value: string;
  setValue(value: string): void;
}) {
  const theme = useEditorTheme();
  return (
    <View style={{ gap: 3 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={setValue}
        keyboardType="numeric"
        style={{
          color: theme.colors.foreground,
          paddingHorizontal: 9,
          paddingVertical: 7,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          fontSize: 12,
          backgroundColor: editorTokens(theme).bg2,
        }}
      />
    </View>
  );
}

export interface TabItem {
  id: string;
  label: string;
}

/** Horizontal tab strip; the active tab gets the accent underline. */
export function TabStrip({
  tabs,
  active,
  onSelect,
}: {
  tabs: readonly TabItem[];
  active: string;
  onSelect(id: string): void;
}) {
  const theme = useEditorTheme();
  const touch = useTouch();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{
        flexGrow: 0,
        flexShrink: 0,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
      contentContainerStyle={{ paddingHorizontal: 8, gap: 2 }}
    >
      {tabs.map((tab) => {
        const selected = tab.id === active;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityLabel={`${tab.label} tab`}
            accessibilityState={{ selected }}
            onPress={() => onSelect(tab.id)}
            style={{
              minHeight: touch ? TOUCH_TARGET : undefined,
              justifyContent: "center",
              paddingHorizontal: 11,
              paddingVertical: 6,
              marginVertical: touch ? 2 : 6,
              borderRadius: 8,
              backgroundColor: selected ? editorTokens(theme).accentSoft : "transparent",
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: selected ? "600" : "400",
                color: selected ? theme.colors.accent : theme.colors.foregroundMuted,
              }}
            >
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** Placeholder body for a tool or inspector tab whose feature has not shipped. */
export function ComingSoon({ title, detail }: { title: string; detail?: string }) {
  const theme = useEditorTheme();
  return (
    <View
      accessibilityLabel={`${title} coming soon`}
      style={{ alignItems: "center", justifyContent: "center", padding: 18, gap: 6 }}
    >
      <Text
        style={{
          color: theme.colors.foreground,
          fontSize: 13,
          fontWeight: "600",
          textAlign: "center",
        }}
      >
        {title}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, textAlign: "center" }}>
        {detail ?? "Coming soon."}
      </Text>
    </View>
  );
}
