import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { VideoClip } from "../../shared/editor";
import { easingLabel } from "../../shared/features/easing";
import {
  ANIMATABLE_PROPERTIES,
  EASINGS,
  KEYFRAME_STEPS_RANGE,
  animatableProperty,
  animatedPropertyValue,
  keyframeIndexAt,
  type AnimatableProperty,
  type Easing,
  type Keyframe,
} from "../../shared/features/keyframes";
import { browserWindow, trackPointerDrag } from "../dom";
import { useEditorState } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Chip, DomCanvasView, NumberInput, type CanvasPoint } from "./anim-ui";
import { TransitionEdges } from "./animate-transitions";
import {
  curveBox,
  drawEasingCurve,
  drawValueCurve,
  hitKeyframe,
  xToTime,
  yToValue,
  type CurveColors,
  type ValueWindow,
} from "./curve";
import type { InspectorTabProps } from "./types";

const ANIMATED = "Animated";
const round3 = (value: number) => Math.round(value * 1000) / 1000;
const CURVE_WIDTH = 268;
const CURVE_HEIGHT = 120;

function groupsFor(clip: VideoClip): string[] {
  const names = new Set<string>();
  for (const property of ANIMATABLE_PROPERTIES) {
    if (property.mediaOnly && clip.kind !== "media") continue;
    names.add(property.group);
  }
  return [ANIMATED, ...names];
}

function propertiesIn(clip: VideoClip, group: string): AnimatableProperty[] {
  return ANIMATABLE_PROPERTIES.filter((property) => {
    if (property.mediaOnly && clip.kind !== "media") return false;
    return group === ANIMATED
      ? (clip.keyframes?.[property.path]?.length ?? 0) > 0
      : property.group === group;
  });
}

interface DragState {
  index: number;
  t: number;
  value: number;
}

