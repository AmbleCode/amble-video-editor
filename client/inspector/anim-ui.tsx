import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  browserWindow,
  elementRect,
  listenTo,
  readPointer,
  type DomCanvas,
  type DomCanvasContext,
  type DomPointer,
} from "../dom";
import { useEditorTheme } from "../theme";

// Small controls shared by the Animate and Speed tabs and the Transitions tool (stream C2).

export function Chip({
  label,
  active,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  active?: boolean;
  onPress(): void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: active ? theme.colors.accent : theme.colors.border,
        backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          color: active ? theme.colors.accentForeground : theme.colors.foreground,
          fontWeight: active ? "600" : "400",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function formatNumber(value: number, precision: number): string {
  if (!Number.isFinite(value)) return "";
  const text = value.toFixed(precision);
  return precision > 0 ? text.replace(/\.?0+$/, "") || "0" : text;
}

/**
 * A number the user types. It commits on blur or Enter (clamped to min..max) and snaps back
 * to the stored value when the text is not a number, so half-typed input never reaches an
 * operation.
 */
export function NumberInput({
  label,
  value,
  onCommit,
  min,
  max,
  precision = 2,
  disabled,
  accessibilityLabel,
  inline,
  width,
}: {
  label?: string;
  value: number;
  onCommit(value: number): void;
  min: number;
  max: number;
  precision?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
  inline?: boolean;
  width?: number;
}) {
  const theme = useEditorTheme();
  const [text, setText] = useState(() => formatNumber(value, precision));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(formatNumber(value, precision));
  }, [value, precision, editing]);
  const commit = () => {
    setEditing(false);
    const parsed = Number(text.trim());
    if (text.trim() === "" || !Number.isFinite(parsed)) {
      setText(formatNumber(value, precision));
      return;
    }
    const next = Math.max(min, Math.min(max, parsed));
    setText(formatNumber(next, precision));
    if (Math.abs(next - value) > 1e-9) onCommit(next);
  };
  const input = (
    <TextInput
      accessibilityLabel={accessibilityLabel ?? label}
      editable={!disabled}
      value={text}
      onFocus={() => setEditing(true)}
      onChangeText={setText}
      onBlur={commit}
      onSubmitEditing={commit}
      keyboardType="numeric"
      style={{
        color: theme.colors.foreground,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 7,
        fontSize: 12,
        backgroundColor: theme.colors.surface0,
        opacity: disabled ? 0.5 : 1,
        minWidth: 0,
        width: width ?? (inline ? 64 : undefined),
      }}
    />
  );
  if (!label) return input;
  return (
    <View style={inline ? { flexDirection: "row", alignItems: "center", gap: 6 } : { gap: 3 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
      {input}
    </View>
  );
}

export interface CanvasPoint {
  x: number;
  y: number;
}

/**
 * A small drawing surface: a View hosting a real canvas, created through client/dom.ts.
 * `draw` runs again whenever its identity changes, so memoise it with the data it reads.
 * `onPointerDown` reports pointer positions in canvas pixels.
 */
export function DomCanvasView({
  width,
  height,
  label,
  draw,
  onPointerDown,
}: {
  width: number;
  height: number;
  label: string;
  draw(ctx: DomCanvasContext, width: number, height: number): void;
  onPointerDown?(point: CanvasPoint, pointer: DomPointer): void;
}) {
  const [host, setHost] = useState<{ appendChild(child: unknown): void } | null>(null);
  const [canvas, setCanvas] = useState<DomCanvas | null>(null);
  const pointerRef = useRef(onPointerDown);
  pointerRef.current = onPointerDown;
  const hostRef = useCallback(
    (node: unknown) => setHost(node as { appendChild(child: unknown): void } | null),
    [],
  );
  useEffect(() => {
    const browser = browserWindow();
    if (!browser || !host) return;
    const created = browser.document.createElement("canvas");
    const ratio = Math.max(
      1,
      Math.min(2, (browser as unknown as { devicePixelRatio?: number }).devicePixelRatio ?? 1),
    );
    created.width = Math.round(width * ratio);
    created.height = Math.round(height * ratio);
    created.style.width = `${width}px`;
    created.style.height = `${height}px`;
    created.style.display = "block";
    created.style.touchAction = "none";
    host.appendChild(created);
    const off = listenTo(created, "pointerdown", (event: never) => {
      const pointer = readPointer(event);
      const rect = elementRect(created);
      if (!pointer || !rect || !pointerRef.current) return;
      pointerRef.current(
        { x: pointer.clientX - rect.left, y: pointer.clientY - rect.top },
        pointer,
      );
    });
    setCanvas(created);
    return () => {
      off();
      created.remove();
      setCanvas(null);
    };
  }, [host, width, height]);
  useEffect(() => {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const ratio = canvas.width / width;
    ctx.save();
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw(ctx, width, height);
    ctx.restore();
  }, [canvas, draw, width, height]);
  return (
    <View
      ref={hostRef as never}
      accessibilityLabel={label}
      style={{ width, height, overflow: "hidden", borderRadius: 6 }}
    />
  );
}
