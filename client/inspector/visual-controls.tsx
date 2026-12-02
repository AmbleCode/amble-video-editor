import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PanResponder, Pressable, Text, TextInput, View } from "react-native";
import type { EditorOperation } from "../../shared/editor";
import type { EditorApi, EditorStore } from "../state";
import { editorTokens, useEditorTheme } from "../theme";
import { useTouch } from "../touch";

// Controls shared by the Transform, Color and Effects tabs and the Effects tool.
// Stream C1 owns this file. Every control applies ONE operation when the user lets go
// (slider release, Enter or blur in a number field, a button press), so a drag is a
// single undo step. Values are shown live while dragging.

export type Range = readonly [number, number];

export function clamp(value: number, range: Range): number {
  return Math.min(range[1], Math.max(range[0], value));
}

/** Rounds to a sensible number of decimals for display and storage. */
export function tidy(value: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

// ---------------------------------------------------------------------------------
// Sending operations without racing the in-flight one

interface CommitQueue {
  items: EditorOperation[];
  running: boolean;
}
const queues = new WeakMap<EditorStore, CommitQueue>();

function drain(ref: { current: EditorApi }, queue: CommitQueue): void {
  if (queue.running) return;
  queue.running = true;
  const step = (): void => {
    const api = ref.current;
    if (api.store.get().busy) {
      // Wait for the running edit, then give the project query a moment to refresh so the
      // next edit carries the new revision.
      const stop = api.store.subscribe(() => {
        if (api.store.get().busy) return;
        stop();
        setTimeout(step, 80);
      });
      return;
    }
    const next = queue.items.shift();
    if (!next) {
      queue.running = false;
      return;
    }
    api.apply(next);
    setTimeout(step, 0);
  };
  step();
}

/** `commit(operation)` queues one edit; edits are sent in order, one at a time. */
export function useCommit(api: EditorApi): (operation: EditorOperation) => void {
  const latest = useRef(api);
  latest.current = api;
  return useCallback((operation) => {
    const store = latest.current.store;
    let queue = queues.get(store);
    if (!queue) {
      queue = { items: [], running: false };
      queues.set(store, queue);
    }
    queue.items.push(operation);
    drain(latest, queue);
  }, []);
}

// ---------------------------------------------------------------------------------
// Layout pieces

export function Group({
  title,
  children,
  onReset,
  resetLabel,
}: {
  title: string;
  children: ReactNode;
  onReset?: () => void;
  resetLabel?: string;
}) {
  const theme = useEditorTheme();
  return (
    <View
      accessibilityLabel={`${title} controls`}
      style={{
        backgroundColor: editorTokens(theme).bg2,
        borderRadius: 10,
        padding: 12,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: 12,
            fontWeight: "600",
            letterSpacing: -0.1,
          }}
        >
          {title}
        </Text>
        {onReset ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={resetLabel ?? `Reset ${title}`}
            onPress={onReset}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 6,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Reset</Text>
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  );
}

export function Note({ children }: { children: ReactNode }) {
  const theme = useEditorTheme();
  return <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{children}</Text>;
}

export function Chip({
  label,
  selected,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  selected?: boolean;
  onPress(): void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 7,
        backgroundColor: selected ? editorTokens(theme).accentSoft : editorTokens(theme).bg3,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        style={{
          color: selected ? theme.colors.accent : theme.colors.foreground,
          fontSize: 11,
          fontWeight: selected ? "600" : "400",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{children}</View>;
}

export function Toggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange(value: boolean): void;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
      style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
    >
      <View
        style={{
          width: 34,
          height: 20,
          borderRadius: 10,
          backgroundColor: value ? theme.colors.accent : theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          justifyContent: "center",
        }}
      >
        <View
          style={{
            width: 14,
            height: 14,
            borderRadius: 7,
            marginLeft: value ? 17 : 2,
            backgroundColor: value ? theme.colors.accentForeground : theme.colors.foregroundMuted,
          }}
        />
      </View>
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------------
// Number field

/** A number field that commits on Enter or blur. `scale` converts the stored value to what is shown. */
export function NumberInput({
  label,
  value,
  range,
  scale = 1,
  decimals = 2,
  onCommit,
  width = 64,
}: {
  label: string;
  value: number;
  range: Range;
  scale?: number;
  decimals?: number;
  onCommit(value: number): void;
  width?: number;
}) {
  const theme = useEditorTheme();
  const shown = String(tidy(value * scale, decimals));
  const [text, setText] = useState(shown);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(shown);
  }, [shown]);
  const submit = () => {
    editing.current = false;
    const parsed = Number(text.trim());
    if (text.trim() === "" || !Number.isFinite(parsed)) {
      setText(shown);
      return;
    }
    const next = clamp(parsed / scale, range);
    setText(String(tidy(next * scale, decimals)));
    if (Math.abs(next - value) > 1e-9) onCommit(tidy(next, 4));
  };
  return (
    <TextInput
      accessibilityLabel={`${label} value`}
      value={text}
      onFocus={() => {
        editing.current = true;
      }}
      onChangeText={setText}
      onBlur={submit}
      onSubmitEditing={submit}
      keyboardType="numeric"
      style={{
        width,
        color: theme.colors.foreground,
        paddingHorizontal: 6,
        paddingVertical: 4,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 6,
        fontSize: 11,
        textAlign: "right",
        backgroundColor: theme.colors.surface1,
      }}
    />
  );
}

// ---------------------------------------------------------------------------------
// Slider

/**
 * Slider with a number field. The thumb follows the pointer while dragging; one commit
 * is sent on release. `scale` converts the stored value for display (for example 100 to
 * show a 0..1 value as a percentage). The slider track spans `sliderRange`, which can be
 * narrower than `range` (the number field accepts the whole range).
 */
export function SliderRow({
  label,
  value,
  range,
  sliderRange,
  neutral,
  scale = 1,
  decimals = 2,
  unit,
  onCommit,
}: {
  label: string;
  value: number;
  range: Range;
  sliderRange?: Range;
  neutral?: number;
  scale?: number;
  decimals?: number;
  unit?: string;
  onCommit(value: number): void;
}) {
  const theme = useEditorTheme();
  const touch = useTouch();
  const track = sliderRange ?? range;
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const live = useRef({ width: 0, value, track, onCommit, range });
  live.current = { width, value, track, onCommit, range };
  const startX = useRef(0);
  const startValue = useRef(0);
  const current = drag ?? value;
  const fraction = (clamp(current, track) - track[0]) / (track[1] - track[0] || 1);

  const pan = useMemo(() => {
    const valueAt = (x: number) => {
      const { width: w, track: t, range: r } = live.current;
      const ratio = Math.min(1, Math.max(0, w > 0 ? x / w : 0));
      return clamp(tidy(t[0] + ratio * (t[1] - t[0]), 4), r);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        startX.current = event.nativeEvent.locationX;
        const next = valueAt(startX.current);
        startValue.current = next;
        setDrag(next);
      },
      onPanResponderMove: (_event, gesture) => {
        const next = valueAt(startX.current + gesture.dx);
        startValue.current = next;
        setDrag(next);
      },
      onPanResponderRelease: () => {
        const next = startValue.current;
        setDrag(null);
        if (Math.abs(next - live.current.value) > 1e-9) live.current.onCommit(next);
      },
      onPanResponderTerminate: () => setDrag(null),
    });
  }, []);

  const step = (direction: 1 | -1, big: boolean) => {
    const span = track[1] - track[0];
    const next = clamp(tidy(value + direction * span * (big ? 0.1 : 0.01), 4), range);
    if (next !== value) onCommit(next);
  };
  const keyHandlers = {
    onKeyDown: (event: {
      key?: string;
      shiftKey?: boolean;
      preventDefault?(): void;
      nativeEvent?: { key?: string };
    }) => {
      const key = event.key ?? event.nativeEvent?.key;
      if (key === "ArrowRight" || key === "ArrowUp") step(1, !!event.shiftKey);
      else if (key === "ArrowLeft" || key === "ArrowDown") step(-1, !!event.shiftKey);
      else return;
      event.preventDefault?.();
    },
  };
  const neutralFraction =
    neutral === undefined ? null : (clamp(neutral, track) - track[0]) / (track[1] - track[0] || 1);

  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <NumberInput
            label={label}
            value={current}
            range={range}
            scale={scale}
            decimals={decimals}
            onCommit={onCommit}
          />
          {unit ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>{unit}</Text>
          ) : null}
        </View>
      </View>
      <View
        accessible
        focusable
        accessibilityRole="adjustable"
        accessibilityLabel={`${label} slider`}
        accessibilityValue={{ min: track[0], max: track[1], now: current }}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        {...(keyHandlers as object)}
        {...pan.panHandlers}
        style={[
          { height: touch ? 36 : 22, justifyContent: "center" },
          { touchAction: "pan-y" } as object,
        ]}
      >
        <View
          pointerEvents="none"
          style={{
            height: 4,
            borderRadius: 2,
            backgroundColor: theme.colors.surface2,
            overflow: "visible",
          }}
        >
          <View
            style={{
              position: "absolute",
              left: 0,
              width: `${fraction * 100}%`,
              top: 0,
              bottom: 0,
              borderRadius: 2,
              backgroundColor: theme.colors.accent,
            }}
          />
          {neutralFraction !== null ? (
            <View
              style={{
                position: "absolute",
                left: `${neutralFraction * 100}%`,
                top: -3,
                width: 1,
                height: 10,
                backgroundColor: theme.colors.foregroundMuted,
              }}
            />
          ) : null}
          <View
            style={{
              position: "absolute",
              left: `${fraction * 100}%`,
              top: -5,
              width: 14,
              height: 14,
              marginLeft: -7,
              borderRadius: 7,
              backgroundColor: theme.colors.foreground,
              borderWidth: 2,
              borderColor: theme.colors.accent,
            }}
          />
        </View>
      </View>
    </View>
  );
}
