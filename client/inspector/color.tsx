import { useMemo, useRef, useState } from "react";
import { PanResponder, Text, View } from "react-native";
import {
  LUT_IMPORT_MAX_CHARS,
  BUILTIN_LUTS,
  curveTable,
  importCube,
  isIdentityCurve,
  type CurvePoint,
} from "../../shared/color-math";
import {
  COLOR_RANGES,
  CURVE_CHANNELS,
  HSL_BANDS,
  MAX_CURVE_POINTS,
  resolveColor,
  type ClipColor,
  type CurveChannel,
} from "../../shared/features/color";
import { browserWindow } from "../dom";
import { ScopesGroup } from "../scopes/view";
import { errorCode, friendlyError } from "../format";
import { pickFile } from "../media";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import type { InspectorTabProps } from "./types";
import { Chip, ChipRow, Group, Note, SliderRow, useCommit } from "./visual-controls";

const CURVE_SIZE = 168;
const CURVE_LABELS: Record<CurveChannel, string> = {
  master: "Master",
  r: "Red",
  g: "Green",
  b: "Blue",
};
const IDENTITY: CurvePoint[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
];

const sortPoints = (points: CurvePoint[]): CurvePoint[] => [...points].sort((a, b) => a.x - b.x);
const round = (value: number): number => Math.round(value * 1000) / 1000;

/** Editable curve: tap empty space to add a point, drag a point to move it. */
function CurveEditor({
  channel,
  points,
  onCommit,
}: {
  channel: CurveChannel;
  points: CurvePoint[];
  onCommit(points: CurvePoint[] | null): void;
}) {
  const theme = useEditorTheme();
  const [live, setLive] = useState<CurvePoint[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const state = useRef({
    points,
    onCommit,
    drag: -1,
    working: points,
    startX: 0,
    startY: 0,
    startPoint: points[0]!,
  });
  state.current.points = points;
  state.current.onCommit = onCommit;
  const shown = live ?? points;

  const pan = useMemo(() => {
    const toPoint = (x: number, y: number): CurvePoint => ({
      x: Math.min(1, Math.max(0, x / CURVE_SIZE)),
      y: Math.min(1, Math.max(0, 1 - y / CURVE_SIZE)),
    });
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        const { locationX: px, locationY: py } = event.nativeEvent;
        const current = state.current;
        let nearest = -1;
        let best = 14;
        current.points.forEach((point, index) => {
          const distance = Math.hypot(point.x * CURVE_SIZE - px, (1 - point.y) * CURVE_SIZE - py);
          if (distance < best) {
            best = distance;
            nearest = index;
          }
        });
        let working = current.points;
        if (nearest === -1) {
          if (working.length >= MAX_CURVE_POINTS) return;
          const added = toPoint(px, py);
          working = sortPoints([...working, added]);
          nearest = working.indexOf(added);
        }
        current.drag = nearest;
        current.working = working;
        current.startX = px;
        current.startY = py;
        current.startPoint = working[nearest]!;
        setSelected(nearest);
        setLive(working);
      },
      onPanResponderMove: (_event, gesture) => {
        const current = state.current;
        if (current.drag < 0) return;
        const base = current.startPoint;
        const target = toPoint(
          base.x * CURVE_SIZE + gesture.dx,
          (1 - base.y) * CURVE_SIZE + gesture.dy,
        );
        const next = [...current.working];
        const before = next[current.drag - 1];
        const after = next[current.drag + 1];
        const minX = before ? before.x + 0.01 : 0;
        const maxX = after ? after.x - 0.01 : 1;
        next[current.drag] = { x: Math.min(maxX, Math.max(minX, target.x)), y: target.y };
        current.working = next;
        setLive(next);
      },
      onPanResponderRelease: () => {
        const current = state.current;
        if (current.drag < 0) return;
        current.drag = -1;
        const result = current.working.map((point) => ({ x: round(point.x), y: round(point.y) }));
        setLive(null);
        current.onCommit(isIdentityCurve(result) ? null : result);
      },
      onPanResponderTerminate: () => {
        state.current.drag = -1;
        setLive(null);
      },
    });
  }, []);

  const table = useMemo(() => curveTable(shown), [shown]);
  const dots = useMemo(
    () => Array.from({ length: 56 }, (_, index) => Math.round((index / 55) * 255)),
    [],
  );
  return (
    <View style={{ gap: 6 }}>
      <View
        accessible
        accessibilityLabel={`${CURVE_LABELS[channel]} curve editor`}
        {...pan.panHandlers}
        style={{
          width: CURVE_SIZE,
          height: CURVE_SIZE,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 6,
          alignSelf: "center",
          ...({ touchAction: "none" } as object),
        }}
      >
        <View pointerEvents="none" style={{ position: "absolute", inset: 0 } as object}>
          {[0.25, 0.5, 0.75].map((position) => (
            <View
              key={`v${position}`}
              style={{
                position: "absolute",
                left: position * CURVE_SIZE,
                top: 0,
                bottom: 0,
                width: 1,
                backgroundColor: theme.colors.border,
                opacity: 0.6,
              }}
            />
          ))}
          {[0.25, 0.5, 0.75].map((position) => (
            <View
              key={`h${position}`}
              style={{
                position: "absolute",
                top: position * CURVE_SIZE,
                left: 0,
                right: 0,
                height: 1,
                backgroundColor: theme.colors.border,
                opacity: 0.6,
              }}
            />
          ))}
          {dots.map((index) => (
            <View
              key={index}
              style={{
                position: "absolute",
                left: (index / 255) * CURVE_SIZE - 1,
                top: (1 - table[index]! / 255) * CURVE_SIZE - 1,
                width: 3,
                height: 3,
                borderRadius: 2,
                backgroundColor:
                  channel === "r"
                    ? "#e5584d"
                    : channel === "g"
                      ? "#4caf6a"
                      : channel === "b"
                        ? "#4f8ef0"
                        : theme.colors.foreground,
              }}
            />
          ))}
          {shown.map((point, position) => (
            <View
              key={`${point.x}-${point.y}`}
              style={{
                position: "absolute",
                left: point.x * CURVE_SIZE - 5,
                top: (1 - point.y) * CURVE_SIZE - 5,
                width: 10,
                height: 10,
                borderRadius: 5,
                backgroundColor:
                  selected === position ? theme.colors.accent : theme.colors.surface0,
                borderWidth: 2,
                borderColor: theme.colors.accent,
              }}
            />
          ))}
        </View>
      </View>
      <ChipRow>
        <Chip
          label="Remove point"
          disabled={selected === null || points.length <= 2 || selected >= points.length}
          onPress={() => {
            if (selected === null) return;
            const next = points.filter((_, index) => index !== selected);
            setSelected(null);
            onCommit(isIdentityCurve(next) ? null : next);
          }}
        />
        <Chip label="Reset curve" onPress={() => onCommit(null)} />
      </ChipRow>
    </View>
  );
}

