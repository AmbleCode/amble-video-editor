import { useState } from "react";
import { View } from "react-native";
import { HistoryPanel } from "../history/panel";
import { ProjectsPanel } from "../projects/panel";
import { useEditorState, type EditorApi } from "../state";
import { editorTokens, useEditorTheme } from "../theme";
import { IconButton } from "../ui";

/**
 * The narrow global action rail (upstream's "Editor tools" rail): project and history
 * panels, undo/redo and refresh as ghost icon buttons. The panels open beside the rail.
 */
export function ActionRail({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const tokens = editorTokens(theme);
  const busy = !!useEditorState(api.store, (state) => state.busy);
  const [open, setOpen] = useState<"projects" | "history" | null>(null);
  const { snapshot } = api;
  const toggle = (next: "projects" | "history") =>
    setOpen((current) => (current === next ? null : next));
  const divider = (
    <View style={{ height: 1, width: 24, backgroundColor: tokens.border, marginVertical: 6 }} />
  );
  return (
    <View style={{ zIndex: 30, position: "relative" }}>
      <View
        accessibilityLabel="Editor actions"
        style={{
          width: 48,
          flex: 1,
          alignItems: "center",
          paddingVertical: 12,
          gap: 4,
          backgroundColor: tokens.bg1,
          borderRightWidth: 1,
          borderRightColor: tokens.border,
        }}
      >
        <IconButton
          ghost
          glyph="projects"
          label="Projects"
          active={open === "projects"}
          disabled={busy}
          onPress={() => toggle("projects")}
        />
        <IconButton
          ghost
          glyph="history"
          label="History"
          active={open === "history"}
          onPress={() => toggle("history")}
        />
        {divider}
        <IconButton
          ghost
          glyph="undo"
          label="Undo"
          disabled={!snapshot.canUndo || busy}
          onPress={api.undo}
        />
        <IconButton
          ghost
          glyph="redo"
          label="Redo"
          disabled={!snapshot.canRedo || busy}
          onPress={api.redo}
        />
        <View style={{ flex: 1 }} />
        <IconButton
          ghost
          glyph="refresh"
          label="Refresh"
          disabled={api.refreshing}
          onPress={api.refresh}
        />
      </View>
      {open ? (
        <View style={{ position: "absolute", top: 8, left: 56, zIndex: 40 }}>
          {open === "projects" ? <ProjectsPanel api={api} onClose={() => setOpen(null)} /> : null}
          {open === "history" ? <HistoryPanel api={api} onClose={() => setOpen(null)} /> : null}
        </View>
      ) : null}
    </View>
  );
}
