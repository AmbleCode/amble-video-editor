import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { VideoClip } from "../../shared/editor";
import {
  TRANSITION_DURATION_RANGE,
  TRANSITION_LABELS,
  TRANSITION_TYPES,
  cutPredecessor,
  maxTransitionDuration,
  outgoingHandle,
  type TransitionEdge,
} from "../../shared/features/transition";
import type { EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Chip, NumberInput } from "./anim-ui";

const EDGE_EASINGS = [
  "linear",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "cubic-in-out",
  "back-out",
] as const;
const EDGE_LABEL: Record<TransitionEdge, string> = { in: "Start of clip", out: "End of clip" };

/** The clip's two transition edges: type, length, easing and the spare footage a cut needs. */
export function TransitionEdges({
  api,
  clip,
  busy,
}: {
  api: EditorApi;
  clip: VideoClip;
  busy: boolean;
}) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const [open, setOpen] = useState<TransitionEdge | null>(null);
  const document = api.document;
  const visual =
    clip.kind !== "adjustment" &&
    (clip.kind !== "media" || document.assets.find((a) => a.id === clip.assetId)?.kind !== "audio");
  if (!visual) {
    return (
      <Text style={styles.subtitle}>Transitions apply to video, image, title and shape clips.</Text>
    );
  }
  return (
    <View style={{ gap: 10 }}>
      {(["in", "out"] as const).map((edge) => {
        const spec = clip.transition?.[edge];
        const predecessor = edge === "in" ? cutPredecessor(document, clip) : undefined;
        const handle = predecessor
          ? outgoingHandle(document, predecessor)
          : Number.POSITIVE_INFINITY;
        const limit = maxTransitionDuration(document, clip, edge);
        const short =
          !!spec && edge === "in" && Number.isFinite(handle) && handle < spec.duration - 0.001;
        return (
          <View key={edge} style={{ gap: 6 }}>
            <View style={styles.row}>
              <Text style={[styles.text, { fontSize: 12, fontWeight: "600", flex: 1 }]}>
                {EDGE_LABEL[edge]}
              </Text>
              {spec ? (
                <Chip
                  label="Remove"
                  accessibilityLabel={`Remove ${edge} transition`}
                  disabled={busy}
                  onPress={() => api.apply({ type: "remove_transition", clipId: clip.id, edge })}
                />
              ) : (
                <Chip
                  label="Add crossfade"
                  accessibilityLabel={`Add ${edge} transition`}
                  disabled={busy || limit < TRANSITION_DURATION_RANGE[0]}
                  onPress={() =>
                    api.apply({
                      type: "add_transition",
                      clipId: clip.id,
                      edge,
                      transitionType: "fade",
                    })
                  }
                />
              )}
            </View>
            {predecessor ? (
              <Text style={[styles.subtitle, short ? { color: theme.colors.statusWarning } : null]}>
                {Number.isFinite(handle)
                  ? `Cut with the previous clip. It has ${handle.toFixed(2)}s of spare footage after its end${short ? ", less than this transition: the last frame is held." : "."}`
                  : "Cut with the previous clip (no footage limit)."}
              </Text>
            ) : edge === "in" ? (
              <Text style={styles.subtitle}>
                No clip before this one: it transitions in from the background.
              </Text>
            ) : null}
            {spec ? (
              <View style={{ gap: 6 }}>
                <View style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Change ${edge} transition type`}
                    onPress={() => setOpen(open === edge ? null : edge)}
                    style={[styles.button, { flex: 1 }]}
                  >
                    <Text style={styles.buttonText}>
                      {TRANSITION_LABELS[spec.type]} {open === edge ? "▴" : "▾"}
                    </Text>
                  </Pressable>
                  <NumberInput
                    inline
                    label="Seconds"
                    accessibilityLabel={`${EDGE_LABEL[edge]} transition seconds`}
                    value={spec.duration}
                    min={TRANSITION_DURATION_RANGE[0]}
                    max={Math.max(
                      TRANSITION_DURATION_RANGE[0],
                      Math.min(limit, TRANSITION_DURATION_RANGE[1]),
                    )}
                    disabled={busy}
                    onCommit={(duration) =>
                      api.apply({ type: "update_transition", clipId: clip.id, edge, duration })
                    }
                  />
                </View>
                {open === edge ? (
                  <View style={styles.wrap}>
                    {TRANSITION_TYPES.map((type) => (
                      <Chip
                        key={type}
                        label={TRANSITION_LABELS[type]}
                        active={spec.type === type}
                        disabled={busy}
                        onPress={() =>
                          api.apply({
                            type: "update_transition",
                            clipId: clip.id,
                            edge,
                            transitionType: type,
                          })
                        }
                      />
                    ))}
                  </View>
                ) : null}
                <View style={styles.wrap}>
                  {EDGE_EASINGS.map((easing) => (
                    <Chip
                      key={easing}
                      label={easing}
                      accessibilityLabel={`${edge} transition easing ${easing}`}
                      active={spec.easing === easing}
                      disabled={busy}
                      onPress={() =>
                        api.apply({ type: "update_transition", clipId: clip.id, edge, easing })
                      }
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
