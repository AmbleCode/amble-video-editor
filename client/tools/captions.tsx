import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import {
  CAPTION_PRESETS,
  MAX_SUBTITLE_CUES,
  activeCues,
  exportSubtitles,
  resolveCaptionStyle,
  type CaptionStylePatch,
  type SubtitleCue,
} from "../../shared/features/subtitles";
import { TEXT_FONTS, fontStack } from "../../shared/features/text";
import {
  Chips,
  ColorControl,
  NumberControl,
  SectionTitle,
  ToggleControl,
} from "../inspector/style-controls";
import type { ToolPanelProps } from "../layout/tools";
import type { EditorApi } from "../state";
import { useEditorState } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import { AutoCaptions } from "../captions/auto-captions";
import { canUseFiles, pickTextFile, saveTextFile } from "./text-file";

const MAX_ROWS = 200;
const DEFAULT_CUE_SECONDS = 2.5;

/** m:ss.cc */
export function cueTime(value: number): string {
  const minutes = Math.floor(value / 60);
  const rest = value - minutes * 60;
  return `${minutes}:${rest.toFixed(2).padStart(5, "0")}`;
}

function fileStem(title: string): string {
  return (
    title
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "captions"
  );
}

function CueRow({
  api,
  cue,
  next,
  selected,
  showing,
  playhead,
  onSelect,
}: {
  api: EditorApi;
  cue: SubtitleCue;
  next: SubtitleCue | undefined;
  selected: boolean;
  showing: boolean;
  playhead: number;
  onSelect(): void;
}) {
  const theme = useEditorTheme();
  const [text, setText] = useState(cue.text);
  useEffect(() => setText(cue.text), [cue.text]);
  const commitText = () => {
    const trimmed = text.trim();
    if (!trimmed) return setText(cue.text);
    if (trimmed !== cue.text) api.apply({ type: "update_subtitle", cueId: cue.id, text: trimmed });
  };
  const canSplit =
    playhead > cue.start + 0.02 && playhead < cue.end - 0.02 && cue.text.trim().includes(" ");
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: selected
          ? theme.colors.accent
          : showing
            ? theme.colors.foregroundMuted
            : theme.colors.border,
        borderRadius: 9,
        padding: 8,
        gap: 6,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Caption at ${cueTime(cue.start)}`}
          onPress={() => {
            onSelect();
            api.seek(cue.start);
          }}
          style={{ flex: 1, minWidth: 0 }}
        >
          <Text
            numberOfLines={1}
            style={{
              color: showing ? theme.colors.accent : theme.colors.foregroundMuted,
              fontSize: 11,
            }}
          >
            {cueTime(cue.start)} → {cueTime(cue.end)}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete caption at ${cueTime(cue.start)}`}
          onPress={() => api.apply({ type: "remove_subtitle", cueIds: [cue.id] })}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>✕</Text>
        </Pressable>
      </View>
      <TextInput
        accessibilityLabel={`Caption text at ${cueTime(cue.start)}`}
        value={text}
        onChangeText={setText}
        onFocus={onSelect}
        onBlur={commitText}
        maxLength={500}
        multiline
        style={{
          color: theme.colors.foreground,
          fontSize: 12,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 7,
          paddingHorizontal: 8,
          paddingVertical: 6,
          minHeight: 34,
          textAlignVertical: "top",
          backgroundColor: theme.colors.surface1,
        }}
      />
      {selected ? (
        <View style={{ gap: 6 }}>
          <NumberControl
            label="Start (s)"
            value={cue.start}
            min={0}
            max={Math.max(0, cue.end - 0.02)}
            step={0.1}
            onCommit={(start) => api.apply({ type: "update_subtitle", cueId: cue.id, start })}
          />
          <NumberControl
            label="End (s)"
            value={cue.end}
            min={cue.start + 0.02}
            max={7200}
            step={0.1}
            onCommit={(end) => api.apply({ type: "update_subtitle", cueId: cue.id, end })}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Action
              label="Nudge −0.1s"
              onPress={() => api.apply({ type: "shift_subtitles", delta: -0.1, cueIds: [cue.id] })}
              disabled={cue.start < 0.1}
            />
            <Action
              label="Nudge +0.1s"
              onPress={() => api.apply({ type: "shift_subtitles", delta: 0.1, cueIds: [cue.id] })}
            />
            <Action
              label="Split at playhead"
              disabled={!canSplit}
              onPress={() => api.apply({ type: "split_subtitle", cueId: cue.id, at: playhead })}
            />
            <Action
              label="Merge with next"
              disabled={!next}
              onPress={() =>
                next && api.apply({ type: "merge_subtitles", cueIds: [cue.id, next.id] })
              }
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Captions: style, add, import and export SRT / WebVTT, and an editable cue list. */
export function CaptionsTool({ api }: ToolPanelProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const busy = !!useEditorState(api.store, (state) => state.busy);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  const { document } = api;
  const cues = document.subtitles ?? [];
  const caption = resolveCaptionStyle(document.subtitleStyle, undefined);
  const [newText, setNewText] = useState("");
  const [pasted, setPasted] = useState("");
  const [replace, setReplace] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const showingIds = new Set(activeCues(cues, playhead).map((cue) => cue.id));
  const restyle = (style: CaptionStylePatch) => api.apply({ type: "set_subtitle_style", style });
  const importText = (text: string) =>
    api.apply({ type: "import_srt", text, ...(replace ? { mode: "replace" as const } : {}) });
  const rows = cues.slice(0, MAX_ROWS);

  return (
    <ScrollView contentContainerStyle={{ padding: 12, gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        Captions are burned into the preview and the export. Make them from a clip&apos;s speech
        below, ask the workspace agent to add them, or import an SRT or WebVTT file.
      </Text>

      <AutoCaptions api={api} />

      <SectionTitle>Add a caption</SectionTitle>
      <View style={styles.section}>
        <TextInput
          accessibilityLabel="New caption text"
          value={newText}
          onChangeText={setNewText}
          maxLength={500}
          multiline
          placeholder="Caption text"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={[styles.input, { minHeight: 40, textAlignVertical: "top" }]}
        />
        <Action
          label="Add caption at playhead"
          primary
          disabled={busy || !newText.trim()}
          onPress={() => {
            api.apply({
              type: "add_subtitle",
              cues: [
                { start: playhead, end: playhead + DEFAULT_CUE_SECONDS, text: newText.trim() },
              ],
            });
            setNewText("");
          }}
        />
      </View>

      <SectionTitle>Style (all captions)</SectionTitle>
      <View style={styles.section}>
        <Chips
          label="Preset"
          options={CAPTION_PRESETS.map((preset) => ({ id: preset.id, label: preset.label }))}
          value={null}
          onSelect={(preset) => api.apply({ type: "set_subtitle_style", preset })}
        />
        <Chips
          label="Font"
          options={TEXT_FONTS.map((font) => ({ id: font.id, label: font.label }))}
          value={caption.text.font}
          onSelect={(font) => restyle({ font })}
          fontFamilyFor={fontStack}
        />
        <NumberControl
          label="Size"
          value={caption.fontSize}
          min={8}
          max={400}
          step={2}
          onCommit={(fontSize) => restyle({ fontSize })}
        />
        <ColorControl
          label="Caption color"
          value={caption.color}
          onCommit={(color) => restyle({ color })}
        />
        <ColorControl
          label="Box color"
          value={caption.background}
          onCommit={(background) => restyle({ background })}
        />
        <NumberControl
          label="Box opacity"
          value={caption.text.boxOpacity}
          min={0}
          max={1}
          step={0.1}
          displayScale={100}
          suffix="%"
          onCommit={(boxOpacity) => restyle({ boxOpacity })}
        />
        <Chips
          label="Caption position"
          options={[
            { id: "top", label: "Top" },
            { id: "middle", label: "Middle" },
            { id: "bottom", label: "Bottom" },
          ]}
          value={caption.position}
          onSelect={(position) => restyle({ position })}
        />
        <ToggleControl
          label="Uppercase"
          value={caption.text.uppercase}
          onToggle={(uppercase) => restyle({ uppercase })}
        />
      </View>

      <SectionTitle>Import and export</SectionTitle>
      <View style={styles.section}>
        <TextInput
          accessibilityLabel="Paste SRT or WebVTT"
          value={pasted}
          onChangeText={setPasted}
          multiline
          numberOfLines={3}
          autoCapitalize="none"
          placeholder={"Paste an SRT or WebVTT file here"}
          placeholderTextColor={theme.colors.foregroundMuted}
          style={[styles.input, { minHeight: 56, textAlignVertical: "top", fontSize: 11 }]}
        />
        <ToggleControl label="Replace existing captions" value={replace} onToggle={setReplace} />
        <View style={styles.wrap}>
          <Action
            label="Import pasted captions"
            disabled={busy || !pasted.trim()}
            onPress={() => {
              importText(pasted);
              setPasted("");
            }}
          />
          {canUseFiles() ? (
            <Action
              label="Choose SRT or VTT file"
              disabled={busy}
              onPress={() => {
                void pickTextFile(".srt,.vtt,text/vtt,application/x-subrip,text/plain").then(
                  (file) => {
                    if (!file) return setNote("No caption file was read (cancelled or over 1 MB).");
                    setNote(`Importing ${file.name}`);
                    importText(file.text);
                    return undefined;
                  },
                );
              }}
            />
          ) : null}
        </View>
        <View style={styles.wrap}>
          <Action
            label="Export SRT"
            disabled={cues.length === 0}
            onPress={() =>
              saveTextFile(
                `${fileStem(document.title)}.srt`,
                exportSubtitles(document, "srt"),
                "application/x-subrip",
              )
            }
          />
          <Action
            label="Export VTT"
            disabled={cues.length === 0}
            onPress={() =>
              saveTextFile(
                `${fileStem(document.title)}.vtt`,
                exportSubtitles(document, "vtt"),
                "text/vtt",
              )
            }
          />
        </View>
        {note ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{note}</Text>
        ) : null}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <SectionTitle>{`Captions (${cues.length}/${MAX_SUBTITLE_CUES})`}</SectionTitle>
        {cues.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Delete all captions"
            onPress={() => api.apply({ type: "remove_subtitle", all: true })}
          >
            <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>Delete all</Text>
          </Pressable>
        ) : null}
      </View>
      {cues.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>No captions yet.</Text>
      ) : null}
      {rows.map((cue, index) => (
        <CueRow
          key={cue.id}
          api={api}
          cue={cue}
          next={cues[index + 1]}
          selected={selectedId === cue.id}
          showing={showingIds.has(cue.id)}
          playhead={playhead}
          onSelect={() => setSelectedId(cue.id)}
        />
      ))}
      {cues.length > MAX_ROWS ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          Showing the first {MAX_ROWS} captions. Use the timeline or an agent for the rest.
        </Text>
      ) : null}
    </ScrollView>
  );
}
