import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { ease } from "../../shared/features/easing";
import {
  TRANSITION_DURATION_RANGE,
  TRANSITION_LABELS,
  TRANSITION_TYPES,
  cutSuccessor,
  maxTransitionDuration,
  transitionProblem,
  type TransitionEdge,
  type TransitionType,
} from "../../shared/features/transition";
import { browserWindow, type DomCanvas, type DomCanvasContext } from "../dom";
import { friendlyError } from "../format";
import { Chip, DomCanvasView, NumberInput } from "../inspector/anim-ui";
import type { ToolPanelProps } from "../layout/tools";
import { drawTransitionPreview, type PreviewPalette } from "../render/transition-preview";
import { useEditorState } from "../state";
import { useEditorTheme, useStyles } from "../theme";

const THUMB_WIDTH = 84;
const THUMB_HEIGHT = 47;
type Target = "start" | "end" | "next";
const TARGET_LABEL: Record<Target, string> = {
  start: "Start of clip",
  end: "End of clip",
  next: "Next cut",
};

function TransitionTile({
  type,
  selected,
  palette,
  onPress,
}: {
  type: TransitionType;
  selected: boolean;
  palette: PreviewPalette;
  onPress(): void;
}) {
  const theme = useEditorTheme();
  const [progress, setProgress] = useState(0.5);
  const [hover, setHover] = useState(false);
  const scratchRef = useRef<DomCanvas | null>(null);
  useEffect(() => {
    const browser = browserWindow();
    if (!hover || !browser) {
      setProgress(0.5);
      return;
    }
    // Hover plays the transition once per second, easing in and out like the real one.
    const started = browser.performance.now();
    let frame = 0;
    const tick = () => {
      const elapsed = ((browser.performance.now() - started) % 1400) / 1000;
      setProgress(ease("ease-in-out", Math.min(1, elapsed / 1.0)));
      frame = browser.requestAnimationFrame(tick);
    };
    frame = browser.requestAnimationFrame(tick);
    return () => browser.cancelAnimationFrame(frame);
  }, [hover]);
  const draw = useCallback(
    (ctx: DomCanvasContext, width: number, height: number) => {
      const browser = browserWindow();
      if (!browser) return;
      if (!scratchRef.current) scratchRef.current = browser.document.createElement("canvas");
      drawTransitionPreview(ctx, scratchRef.current, type, progress, width, height, palette);
    },
    [palette, progress, type],
  );
  useEffect(
    () => () => {
      scratchRef.current?.remove();
      scratchRef.current = null;
    },
    [],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${TRANSITION_LABELS[type]} transition`}
      accessibilityState={{ selected }}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={{
        width: THUMB_WIDTH + 6,
        padding: 3,
        borderRadius: 9,
        borderWidth: 2,
        borderColor: selected ? theme.colors.accent : "transparent",
        backgroundColor: theme.colors.surface2,
        gap: 4,
      }}
    >
      <DomCanvasView
        width={THUMB_WIDTH}
        height={THUMB_HEIGHT}
        label={`${TRANSITION_LABELS[type]} preview`}
        draw={draw}
      />
      <Text
        numberOfLines={1}
        style={{ color: theme.colors.foreground, fontSize: 11, textAlign: "center" }}
      >
        {TRANSITION_LABELS[type]}
      </Text>
    </Pressable>
  );
}

/** Transition browser: previews of every type and "Apply to selected cut". */
export function TransitionsTool({ api }: ToolPanelProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const [type, setType] = useState<TransitionType>("fade");
  const [target, setTarget] = useState<Target>("start");
  const [duration, setDuration] = useState(0.5);
  const clip = api.clip;
  const document = api.document;
  const busy = useEditorState(api.store, (state) => !!state.busy);
  const palette = useMemo<PreviewPalette>(
    () => ({
      background: theme.colors.surface0,
      outgoing: "#4f86c6",
      incoming: "#e08a3c",
      ink: "#10141a",
    }),
    [theme],
  );
  const successor = clip ? cutSuccessor(document, clip) : undefined;
  const resolved = (() => {
    if (!clip) return null;
    if (target === "start") return { clip, edge: "in" as TransitionEdge };
    if (target === "end") return { clip, edge: "out" as TransitionEdge };
    return successor ? { clip: successor, edge: "in" as TransitionEdge } : null;
  })();
  const current = resolved?.clip.transition?.[resolved.edge];
  const limit = resolved ? maxTransitionDuration(document, resolved.clip, resolved.edge) : 0;
  const applied = Math.min(duration, limit || duration);
  const problem = resolved
    ? transitionProblem(document, resolved.clip, resolved.edge, applied)
    : null;
  const reason = !clip
    ? "Select a clip, then choose a transition."
    : !resolved
      ? "There is no clip touching the end of this one."
      : problem
        ? friendlyError(problem)
        : null;
  return (
    <ScrollView contentContainerStyle={{ padding: 12, gap: 12 }}>
      <View style={styles.section}>
        <Text style={styles.text}>Apply to</Text>
        <View style={styles.wrap}>
          {(["start", "end", "next"] as const).map((name) => (
            <Chip
              key={name}
              label={TARGET_LABEL[name]}
              accessibilityLabel={`Transition target ${TARGET_LABEL[name]}`}
              active={target === name}
              disabled={name === "next" && !successor}
              onPress={() => setTarget(name)}
            />
          ))}
        </View>
        <NumberInput
          inline
          label="Seconds"
          accessibilityLabel="Transition seconds"
          value={duration}
          min={TRANSITION_DURATION_RANGE[0]}
          max={TRANSITION_DURATION_RANGE[1]}
          onCommit={setDuration}
        />
        <Text style={styles.subtitle}>
          {target === "start"
            ? "A cut with the clip before it plays over the first seconds of this clip, using spare footage from the clip before. With no clip before it, this clip transitions in from the background."
            : target === "end"
              ? "This clip transitions out against the background at its end."
              : "The clip after this one transitions in, over the cut."}
        </Text>
        {current ? (
          <View style={styles.row}>
            <Text style={[styles.subtitle, { flex: 1 }]}>
              Now: {TRANSITION_LABELS[current.type]}, {current.duration}s
            </Text>
            <Chip
              label="Remove"
              accessibilityLabel="Remove transition from target"
              disabled={busy}
              onPress={() =>
                resolved &&
                api.apply({
                  type: "remove_transition",
                  clipId: resolved.clip.id,
                  edge: resolved.edge,
                })
              }
            />
          </View>
        ) : null}
        {reason ? (
          <Text style={[styles.subtitle, { color: theme.colors.statusWarning }]}>{reason}</Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Apply to selected cut"
          accessibilityState={{ disabled: !!reason || busy }}
          disabled={!!reason || busy}
          onPress={() =>
            resolved &&
            api.apply({
              type: "add_transition",
              clipId: resolved.clip.id,
              edge: resolved.edge,
              transitionType: type,
              duration: round(applied),
            })
          }
          style={[styles.primary, { alignItems: "center", opacity: reason || busy ? 0.45 : 1 }]}
        >
          <Text style={styles.primaryText}>Apply {TRANSITION_LABELS[type]} to selected cut</Text>
        </Pressable>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {TRANSITION_TYPES.map((name) => (
          <TransitionTile
            key={name}
            type={name}
            selected={type === name}
            palette={palette}
            onPress={() => setType(name)}
          />
        ))}
      </View>
      <Text style={styles.subtitle}>
        Hover a preview to play it. Drag-and-drop onto the timeline is not available yet.
      </Text>
    </ScrollView>
  );
}

const round = (value: number) => Math.round(value * 1000) / 1000;
