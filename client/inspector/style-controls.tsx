import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { COLOR } from "../format";
import { useEditorTheme } from "../theme";

// Stream E: small controls that apply immediately (no "Apply clip" step). Used by the Text
// and Shape inspector tabs and the Captions and Graphics tool panels.

export function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Rounds away floating point noise from stepping (0.1 + 0.2). */
export function tidy(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function SectionTitle({ children }: { children: string }) {
  const theme = useEditorTheme();
  return (
    <Text
      style={{
        color: theme.colors.foregroundMuted,
        fontSize: 10,
        fontWeight: "700",
        letterSpacing: 0.6,
        textTransform: "uppercase",
        marginTop: 4,
      }}
    >
      {children}
    </Text>
  );
}

/** A number box with step buttons. Commits on Enter, blur and the buttons; out-of-range values clamp. */
export function NumberControl({
  label,
  value,
  min,
  max,
  step,
  onCommit,
  displayScale = 1,
  suffix,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit(value: number): void;
  /** Shown value = stored value x displayScale (for example 100 to show a fraction as a percent). */
  displayScale?: number;
  suffix?: string;
  disabled?: boolean;
}) {
  const theme = useEditorTheme();
  const show = (stored: number) => String(tidy(stored * displayScale));
  const [text, setText] = useState(show(value));
  useEffect(() => setText(show(value)), [value, displayScale]);
  const commit = (raw: string) => {
    const parsed = Number(raw.trim());
    if (raw.trim() === "" || !Number.isFinite(parsed)) {
      setText(show(value));
      return;
    }
    const next = tidy(clampNumber(parsed / displayScale, min, max));
    setText(show(next));
    if (next !== value) onCommit(next);
  };
  const stepBy = (direction: 1 | -1) => {
    const next = tidy(clampNumber(value + direction * step, min, max));
    if (next !== value) onCommit(next);
  };
  const stepButton = (direction: 1 | -1) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} ${direction > 0 ? "increase" : "decrease"}`}
      disabled={disabled}
      onPress={() => stepBy(direction)}
      style={{
        width: 24,
        height: 26,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: theme.colors.surface2,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 15 }}>
        {direction > 0 ? "+" : "−"}
      </Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Text
        numberOfLines={1}
        style={{ flex: 1, minWidth: 0, color: theme.colors.foregroundMuted, fontSize: 11 }}
      >
        {label}
      </Text>
      {stepButton(-1)}
      <TextInput
        accessibilityLabel={label}
        value={text}
        editable={!disabled}
        onChangeText={setText}
        onBlur={() => commit(text)}
        onSubmitEditing={() => commit(text)}
        keyboardType="numeric"
        style={{
          width: suffix ? 52 : 56,
          paddingHorizontal: 6,
          paddingVertical: 4,
          textAlign: "center",
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 6,
          fontSize: 12,
          backgroundColor: theme.colors.surface0,
        }}
      />
      {suffix ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, width: 14 }}>
          {suffix}
        </Text>
      ) : null}
      {stepButton(1)}
    </View>
  );
}

const SWATCHES = [
  "#ffffff",
  "#000000",
  "#ef4444",
  "#f59e0b",
  "#facc15",
  "#22c55e",
  "#3b82f6",
  "#a855f7",
] as const;

/** Colour as quick swatches plus a #rrggbb box. Commits only valid hex. */
export function ColorControl({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit(value: string): void;
}) {
  const theme = useEditorTheme();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
        {SWATCHES.map((swatch) => (
          <Pressable
            key={swatch}
            accessibilityRole="button"
            accessibilityLabel={`${label} ${swatch}`}
            onPress={() => onCommit(swatch)}
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              backgroundColor: swatch,
              borderWidth: swatch.toLowerCase() === value.toLowerCase() ? 2 : 1,
              borderColor:
                swatch.toLowerCase() === value.toLowerCase()
                  ? theme.colors.accent
                  : theme.colors.border,
            }}
          />
        ))}
        <TextInput
          accessibilityLabel={`${label} hex`}
          value={text}
          maxLength={7}
          autoCapitalize="none"
          onChangeText={(next) => {
            setText(next);
            if (COLOR.test(next)) onCommit(next.toLowerCase());
          }}
          style={{
            width: 74,
            paddingHorizontal: 6,
            paddingVertical: 3,
            color: theme.colors.foreground,
            borderWidth: 1,
            borderColor: COLOR.test(text) ? theme.colors.border : theme.colors.statusDanger,
            borderRadius: 6,
            fontSize: 11,
            backgroundColor: theme.colors.surface0,
          }}
        />
      </View>
    </View>
  );
}

/** One choice among several, wrapped. `render` lets a chip draw its own label (for example in its font). */
export function Chips<T extends string>({
  label,
  options,
  value,
  onSelect,
  fontFamilyFor,
}: {
  label?: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T | null;
  onSelect(id: T): void;
  fontFamilyFor?(id: T): string | undefined;
}) {
  const theme = useEditorTheme();
  return (
    <View style={{ gap: 4 }}>
      {label ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
        {options.map((option) => {
          const selected = option.id === value;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              accessibilityLabel={`${label ? `${label} ` : ""}${option.label}`}
              accessibilityState={{ selected }}
              onPress={() => onSelect(option.id)}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: selected ? theme.colors.accent : theme.colors.border,
                backgroundColor: selected ? theme.colors.accent : theme.colors.surface2,
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  color: selected ? theme.colors.accentForeground : theme.colors.foreground,
                  fontWeight: selected ? "600" : "400",
                  ...(fontFamilyFor?.(option.id) ? { fontFamily: fontFamilyFor(option.id) } : {}),
                }}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function ToggleControl({
  label,
  value,
  onToggle,
}: {
  label: string;
  value: boolean;
  onToggle(next: boolean): void;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      onPress={() => onToggle(!value)}
      style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
    >
      <View
        style={{
          width: 30,
          height: 17,
          borderRadius: 9,
          padding: 2,
          backgroundColor: value ? theme.colors.accent : theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          alignItems: value ? "flex-end" : "flex-start",
        }}
      >
        <View
          style={{
            width: 11,
            height: 11,
            borderRadius: 6,
            backgroundColor: value ? theme.colors.accentForeground : theme.colors.foregroundMuted,
          }}
        />
      </View>
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}
