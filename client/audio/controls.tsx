import { useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { withPositionIds } from "../list-keys";
import { useEditorTheme } from "../theme";
import { useTouch } from "../touch";
import {
  clamp,
  envelopeBars,
  formatValue,
  parseTyped,
  ratioFromValue,
  valueFromRatio,
} from "./slider-math";

// Inspector controls for the Audio tab (React Native primitives only). Owner: stream D.

const TRACK_HEIGHT = 6;
const THUMB = 14;

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  digits?: number;
  /** Fill from the middle (pan, EQ) instead of from the left. */
  bipolar?: boolean;
  vertical?: boolean;
  /** Length of a vertical slider. */
  length?: number;
  disabled?: boolean;
  /** Changes when an edit finishes (applied or rejected); the local drag value is dropped. */
  settle?: unknown;
  onCommit(value: number): void;
}

/**
 * A slider that shows the dragged value immediately and applies one operation on release,
 * plus (horizontal only) a typed value box, which is the keyboard and precision path.
 */
export function Slider(props: SliderProps) {
  const {
    label,
    value,
    min,
    max,
    step,
    unit = "",
    digits = 1,
    bipolar,
    vertical,
    disabled,
  } = props;
  const theme = useEditorTheme();
  const touch = useTouch();
  const [size, setSize] = useState(0);
  const [local, setLocal] = useState<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => {
    setLocal(null);
  }, [props.settle, value]);
  const shown = local ?? value;
  const ratio = ratioFromValue(shown, min, max);
  const zero = ratioFromValue(0, min, max);
  const fillFrom = bipolar ? Math.min(zero, ratio) : 0;
  const fillTo = bipolar ? Math.max(zero, ratio) : ratio;
  const length = props.length ?? 90;
  const at = (event: unknown): number => {
    const native = (event as { nativeEvent?: { locationX?: number; locationY?: number } })
      .nativeEvent;
    const position = vertical ? (native?.locationY ?? 0) : (native?.locationX ?? 0);
    const span = Math.max(1, vertical ? length : size);
    const along = clamp(position / span, 0, 1);
    return valueFromRatio(vertical ? 1 - along : along, min, max, step);
  };
  const commit = (next: number) => {
    setLocal(next);
    if (next !== value) props.onCommit(next);
  };
  const finishTyped = () => {
    const parsed = typed === null ? null : parseTyped(typed, min, max, unit);
    setTyped(null);
    if (parsed !== null) commit(valueFromRatio(ratioFromValue(parsed, min, max), min, max, 0));
  };
  const pct = (fraction: number) => `${fraction * 100}%` as `${number}%`;
  const track = (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: shown, text: formatValue(shown, unit, digits) }}
      onLayout={(event) => setSize(event.nativeEvent.layout[vertical ? "height" : "width"])}
      onStartShouldSetResponder={() => !disabled}
      onMoveShouldSetResponder={() => !disabled}
      onResponderGrant={(event) => setLocal(at(event))}
      onResponderMove={(event) => setLocal(at(event))}
      onResponderRelease={(event) => commit(at(event))}
      onResponderTerminate={() => setLocal(null)}
      style={[
        vertical
          ? { width: 26, height: length, alignItems: "center", opacity: disabled ? 0.45 : 1 }
          : { height: touch ? 36 : 22, justifyContent: "center", opacity: disabled ? 0.45 : 1 },
        { touchAction: vertical ? "none" : "pan-y" } as object,
      ]}
    >
      <View
        pointerEvents="none"
        style={
          vertical
            ? {
                position: "absolute",
                top: 0,
                bottom: 0,
                width: TRACK_HEIGHT,
                borderRadius: 3,
                backgroundColor: theme.colors.surface2,
              }
            : { height: TRACK_HEIGHT, borderRadius: 3, backgroundColor: theme.colors.surface2 }
        }
      >
        <View
          style={
            vertical
              ? {
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: pct(fillFrom),
                  height: pct(fillTo - fillFrom),
                  backgroundColor: theme.colors.accent,
                  borderRadius: 3,
                }
              : {
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: pct(fillFrom),
                  width: pct(fillTo - fillFrom),
                  backgroundColor: theme.colors.accent,
                  borderRadius: 3,
                }
          }
        />
      </View>
      <View
        pointerEvents="none"
        style={
          vertical
            ? {
                position: "absolute",
                bottom: pct(ratio),
                marginBottom: -THUMB / 2,
                width: THUMB,
                height: THUMB,
                borderRadius: THUMB / 2,
                backgroundColor: theme.colors.foreground,
              }
            : {
                position: "absolute",
                left: pct(ratio),
                marginLeft: -THUMB / 2,
                width: THUMB,
                height: THUMB,
                borderRadius: THUMB / 2,
                backgroundColor: theme.colors.foreground,
              }
        }
      />
    </View>
  );
  if (vertical) {
    return (
      <View style={{ alignItems: "center", gap: 4, flex: 1 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
          {formatValue(shown, "", 0)}
        </Text>
        {track}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>{label}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
        <TextInput
          accessibilityLabel={`${label} value`}
          value={typed ?? formatValue(shown, unit, digits)}
          onFocus={() => setTyped(formatValue(shown, unit, digits))}
          onChangeText={setTyped}
          onBlur={finishTyped}
          onSubmitEditing={finishTyped}
          editable={!disabled}
          selectTextOnFocus
          style={{
            color: theme.colors.foreground,
            fontSize: 11,
            width: 74,
            textAlign: "right",
            paddingVertical: 2,
            paddingHorizontal: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 6,
            backgroundColor: theme.colors.surface0,
          }}
        />
      </View>
      {track}
    </View>
  );
}

/** Small on/off pill. */
export function Toggle({
  label,
  on,
  onChange,
  disabled,
  text,
}: {
  label: string;
  on: boolean;
  /** Visible text; defaults to On / Off. */
  text?: string;
  onChange(next: boolean): void;
  disabled?: boolean;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => onChange(!on)}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: on ? theme.colors.accent : theme.colors.surface2,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          fontWeight: "600",
          color: on ? theme.colors.accentForeground : theme.colors.foreground,
        }}
      >
        {text ?? (on ? "On" : "Off")}
      </Text>
    </Pressable>
  );
}

