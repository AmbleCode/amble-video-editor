import { useState } from "react";
import { Text, View } from "react-native";
import { withPositionIds } from "../list-keys";
import { useEditorTheme } from "../theme";
import { Action } from "../ui";
import { Group, Note } from "../inspector/visual-controls";
import { computeScopes, SCOPE_BINS, type ScopeFrame } from "./compute";
import { readPreviewPixels } from "./source";

const BAR_HEIGHT = 56;

function Bars({ counts, color, label }: { counts: number[]; color: string; label: string }) {
  const max = Math.max(1, ...counts);
  return (
    <View
      accessibilityLabel={label}
      style={{ flexDirection: "row", alignItems: "flex-end", height: BAR_HEIGHT, gap: 0 }}
    >
      {withPositionIds(counts, "bin").map(({ id, value: count }) => (
        <View
          key={id}
          style={{
            flex: 1,
            height: Math.max(count > 0 ? 1 : 0, (count / max) * BAR_HEIGHT),
            backgroundColor: color,
          }}
        />
      ))}
    </View>
  );
}

/** Histogram, luma waveform and clipping numbers for the frame the preview shows right now. */
export function ScopesGroup() {
  const theme = useEditorTheme();
  const [scopes, setScopes] = useState<ScopeFrame | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const update = () => {
    const pixels = readPreviewPixels();
    if (!pixels) {
      setScopes(null);
      setMessage("The preview is not available to read. Open a project with a clip and try again.");
      return;
    }
    setMessage(null);
    setScopes(computeScopes(pixels.data, pixels.width, pixels.height));
  };
  const stats = scopes?.stats;
  const waveMax = scopes ? Math.max(1, ...scopes.waveform.flat()) : 1;
  return (
    <Group title="Scopes">
      <Action label={scopes ? "Update scopes" : "Read this frame"} onPress={update} />
      {message ? <Note>{message}</Note> : null}
      {scopes && stats ? (
        <>
          <Note>Luma histogram (dark to bright)</Note>
          <Bars
            counts={scopes.histogram.luma}
            color={theme.colors.foreground}
            label="Luma histogram"
          />
          <Note>Red, green and blue</Note>
          <Bars counts={scopes.histogram.r} color="#e5484d" label="Red histogram" />
          <Bars counts={scopes.histogram.g} color="#30a46c" label="Green histogram" />
          <Bars counts={scopes.histogram.b} color="#3e63dd" label="Blue histogram" />
          <Note>Waveform (brightness down the frame, left to right across it)</Note>
          <View accessibilityLabel="Luma waveform" style={{ backgroundColor: "#000", padding: 2 }}>
            {withPositionIds(scopes.waveform, "row").map(({ id: rowId, value: row }) => (
              <View key={rowId} style={{ flexDirection: "row", height: 6 }}>
                {withPositionIds(row, "cell").map(({ id, value: count }) => (
                  <View
                    key={id}
                    style={{
                      flex: 1,
                      backgroundColor: "#7ee787",
                      opacity: count === 0 ? 0 : 0.2 + 0.8 * (count / waveMax),
                    }}
                  />
                ))}
              </View>
            ))}
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {`Luma ${stats.lumaMin}-${stats.lumaMax} (mean ${stats.lumaMean}). Crushed ${stats.crushedPercent}%, clipped ${stats.clippedPercent}%. Mean R ${stats.mean.r} G ${stats.mean.g} B ${stats.mean.b}. ${SCOPE_BINS} bins per channel.`}
          </Text>
          <Note>
            Measures the preview canvas (what you see, after every effect), not the source file. It
            does not update while playing.
          </Note>
        </>
      ) : null}
    </Group>
  );
}
