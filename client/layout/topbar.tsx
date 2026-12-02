import { useState } from "react";
import { Text, View } from "react-native";
import { ExportDialog } from "../export/dialog";
import { statusLabel, friendlyError } from "../format";
import { HistoryPanel } from "../history/panel";
import { ProjectsPanel } from "../projects/panel";
import { useEditorState, type EditorApi } from "../state";
import { LAYOUT, editorTokens, useEditorTheme, useStyles } from "../theme";
import { Action, IconButton } from "../ui";

type Overlay = "projects" | "history" | "export" | null;

/**
 * Title, status and the project-level actions: projects, history, undo, redo, refresh and
 * export. Projects, History and Export open a panel under the bar (one at a time).
 */
export function TopBar({
  api,
  height,
  dockOpen,
  onToggleDock,
}: {
  api: EditorApi;
  /** Height of the whole editor, so a panel opened from the bar stays inside it. */
  height: number;
  dockOpen: boolean;
  /** Present in the side layout, where the dock can give its room to the player. */
  onToggleDock?(): void;
}) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const tokens = editorTokens(theme);
  const busy = useEditorState(api.store, (state) => state.busy);
  const exporting = useEditorState(api.store, (state) => state.exporting);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [barHeight, setBarHeight] = useState<number>(LAYOUT.topbarHeight);
  const { snapshot, document } = api;
  const toggle = (next: Exclude<Overlay, null>) =>
    setOverlay((current) => (current === next ? null : next));
  const close = () => setOverlay(null);
  // Only the single column gives the title a row of its own.
  const stacked = api.layoutMode === "stacked";
  const titleBlock = (
    <View
      style={{
        flex: stacked ? undefined : 1,
        flexBasis: stacked ? "100%" : undefined,
        minWidth: 0,
        alignItems: "center",
      }}
    >
      <Text
        numberOfLines={1}
        style={[styles.title, { fontSize: 14, color: tokens.fg2, letterSpacing: -0.2 }]}
      >
        {document.title}
      </Text>
      <Text numberOfLines={1} style={styles.subtitle}>
        revision {document.revision} · {statusLabel(busy, exporting)}
      </Text>
    </View>
  );
  return (
    <View style={{ zIndex: 30, position: "relative" }}>
      <View
        onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: api.short ? 40 : LAYOUT.topbarHeight,
          paddingHorizontal: api.compact ? 8 : 18,
          paddingVertical: api.short ? 2 : api.compact ? 6 : 6,
          gap: api.compact ? 6 : 18,
          flexWrap: stacked ? "wrap" : "nowrap",
          backgroundColor: tokens.bg1,
          borderBottomWidth: 1,
          borderBottomColor: tokens.border,
        }}
      >
        {/* Single column: the title takes its own row so the actions never squeeze it out. */}
        {stacked ? titleBlock : null}
        <View style={[styles.row, { flexShrink: 0, gap: api.compact ? 2 : 6 }]}>
          {api.compact ? (
            <>
              <IconButton
                ghost
                glyph="projects"
                label="Projects"
                active={overlay === "projects"}
                disabled={!!busy}
                onPress={() => toggle("projects")}
              />
              <IconButton
                ghost
                glyph="history"
                label="History"
                active={overlay === "history"}
                onPress={() => toggle("history")}
              />
            </>
          ) : (
            <Text numberOfLines={1} style={[styles.subtitle, { maxWidth: 220 }]}>
              {api.workspaceName}
            </Text>
          )}
        </View>
        {stacked ? <View style={{ flex: 1 }} /> : titleBlock}
        <View style={[styles.row, { flexShrink: 0, gap: api.compact ? 2 : 6 }]}>
          {api.compact ? (
            <>
              <IconButton
                ghost
                glyph="undo"
                label="Undo"
                disabled={!snapshot.canUndo || !!busy}
                onPress={api.undo}
              />
              <IconButton
                ghost
                glyph="redo"
                label="Redo"
                disabled={!snapshot.canRedo || !!busy}
                onPress={api.redo}
              />
              <IconButton
                ghost
                glyph="refresh"
                label="Refresh"
                disabled={api.refreshing}
                onPress={api.refresh}
              />
            </>
          ) : null}
          {onToggleDock ? (
            <IconButton
              ghost
              glyph="dock"
              label={dockOpen ? "Hide tool panel" : "Show tool panel"}
              active={dockOpen}
              onPress={onToggleDock}
            />
          ) : null}
          <Action label="Export" primary onPress={() => toggle("export")} />
        </View>
      </View>
      {overlay ? (
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            top: "100%",
            right: 8,
            left: api.compact ? 8 : undefined,
            height: Math.max(200, height - barHeight - 8),
            alignItems: "flex-end",
            zIndex: 40,
          }}
        >
          {overlay === "projects" ? <ProjectsPanel api={api} onClose={close} /> : null}
          {overlay === "history" ? <HistoryPanel api={api} onClose={close} /> : null}
          {overlay === "export" ? <ExportDialog api={api} onClose={close} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** Error, refresh-failure and notice lines under the top bar. */
export function Notices({ api, refreshFailed }: { api: EditorApi; refreshFailed: boolean }) {
  const styles = useStyles(useEditorTheme());
  const error = useEditorState(api.store, (state) => state.error);
  const notice = useEditorState(api.store, (state) => state.notice);
  return (
    <>
      {error ? (
        <Text
          accessibilityRole="alert"
          style={[styles.danger, { paddingHorizontal: 12, paddingVertical: 6 }]}
        >
          {friendlyError(error)}
        </Text>
      ) : null}
      {refreshFailed ? (
        <Text
          accessibilityRole="alert"
          style={[styles.danger, { paddingHorizontal: 12, paddingVertical: 6 }]}
        >
          The project could not refresh. Check owner access and the active workspace; showing the
          last loaded revision.
        </Text>
      ) : null}
      {notice ? (
        <Text style={[styles.muted, { paddingHorizontal: 12, paddingVertical: 6 }]}>{notice}</Text>
      ) : null}
    </>
  );
}