export function AnimateTab({ api, clip, busy }: InspectorTabProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  const [group, setGroup] = useState<string>(ANIMATED);
  const [focus, setFocus] = useState<string | null>(null);
  const [selectedT, setSelectedT] = useState<number | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const windowRef = useRef<ValueWindow | null>(null);
  const clipId = clip?.id ?? null;

  useEffect(() => {
    setFocus(null);
    setSelectedT(null);
    setDrag(null);
    setGroup(clip && Object.keys(clip.keyframes ?? {}).length > 0 ? ANIMATED : "Transform");
    // Only a different clip resets the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId]);

  const colors = useMemo<CurveColors>(
    () => ({
      background: theme.colors.surface0,
      grid: theme.colors.border,
      line: theme.colors.accent,
      point: theme.colors.foreground,
      pointSelected: theme.colors.statusWarning,
      playhead: theme.colors.foregroundMuted,
      text: theme.colors.foregroundMuted,
    }),
    [theme],
  );

  const focusProperty = clip && focus ? animatableProperty(focus) : undefined;
  const focusFrames: Keyframe[] = useMemo(
    () => (clip && focus ? [...(clip.keyframes?.[focus] ?? [])] : []),
    [clip, focus],
  );
  const selectedIndex = selectedT === null ? -1 : keyframeIndexAt(focusFrames, selectedT);
  const selected = selectedIndex >= 0 ? focusFrames[selectedIndex]! : null;
  const clipDuration = clip?.duration ?? 0;
  const playheadT = clip ? playhead - clip.start : 0;
  const insideClip = !!clip && playheadT >= -0.001 && playheadT <= clip.duration + 0.001;
  const clipT = clip ? round3(Math.max(0, Math.min(clip.duration, playheadT))) : 0;

  const drawCurve = useCallback(
    (ctx: Parameters<typeof drawValueCurve>[0], width: number, height: number) => {
      if (!focusProperty || focusFrames.length === 0) {
        ctx.fillStyle = colors.background;
        ctx.fillRect(0, 0, width, height);
        return;
      }
      windowRef.current = drawValueCurve(ctx, {
        width,
        height,
        frames: focusFrames,
        property: focusProperty,
        duration: clipDuration,
        playheadT: insideClip ? playheadT : null,
        selected: selectedIndex,
        colors,
        drag,
      });
    },
    [clipDuration, colors, drag, focusFrames, focusProperty, insideClip, playheadT, selectedIndex],
  );

  const drawEasing = useCallback(
    (ctx: Parameters<typeof drawEasingCurve>[0], width: number, height: number) => {
      drawEasingCurve(ctx, {
        width,
        height,
        easing: selected?.easing ?? "linear",
        bezier: selected?.bezier,
        steps: selected?.steps,
        colors,
      });
    },
    [colors, selected],
  );

  if (!clip) return <Text style={styles.muted}>Select a clip on the timeline.</Text>;

  const applySet = (path: string, t: number, value: number, extra: Partial<Keyframe> = {}) =>
    api.apply({
      type: "set_keyframe",
      clipId: clip.id,
      property: path,
      t,
      value,
      ...(extra.easing ? { easing: extra.easing as Easing } : {}),
      ...(extra.bezier ? { bezier: extra.bezier } : {}),
      ...(extra.steps !== undefined ? { steps: extra.steps } : {}),
    });

  const toggleKeyframe = (property: AnimatableProperty) => {
    const frames = clip.keyframes?.[property.path] ?? [];
    const at = keyframeIndexAt(frames, clipT);
    setFocus(property.path);
    if (at >= 0) {
      api.apply({
        type: "remove_keyframe",
        clipId: clip.id,
        property: property.path,
        t: frames[at]!.t,
      });
      setSelectedT(null);
    } else {
      applySet(property.path, clipT, round3(animatedPropertyValue(clip, property.path, clipT)));
      setSelectedT(clipT);
    }
  };

  const jump = (property: AnimatableProperty, direction: -1 | 1) => {
    const frames = clip.keyframes?.[property.path] ?? [];
    const target =
      direction < 0
        ? [...frames].toReversed().find((frame) => frame.t < clipT - 0.002)
        : frames.find((frame) => frame.t > clipT + 0.002);
    if (!target) return;
    setFocus(property.path);
    setSelectedT(target.t);
    api.seek(clip.start + target.t);
  };

  const onCurvePointer = (
    point: CanvasPoint,
    pointer: { pointerId: number; clientX: number; clientY: number },
  ) => {
    const window = windowRef.current;
    if (!focusProperty || !window || focusFrames.length === 0) return;
    const box = curveBox(CURVE_WIDTH, CURVE_HEIGHT);
    const hit = hitKeyframe(focusFrames, box, window, clipDuration, point.x, point.y);
    if (hit < 0) return;
    const frame = focusFrames[hit]!;
    setSelectedT(frame.t);
    const browser = browserWindow();
    if (!browser) return;
    const range = focusProperty.range;
    const path = focusProperty.path;
    trackPointerDrag(browser, pointer, {
      onMove(next) {
        const x = point.x + (next.clientX - pointer.clientX);
        const y = point.y + (next.clientY - pointer.clientY);
        const t = round3(xToTime(box, clipDuration, x));
        const value = Math.max(range[0], Math.min(range[1], round3(yToValue(box, window, y))));
        const state = { index: hit, t, value };
        dragRef.current = state;
        setDrag(state);
      },
      onEnd(_pointer, cancelled) {
        const finished = dragRef.current;
        dragRef.current = null;
        setDrag(null);
        if (cancelled || !finished) return;
        if (Math.abs(finished.t - frame.t) < 0.0005 && finished.value === frame.value) return;
        setSelectedT(finished.t);
        api.apply({
          type: "move_keyframe",
          clipId: clip.id,
          property: path,
          from: frame.t,
          to: finished.t,
          value: finished.value,
        });
      },
    });
  };

  const rows = propertiesIn(clip, group);

  return (
    <View style={{ gap: 12 }}>
      <View style={styles.section}>
        <Text style={styles.text}>Keyframes</Text>
        <Text style={styles.subtitle}>
          {insideClip
            ? `Playhead is ${clipT.toFixed(2)}s into this clip. The diamond adds or removes a keyframe there.`
            : "Move the playhead onto this clip to add keyframes. New keyframes use the nearest clip edge."}
        </Text>
        <View style={styles.wrap}>
          {groupsFor(clip).map((name) => (
            <Chip
              key={name}
              label={name}
              accessibilityLabel={`${name} properties`}
              active={group === name}
              onPress={() => setGroup(name)}
            />
          ))}
        </View>
        {rows.length === 0 ? (
          <Text style={styles.subtitle}>
            {group === ANIMATED
              ? "Nothing is animated yet. Pick a group and press a diamond."
              : "No animatable properties here."}
          </Text>
        ) : null}
        {rows.map((property) => {
          const frames = clip.keyframes?.[property.path] ?? [];
          const animated = frames.length > 0;
          const here = keyframeIndexAt(frames, clipT) >= 0;
          const value = animatedPropertyValue(clip, property.path, clipT);
          const focused = focus === property.path;
          return (
            <View
              key={property.path}
              style={[
                styles.row,
                {
                  paddingVertical: 3,
                  paddingHorizontal: 4,
                  borderRadius: 7,
                  backgroundColor: focused ? theme.colors.surface2 : "transparent",
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${here ? "Remove" : "Add"} keyframe ${property.label}`}
                accessibilityState={{ selected: here, disabled: busy }}
                disabled={busy}
                onPress={() => toggleKeyframe(property)}
                style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center" }}
              >
                <Text
                  style={{
                    fontSize: 16,
                    color: animated ? theme.colors.accent : theme.colors.foregroundMuted,
                  }}
                >
                  {here ? "◆" : "◇"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Show ${property.label} curve`}
                onPress={() => {
                  setFocus(property.path);
                  setSelectedT(null);
                }}
                style={{ flex: 1, minWidth: 0 }}
              >
                <Text numberOfLines={1} style={[styles.text, { fontSize: 12 }]}>
                  {property.label}
                </Text>
                <Text style={styles.subtitle}>
                  {animated
                    ? `${frames.length} keyframe${frames.length === 1 ? "" : "s"}`
                    : "static"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Previous keyframe ${property.label}`}
                disabled={!animated}
                onPress={() => jump(property, -1)}
                style={{ opacity: animated ? 1 : 0.3, padding: 4 }}
              >
                <Text style={styles.text}>◂</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Next keyframe ${property.label}`}
                disabled={!animated}
                onPress={() => jump(property, 1)}
                style={{ opacity: animated ? 1 : 0.3, padding: 4 }}
              >
                <Text style={styles.text}>▸</Text>
              </Pressable>
              <NumberInput
                accessibilityLabel={`${property.label} value`}
                width={64}
                value={value}
                min={property.range[0]}
                max={property.range[1]}
                precision={property.precision ?? 2}
                disabled={busy || !animated}
                onCommit={(next) => {
                  setFocus(property.path);
                  applySet(property.path, clipT, next);
                  setSelectedT(clipT);
                }}
              />
            </View>
          );
        })}
      </View>

      {focusProperty ? (
        <View style={styles.section}>
          <Text style={styles.text}>{focusProperty.label} curve</Text>
          {focusFrames.length === 0 ? (
            <Text style={styles.subtitle}>
              No keyframes yet. Press the diamond to add one at the playhead.
            </Text>
          ) : (
            <>
              <DomCanvasView
                width={CURVE_WIDTH}
                height={CURVE_HEIGHT}
                label={`${focusProperty.label} value over time`}
                draw={drawCurve}
                onPointerDown={onCurvePointer}
              />
              <Text style={styles.subtitle}>
                Drag a diamond to change its time and value. Esc cancels a drag.
              </Text>
              <View style={styles.wrap}>
                {focusFrames.map((frame) => (
                  <Chip
                    key={frame.t}
                    label={`${frame.t.toFixed(2)}s`}
                    accessibilityLabel={`Keyframe at ${frame.t.toFixed(2)} seconds`}
                    active={selectedT !== null && Math.abs(frame.t - selectedT) < 0.0015}
                    onPress={() => {
                      setSelectedT(frame.t);
                      api.seek(clip.start + frame.t);
                    }}
                  />
                ))}
              </View>
            </>
          )}
          {selected ? (
            <View style={{ gap: 8 }}>
              <View style={styles.row}>
                <NumberInput
                  label="Time (s)"
                  accessibilityLabel="Keyframe time"
                  value={selected.t}
                  min={0}
                  max={clip.duration}
                  precision={3}
                  disabled={busy}
                  onCommit={(to) => {
                    setSelectedT(round3(to));
                    api.apply({
                      type: "move_keyframe",
                      clipId: clip.id,
                      property: focusProperty.path,
                      from: selected.t,
                      to,
                    });
                  }}
                />
                <NumberInput
                  label="Value"
                  accessibilityLabel="Keyframe value"
                  value={selected.value}
                  min={focusProperty.range[0]}
                  max={focusProperty.range[1]}
                  precision={focusProperty.precision ?? 2}
                  disabled={busy}
                  onCommit={(value) => applySet(focusProperty.path, selected.t, value)}
                />
              </View>
              <View style={styles.row}>
                <DomCanvasView width={96} height={72} label="Easing curve" draw={drawEasing} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={styles.text}>{easingLabel(selected.easing)}</Text>
                  <Text style={styles.subtitle}>Shapes the move to the next keyframe.</Text>
                  <Chip
                    label="Remove keyframe"
                    disabled={busy}
                    onPress={() => {
                      api.apply({
                        type: "remove_keyframe",
                        clipId: clip.id,
                        property: focusProperty.path,
                        t: selected.t,
                      });
                      setSelectedT(null);
                    }}
                  />
                </View>
              </View>
              <ScrollView
                style={{ maxHeight: 108 }}
                contentContainerStyle={styles.wrap}
                nestedScrollEnabled
                accessibilityLabel="Easing list"
              >
                {EASINGS.map((easing) => (
                  <Chip
                    key={easing}
                    label={easingLabel(easing)}
                    accessibilityLabel={`Easing ${easing}`}
                    active={selected.easing === easing}
                    disabled={busy}
                    onPress={() =>
                      applySet(focusProperty.path, selected.t, selected.value, {
                        easing,
                        ...(easing === "bezier"
                          ? { bezier: selected.bezier ?? [0.25, 0.1, 0.25, 1] }
                          : {}),
                        ...(easing === "steps" ? { steps: selected.steps ?? 4 } : {}),
                      })
                    }
                  />
                ))}
              </ScrollView>
              {selected.easing === "bezier" ? (
                <View style={styles.row}>
                  {(["x1", "y1", "x2", "y2"] as const).map((name, index) => {
                    const bezier = selected.bezier ?? [0.25, 0.1, 0.25, 1];
                    return (
                      <NumberInput
                        key={name}
                        label={name}
                        accessibilityLabel={`Bezier ${name}`}
                        width={56}
                        value={bezier[index]!}
                        min={index % 2 === 0 ? 0 : -2}
                        max={index % 2 === 0 ? 1 : 2}
                        disabled={busy}
                        onCommit={(next) => {
                          const points = [...bezier] as [number, number, number, number];
                          points[index] = next;
                          applySet(focusProperty.path, selected.t, selected.value, {
                            easing: "bezier",
                            bezier: points,
                          });
                        }}
                      />
                    );
                  })}
                </View>
              ) : null}
              {selected.easing === "steps" ? (
                <NumberInput
                  label="Steps"
                  accessibilityLabel="Step count"
                  value={selected.steps ?? 4}
                  min={KEYFRAME_STEPS_RANGE[0]}
                  max={KEYFRAME_STEPS_RANGE[1]}
                  precision={0}
                  disabled={busy}
                  onCommit={(steps) =>
                    applySet(focusProperty.path, selected.t, selected.value, {
                      easing: "steps",
                      steps: Math.round(steps),
                    })
                  }
                />
              ) : null}
            </View>
          ) : focusFrames.length > 0 ? (
            <Text style={styles.subtitle}>
              Select a keyframe to edit its time, value and easing.
            </Text>
          ) : null}
          {Object.keys(clip.keyframes ?? {}).length > 0 ? (
            <Chip
              label="Clear all animation"
              disabled={busy}
              onPress={() => {
                api.apply({ type: "set_clip_keyframes", clipId: clip.id, keyframes: null });
                setSelectedT(null);
              }}
            />
          ) : null}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.text}>Transitions</Text>
        <TransitionEdges api={api} clip={clip} busy={busy} />
      </View>
    </View>
  );
}