const WHEELS = [
  { key: "lift", title: "Lift", range: COLOR_RANGES.lift, neutral: 0 },
  { key: "gamma", title: "Gamma", range: COLOR_RANGES.gamma, neutral: 1 },
  { key: "gain", title: "Gain", range: COLOR_RANGES.gain, neutral: 1 },
] as const;

/** Temperature, tint, exposure, tone, wheels, curves, HSL bands and LUTs. */
export function ColorTab({ api, clip }: InspectorTabProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const commit = useCommit(api);
  const [channel, setChannel] = useState<CurveChannel>("master");
  const [band, setBand] = useState<(typeof HSL_BANDS)[number]>("red");
  const [message, setMessage] = useState<string | null>(null);
  if (!clip) return <Text style={styles.muted}>Select a clip on the timeline.</Text>;
  const id = clip.id;
  const color = resolveColor(clip);
  const send = (patch: Record<string, unknown>) =>
    commit({ type: "set_clip_color", clipId: id, color: patch as never });

  const hslEntry = color.hsl?.find((entry) => entry.band === band) ?? {
    band,
    hue: 0,
    saturation: 0,
    luminance: 0,
  };
  const sendHsl = (patch: Partial<typeof hslEntry>) => {
    const others = (color.hsl ?? []).filter((entry) => entry.band !== band);
    send({ hsl: [...others, { ...hslEntry, ...patch }] });
  };
  const importLut = async () => {
    const browser = browserWindow();
    if (!browser) return;
    setMessage(null);
    try {
      const file = await pickFile(browser, ".cube,text/plain");
      if (!file) return;
      if (file.size > LUT_IMPORT_MAX_CHARS) throw new Error("VIDEO_EDITOR_LUT_TOO_LARGE");
      const text = new TextDecoder().decode(await file.arrayBuffer());
      const imported = importCube(text);
      const name =
        (imported.name ?? file.name.replace(/\.cube$/i, "")).slice(0, 80) || "Imported LUT";
      send({
        lut: {
          id: `imported-${Date.now().toString(36)}`,
          intensity: 1,
          name,
          size: imported.size,
          data: imported.data,
        },
      });
      setMessage(`Imported ${name}.`);
    } catch (failure) {
      setMessage(friendlyError(errorCode(failure)));
    }
  };
  const lut = color.lut;
  const curvePoints = color.curves?.[channel] ?? IDENTITY;

  return (
    <View style={{ gap: 10 }}>
      <Group
        title="Basic"
        onReset={() => commit({ type: "reset_clip_color", clipId: id })}
        resetLabel="Reset colour"
      >
        <SliderRow
          label="Temperature"
          value={color.temperature}
          range={COLOR_RANGES.temperature}
          neutral={0}
          onCommit={(temperature) => send({ temperature })}
        />
        <SliderRow
          label="Tint"
          value={color.tint}
          range={COLOR_RANGES.tint}
          neutral={0}
          onCommit={(tint) => send({ tint })}
        />
        <SliderRow
          label="Exposure"
          value={color.exposure}
          range={COLOR_RANGES.exposure}
          neutral={0}
          unit="stops"
          onCommit={(exposure) => send({ exposure })}
        />
        <SliderRow
          label="Highlights"
          value={color.highlights}
          range={COLOR_RANGES.highlights}
          neutral={0}
          onCommit={(highlights) => send({ highlights })}
        />
        <SliderRow
          label="Shadows"
          value={color.shadows}
          range={COLOR_RANGES.shadows}
          neutral={0}
          onCommit={(shadows) => send({ shadows })}
        />
      </Group>

      {WHEELS.map((wheel) => {
        const values = color[wheel.key as "lift" | "gamma" | "gain"];
        return (
          <Group
            key={wheel.key}
            title={wheel.title}
            onReset={() =>
              send({ [wheel.key]: { r: wheel.neutral, g: wheel.neutral, b: wheel.neutral } })
            }
            resetLabel={`Reset ${wheel.title.toLowerCase()}`}
          >
            {(["r", "g", "b"] as const).map((channelKey) => (
              <SliderRow
                key={channelKey}
                label={`${wheel.title} ${channelKey === "r" ? "red" : channelKey === "g" ? "green" : "blue"}`}
                value={values[channelKey]}
                range={wheel.range}
                neutral={wheel.neutral}
                onCommit={(value) => send({ [wheel.key]: { [channelKey]: value } })}
              />
            ))}
          </Group>
        );
      })}

      <Group title="Curves">
        <ChipRow>
          {CURVE_CHANNELS.map((name) => (
            <Chip
              key={name}
              label={CURVE_LABELS[name]}
              accessibilityLabel={`${CURVE_LABELS[name]} curve`}
              selected={channel === name}
              onPress={() => setChannel(name)}
            />
          ))}
        </ChipRow>
        <CurveEditor
          key={channel}
          channel={channel}
          points={curvePoints}
          onCommit={(points) => send({ curves: { [channel]: points } })}
        />
        <Note>Tap empty space to add a point (up to {MAX_CURVE_POINTS}), drag to move it.</Note>
      </Group>

      <Group title="HSL" onReset={() => send({ hsl: [] })} resetLabel="Reset HSL">
        <ChipRow>
          {HSL_BANDS.map((name) => (
            <Chip
              key={name}
              label={name[0]!.toUpperCase() + name.slice(1)}
              accessibilityLabel={`HSL band ${name}`}
              selected={band === name}
              onPress={() => setBand(name)}
            />
          ))}
        </ChipRow>
        <SliderRow
          label="Band hue"
          value={hslEntry.hue}
          range={COLOR_RANGES.hslAdjust}
          neutral={0}
          onCommit={(hue) => sendHsl({ hue })}
        />
        <SliderRow
          label="Band saturation"
          value={hslEntry.saturation}
          range={COLOR_RANGES.hslAdjust}
          neutral={0}
          onCommit={(saturation) => sendHsl({ saturation })}
        />
        <SliderRow
          label="Band luminance"
          value={hslEntry.luminance}
          range={COLOR_RANGES.hslAdjust}
          neutral={0}
          onCommit={(luminance) => sendHsl({ luminance })}
        />
      </Group>

      <ScopesGroup />

      <Group title="LUT" onReset={() => send({ lut: null })} resetLabel="Remove LUT">
        <ChipRow>
          {BUILTIN_LUTS.map((entry) => (
            <Chip
              key={entry.id}
              label={entry.name}
              accessibilityLabel={`LUT ${entry.name}`}
              selected={lut?.id === entry.id}
              onPress={() => send({ lut: { id: entry.id, intensity: lut?.intensity ?? 1 } })}
            />
          ))}
        </ChipRow>
        {lut?.data ? <Note>Imported LUT: {lut.name ?? lut.id}</Note> : null}
        {lut ? (
          <SliderRow
            label="LUT intensity"
            value={lut.intensity}
            range={COLOR_RANGES.lutIntensity}
            scale={100}
            decimals={0}
            unit="%"
            onCommit={(intensity) =>
              send({ lut: { ...(lut as NonNullable<ClipColor["lut"]>), intensity } })
            }
          />
        ) : null}
        <Action label="Import .cube LUT" onPress={() => void importLut()} />
        {message ? <Note>{message}</Note> : null}
      </Group>
    </View>
  );
}
