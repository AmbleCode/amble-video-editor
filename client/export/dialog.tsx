import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, TextInput, View, Pressable } from "react-native";
import {
  EXPORT_PRESETS,
  exportPresetById,
  formatBytes,
  formatDuration,
} from "../../shared/export-options";
import { browserWindow } from "../dom";
import { friendlyError, timecode } from "../format";
import { useEditorState, type EditorApi } from "../state";
import { editorTokens, useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import {
  FPS_CHOICES,
  buildExportModel,
  choosePreset,
  initialChoices,
  type ExportDialogChoices,
} from "./dialog-model";
import { planFastExport } from "./fast-export";
import { chooseFormat, probeExportSupport, withFastFormats, type ExportFormat } from "./formats";

function Chip({
  label,
  active,
  disabled,
  onPress,
}: {
  label: string;
  active: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 999,
        opacity: disabled ? 0.45 : 1,
        backgroundColor: active ? editorTokens(theme).accentSoft : theme.colors.surface2,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          color: active ? theme.colors.accent : theme.colors.foreground,
          fontWeight: active ? "600" : "400",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function LabeledInput(props: {
  label: string;
  value: string;
  placeholder: string;
  onChange(value: string): void;
}) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  return (
    <View style={{ gap: 3, flex: 1, minWidth: 80 }}>
      <Text style={styles.label}>{props.label}</Text>
      <TextInput
        value={props.value}
        onChangeText={props.onChange}
        placeholder={props.placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={props.label}
        keyboardType="numeric"
        maxLength={8}
        style={styles.input}
      />
    </View>
  );
}

/**
 * The export dialog: presets, format (only what this browser can encode), size, frame rate,
 * bitrates, in/out range, and a size and time estimate. The Start button is enabled only for
 * settings the server will accept.
 */
export function ExportDialog({ api, onClose }: { api: EditorApi; onClose(): void }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const recorderSupport = useMemo(() => probeExportSupport(browserWindow()), []);
  // Which formats the WebCodecs fast path can write here (async probe). MP4 is offered on
  // this alone when the browser's recorder cannot write it.
  const [fastFormats, setFastFormats] = useState<Record<ExportFormat, boolean>>({
    webm: false,
    mp4: false,
  });
  const support = useMemo(
    () => withFastFormats(recorderSupport, fastFormats),
    [recorderSupport, fastFormats],
  );
  const [choices, setChoices] = useState<ExportDialogChoices>(() => ({
    ...initialChoices(support),
    // A range the person set on the timeline is what they expect to export.
    useRange: Boolean(api.document.range),
  }));
  const formatPicked = useRef(false);
  const document = api.document;
  useEffect(() => {
    let cancelled = false;
    const options = {
      width: document.width,
      height: document.height,
      fps: document.fps,
      videoBitrate: 8_000_000,
    };
    void Promise.all([
      planFastExport(browserWindow(), options, "webm"),
      planFastExport(browserWindow(), options, "mp4"),
    ]).then(([webm, mp4]) => {
      if (!cancelled) setFastFormats({ webm: webm !== null, mp4: mp4 !== null });
      return undefined;
    });
    return () => {
      cancelled = true;
    };
  }, [document.fps, document.height, document.width]);
  // MP4 can become available after the dialog opens; follow the preset's preferred format
  // then, unless the person already picked one.
  useEffect(() => {
    if (formatPicked.current) return;
    const preferred = (exportPresetById(choices.presetId) ?? EXPORT_PRESETS[0]!).preferredFormat;
    const next = chooseFormat(support, preferred);
    setChoices((current) => (current.format === next ? current : { ...current, format: next }));
    // Only when the set of available formats changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [support]);
  const useFast = choices.format !== null && fastFormats[choices.format];
  const model = useMemo(
    () => buildExportModel(document, choices, support, useFast),
    [choices, document, support, useFast],
  );
  const preset = exportPresetById(choices.presetId) ?? EXPORT_PRESETS[0]!;
  const busyNow = !!useEditorState(api.store, (state) => state.busy);
  const set = (patch: Partial<ExportDialogChoices>) =>
    setChoices((current) => ({ ...current, ...patch }));
  const range = document.range ?? null;
  const active = api.snapshot.jobs.some(
    (job) => job.status === "queued" || job.status === "rendering" || job.status === "unknown",
  );
  const canStart = !model.error && !!model.format && !active;
  const footer = (
    <View
      style={{
        padding: 12,
        gap: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      }}
    >
      <View style={styles.section} accessibilityLabel="Export estimate">
        <Text style={styles.text}>
          About {formatBytes(model.estimatedBytes)} · {formatDuration(model.duration)} of video
        </Text>
        <Text style={styles.muted}>
          {useFast ? "WebM renders faster than real time here" : "Renders in real time"}, so allow
          roughly {formatDuration(model.estimatedSeconds)}. Keep this panel open while it runs.
        </Text>
      </View>
      {model.error ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {friendlyError(model.error)}
        </Text>
      ) : null}
      {active ? (
        <Text style={styles.muted}>Another export is queued or rendering. Cancel it first.</Text>
      ) : null}
      <Action
        label="Start export"
        primary
        disabled={!canStart || busyNow}
        onPress={() => {
          if (!model.format) return;
          void api.exports.start(model.format, model.request);
          onClose();
        }}
      />
    </View>
  );
  return (
    <View
      accessibilityLabel="Export dialog"
      style={{
        width: 380,
        maxWidth: "100%",
        maxHeight: "100%",
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 14,
        overflow: "hidden",
        boxShadow: "0 24px 60px rgba(0, 0, 0, 0.45)",
      }}
    >
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>Export video</Text>
        <Action label="Close export dialog" onPress={onClose} />
      </View>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 12, gap: 10 }}>
        <Text style={styles.label}>Preset</Text>
        <View style={styles.wrap}>
          {EXPORT_PRESETS.map((entry) => (
            <Chip
              key={entry.id}
              label={entry.label}
              active={choices.presetId === entry.id}
              onPress={() => setChoices((current) => choosePreset(current, entry, support))}
            />
          ))}
        </View>
        <Text style={styles.muted}>{preset.description}</Text>

        <Text style={styles.label}>Format</Text>
        {support.formats.length === 0 ? (
          <Text accessibilityRole="alert" style={styles.danger}>
            {friendlyError("VIDEO_EDITOR_EXPORT_FORMAT")} This browser reports no supported video
            format.
          </Text>
        ) : (
          <View style={styles.wrap}>
            {(["webm", "mp4"] as const).map((format) => {
              const supported = support.formats.includes(format);
              // An unsupported container is shown disabled, not hidden, so the reason is visible.
              return (
                <Chip
                  key={format}
                  label={format === "webm" ? "WebM" : "MP4"}
                  active={choices.format === format}
                  disabled={!supported}
                  onPress={() => {
                    formatPicked.current = true;
                    set({ format });
                  }}
                />
              );
            })}
          </View>
        )}
        {!support.formats.includes("mp4") && support.formats.length > 0 ? (
          <Text style={styles.muted}>
            MP4 is off because this browser cannot encode H.264 video.
          </Text>
        ) : null}

        <Text style={styles.label}>
          Resolution · {model.width} x {model.height}
        </Text>
        <View style={styles.row}>
          <LabeledInput
            label="Width"
            value={choices.customWidth}
            placeholder={String(model.width)}
            onChange={(customWidth) => set({ customWidth })}
          />
          <LabeledInput
            label="Height"
            value={choices.customHeight}
            placeholder={String(model.height)}
            onChange={(customHeight) => set({ customHeight })}
          />
        </View>
        {model.letterboxed ? (
          <Text style={styles.muted}>
            The project is {document.width} x {document.height}; it is fitted inside this frame with
            bars. Change the project size in the Project tab to fill it.
          </Text>
        ) : null}

        <Text style={styles.label}>Frame rate</Text>
        <View style={styles.wrap}>
          {FPS_CHOICES.map((fps) => (
            <Chip
              key={fps}
              label={`${fps} fps`}
              active={model.fps === fps}
              onPress={() => set({ fps })}
            />
          ))}
        </View>

        <View style={styles.row}>
          <LabeledInput
            label="Video Mbps"
            value={choices.videoMbps}
            placeholder={String(
              ((model.request.videoBitrate ?? preset.videoBitrate) / 1_000_000).toFixed(1),
            )}
            onChange={(videoMbps) => set({ videoMbps })}
          />
          <LabeledInput
            label="Audio kbps"
            value={choices.audioKbps}
            placeholder={String(
              Math.round((model.request.audioBitrate ?? preset.audioBitrate) / 1000),
            )}
            onChange={(audioKbps) => set({ audioKbps })}
          />
        </View>

        {range ? (
          <View style={styles.row}>
            <Chip
              label={choices.useRange ? "Only the in/out range: on" : "Only the in/out range: off"}
              active={choices.useRange}
              onPress={() => set({ useRange: !choices.useRange })}
            />
            <Text style={styles.muted}>
              {timecode(range.in, document.fps)} to {timecode(range.out, document.fps)}
            </Text>
          </View>
        ) : null}
        {api.short ? footer : null}
      </ScrollView>
      {api.short ? null : footer}
    </View>
  );
}