/** Section title with an optional right-hand control and a reset link. */
export function SectionHeader({
  title,
  right,
  onReset,
  resetLabel,
}: {
  title: string;
  right?: ReactNode;
  onReset?: (() => void) | undefined;
  resetLabel?: string;
}) {
  const theme = useEditorTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: 26,
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
        {title}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {onReset ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={resetLabel ?? `Reset ${title}`}
            onPress={onReset}
          >
            <Text
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: 11,
                textDecorationLine: "underline",
              }}
            >
              Reset
            </Text>
          </Pressable>
        ) : null}
        {right}
      </View>
    </View>
  );
}

/** The clip's level over time with its fades: a bar chart of the envelope. */
export function FadeStrip({
  duration,
  fadeIn,
  fadeOut,
}: {
  duration: number;
  fadeIn: number;
  fadeOut: number;
}) {
  const theme = useEditorTheme();
  const bars = envelopeBars({ duration, fadeIn, fadeOut, count: 40 });
  return (
    <View
      accessibilityLabel={`Fade envelope, in ${fadeIn.toFixed(2)} seconds, out ${fadeOut.toFixed(2)} seconds`}
      pointerEvents="none"
      style={{
        height: 34,
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 1,
        padding: 3,
        borderRadius: 6,
        backgroundColor: theme.colors.surface2,
      }}
    >
      {withPositionIds(bars, "level").map(({ id, value: level }) => (
        <View
          key={id}
          style={{
            flex: 1,
            height: `${Math.max(4, Math.round(level * 100))}%` as `${number}%`,
            backgroundColor: theme.colors.accent,
            opacity: 0.35 + level * 0.65,
            borderRadius: 1,
          }}
        />
      ))}
    </View>
  );
}
