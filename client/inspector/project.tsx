import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import type { EditorDocument } from "../../shared/editor";
import { NUMERIC, numberDraft } from "../format";
import { useEditorTheme, useStyles } from "../theme";
import { Action, Field } from "../ui";
import { MasterAudioSection } from "./master-audio";
import { ReframeSection } from "./reframe";
import type { InspectorTabProps } from "./types";

function ProjectFields({
  document,
  busy,
  onApply,
}: {
  document: EditorDocument;
  busy: boolean;
  onApply(operation: {
    type: "set_document";
    title?: string;
    width: number;
    height: number;
    fps: number;
  }): void;
}) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const [title, setTitle] = useState(document.title);
  const [width, setWidth] = useState(String(document.width));
  const [height, setHeight] = useState(String(document.height));
  const [fps, setFps] = useState(String(document.fps));
  const numbersValid = [width, height, fps].every((value) => NUMERIC.test(value));
  return (
    <View style={styles.section}>
      <Text style={styles.text}>Project</Text>
      <TextInput
        value={title}
        onChangeText={setTitle}
        maxLength={120}
        style={styles.input}
        placeholder="Project title"
        placeholderTextColor={theme.colors.foregroundMuted}
      />
      <Field label="Width" value={width} setValue={setWidth} />
      <Field label="Height" value={height} setValue={setHeight} />
      <Field label="Frames per second" value={fps} setValue={setFps} />
      {!numbersValid ? (
        <Text style={styles.danger}>Enter valid positive dimensions and frame rate.</Text>
      ) : null}
      <Action
        label="Apply project settings"
        disabled={busy || !numbersValid}
        onPress={() =>
          onApply({
            type: "set_document",
            ...(title.trim() ? { title: title.trim() } : {}),
            width: Math.round(numberDraft(width, document.width)),
            height: Math.round(numberDraft(height, document.height)),
            fps: Math.round(numberDraft(fps, document.fps)),
          })
        }
      />
    </View>
  );
}

/** Project title, size and frame rate (the existing project settings). */
export function ProjectTab({ api, busy }: InspectorTabProps) {
  const styles = useStyles(useEditorTheme());
  return (
    <View style={{ gap: 10 }}>
      <ProjectFields document={api.document} busy={busy} onApply={api.apply} />
      <ReframeSection api={api} busy={busy} />
      <MasterAudioSection api={api} busy={busy} />
      <View style={styles.section}>
        <Text style={styles.text}>Project package</Text>
        <Text style={styles.muted}>
          One ZIP with this project and its media, to back up or move it. Importing creates a new
          project. Use Projects for the project list and templates.
        </Text>
        <View style={styles.wrap}>
          <Action
            label="Export package"
            disabled={busy}
            onPress={() => void api.projects.exportPackage()}
          />
          <Action
            label="Import package"
            disabled={busy}
            onPress={() => void api.projects.importPackage()}
          />
        </View>
      </View>
    </View>
  );
}
