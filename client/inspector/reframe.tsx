import { useState } from "react";
import { Text, View } from "react-native";
import {
  REFRAME_FITS,
  REFRAME_RATIOS,
  reframeSize,
  type ReframeRatio,
} from "../../shared/features/reframe";
import { useEditorTheme, useStyles } from "../theme";
import type { EditorApi } from "../state";
import { Action } from "../ui";
import { Chip, ChipRow } from "./visual-controls";

const RATIOS = Object.keys(REFRAME_RATIOS) as ReframeRatio[];
const FIT_LABELS = { contain: "Contain (bars)", cover: "Cover (fill)" } as const;

/** Project-wide reframe: one `reframe_project` operation, one undo step, the one agents use. */
export function ReframeSection({ api, busy }: { api: EditorApi; busy: boolean }) {
  const styles = useStyles(useEditorTheme());
  const [ratio, setRatio] = useState<ReframeRatio>("9:16");
  const [fit, setFit] = useState<(typeof REFRAME_FITS)[number]>("cover");
  const size = reframeSize(api.document, ratio);
  return (
    <View style={[styles.section, { gap: 8 }]}>
      <Text style={styles.text}>Reframe project</Text>
      <Text style={styles.muted}>
        Change the whole project to another shape in one step. The longer side stays; every clip
        gets the chosen fit. Reframe back to restore the picture.
      </Text>
      <ChipRow>
        {RATIOS.map((id) => (
          <Chip
            key={id}
            label={id}
            selected={ratio === id}
            disabled={busy}
            onPress={() => setRatio(id)}
          />
        ))}
      </ChipRow>
      <ChipRow>
        {REFRAME_FITS.map((id) => (
          <Chip
            key={id}
            label={FIT_LABELS[id]}
            selected={fit === id}
            disabled={busy}
            onPress={() => setFit(id)}
          />
        ))}
      </ChipRow>
      <Action
        label={`Reframe to ${size.width} x ${size.height}`}
        disabled={busy}
        onPress={() => api.apply({ type: "reframe_project", ratio, fit })}
      />
    </View>
  );
}
