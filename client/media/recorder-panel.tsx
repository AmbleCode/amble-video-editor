import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { browserWindow } from "../dom";
import { errorCode, friendlyError, seconds } from "../format";
import type { EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import {
  RECORD_LABEL,
  probeRecording,
  startRecording,
  type ActiveRecording,
  type RecordSource,
} from "./recorder";

type Phase =
  | { kind: "idle" }
  | { kind: "requesting"; source: RecordSource }
  | { kind: "recording"; source: RecordSource }
  | { kind: "saving" };

const SOURCES: ReadonlyArray<{ id: RecordSource; label: string }> = [
  { id: "screen", label: "Screen" },
  { id: "camera", label: "Webcam" },
  { id: "voice", label: "Voice-over" },
];

/**
 * Record the screen, webcam or microphone straight into the bin. Only the sources the
 * browser actually has are offered; with none, the section is not rendered at all.
 */
export function RecorderPanel({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const browser = useMemo(() => browserWindow(), []);
  const support = useMemo(() => probeRecording(browser), [browser]);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [failure, setFailure] = useState<string | null>(null);
  const [tick, setTick] = useState({ elapsed: 0, level: 0 });
  const active = useRef<ActiveRecording | null>(null);

  const available = SOURCES.filter((source) => support[source.id]);

  useEffect(() => {
    if (phase.kind !== "recording") return;
    const timer = setInterval(() => {
      const current = active.current;
      if (current) setTick({ elapsed: current.elapsed(), level: current.level() });
    }, 150);
    return () => clearInterval(timer);
  }, [phase.kind]);

  // Leaving the panel while recording must not leave the camera or screen share running.
  useEffect(() => () => active.current?.discard(), []);

  const finish = useCallback(async () => {
    const current = active.current;
    if (!current) return;
    active.current = null;
    setPhase({ kind: "saving" });
    try {
      const clip = await current.stop();
      await api.media.importRecording(clip);
      setFailure(null);
    } catch (error) {
      setFailure(errorCode(error));
    } finally {
      setPhase({ kind: "idle" });
    }
  }, [api.media]);

  const begin = useCallback(
    async (source: RecordSource) => {
      if (!browser) return;
      setFailure(null);
      setPhase({ kind: "requesting", source });
      try {
        const recording = await startRecording(browser, source);
        active.current = recording;
        recording.onEnded(() => void finish());
        setTick({ elapsed: 0, level: 0 });
        setPhase({ kind: "recording", source });
      } catch (error) {
        setFailure(errorCode(error));
        setPhase({ kind: "idle" });
      }
    },
    [browser, finish],
  );

  const discard = useCallback(() => {
    active.current?.discard();
    active.current = null;
    setPhase({ kind: "idle" });
  }, []);

  if (available.length === 0) return null;
  const recording = phase.kind === "recording";
  return (
    <View style={recording ? styles.section : { gap: 4 }} accessibilityLabel="Recorder">
      {recording ? (
        <Text style={styles.text}>Record</Text>
      ) : (
        <Text style={styles.label}>Record</Text>
      )}
      {phase.kind === "recording" ? (
        <View style={{ gap: 6 }}>
          <View style={styles.row}>
            <View
              style={{
                width: 9,
                height: 9,
                borderRadius: 5,
                backgroundColor: theme.colors.statusDanger,
              }}
            />
            <Text style={styles.text} accessibilityLabel="Recording time">
              {RECORD_LABEL[phase.source]} {seconds(tick.elapsed)}
            </Text>
          </View>
          <View
            accessibilityLabel="Input level"
            style={{
              height: 6,
              borderRadius: 3,
              backgroundColor: theme.colors.surface2,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                width: `${Math.round(tick.level * 100)}%`,
                height: 6,
                backgroundColor: tick.level > 0.9 ? theme.colors.statusDanger : theme.colors.accent,
              }}
            />
          </View>
          <View style={styles.wrap}>
            <Action label="Stop and add to bin" primary onPress={() => void finish()} />
            <Action label="Discard recording" onPress={discard} />
          </View>
        </View>
      ) : (
        <View style={styles.wrap}>
          {available.map((source) => (
            <Action
              key={source.id}
              label={`Record ${source.label}`}
              disabled={phase.kind !== "idle" || !!api.store.get().busy}
              onPress={() => void begin(source.id)}
            />
          ))}
        </View>
      )}
      {phase.kind === "requesting" ? (
        <Text style={styles.muted}>Waiting for the browser permission prompt…</Text>
      ) : null}
      {phase.kind === "saving" ? <Text style={styles.muted}>Saving the recording…</Text> : null}
      {failure ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {friendlyError(failure)}
        </Text>
      ) : null}
    </View>
  );
}
