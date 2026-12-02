import { useWorkspace, type PluginWorkspacePanelProps } from "@amble/plugin/client";
import { useEffect, useMemo } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { loadDraft, saveDraft } from "./draft";
import { EditorShell } from "./layout/shell";
import { useEditorSession } from "./session";
import { TrackOpsProvider } from "./timeline/track-ops";
import { createEditorStore, useEditorState } from "./state";
import { EditorThemeContext, useStyles } from "./theme";

/**
 * The panel entry. This file only resolves the workspace scope, restores/saves the small
 * UI draft, and picks what to show (unavailable, loading, or the editor shell). All
 * behaviour lives in session.ts and the layout/ modules.
 */
// The editor reads the workspace and host chrome only; tests render it without the
// host-supplied panel params and tab handles.
type VideoEditorPanelProps = Omit<PluginWorkspacePanelProps, "params" | "revision" | "tab">;

export function VideoEditorPanel(props: VideoEditorPanelProps) {
  const workspace = useWorkspace(props.workspaceId, (item) => ({
    projectId: item.projectId,
    name: item.name,
    archivingAt: item.archivingAt,
  }));
  if (!workspace || workspace.archivingAt) {
    return (
      <View style={{ flex: 1, padding: 16, backgroundColor: props.theme.colors.surface0 }}>
        <Text style={{ color: props.theme.colors.foregroundMuted }}>
          Select an active workspace to use the video editor.
        </Text>
      </View>
    );
  }
  const key = JSON.stringify([props.host.id, workspace.projectId, props.workspaceId]);
  return (
    <EditorScope
      key={key}
      {...props}
      projectId={workspace.projectId}
      workspaceName={workspace.name ?? "Workspace"}
    />
  );
}

function EditorScope({
  theme,
  layout,
  host,
  workspaceId,
  projectId,
  workspaceName,
}: VideoEditorPanelProps & { projectId: string; workspaceName: string }) {
  const styles = useStyles(theme);
  const draftKey = useMemo(
    () => JSON.stringify([host.id, projectId, workspaceId]),
    [host.id, projectId, workspaceId],
  );
  const store = useMemo(() => {
    const draft = loadDraft(draftKey);
    return createEditorStore(draft ?? {});
  }, [draftKey]);
  const ui = useEditorState(store, (state) => state);
  useEffect(() => {
    saveDraft(draftKey, {
      workspacePath: ui.workspacePath,
      titleText: ui.titleText,
      selectedClipId: ui.selectedClipId,
      playhead: ui.playhead,
    });
  }, [draftKey, ui.playhead, ui.selectedClipId, ui.titleText, ui.workspacePath]);

  const { api, query, browser, previewHostRef } = useEditorSession({
    host,
    layout,
    workspaceId,
    projectId,
    workspaceName,
    store,
    ui,
  });

  if (layout.platform !== "web" || !browser) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={{ padding: 16, gap: 10 }}>
        <Text style={styles.title}>{workspaceName}</Text>
        <Text style={styles.muted}>
          Video editing uses the desktop or browser app on the computer that owns this workspace.
          The project and its agent operations remain available there.
        </Text>
      </ScrollView>
    );
  }

  if (!api) {
    return (
      <View style={[styles.screen, { padding: 16, gap: 8 }]}>
        <Text style={styles.title}>{workspaceName}</Text>
        <Text style={styles.muted}>
          {query.isError
            ? "VIDEO_EDITOR_UNAVAILABLE: Check owner access and the workspace."
            : "Loading the video projectâ€¦"}
        </Text>
        {query.isError ? (
          <Pressable style={styles.button} onPress={() => void query.refetch()}>
            <Text style={styles.buttonText}>Retry</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  return (
    <EditorThemeContext.Provider value={theme}>
      <TrackOpsProvider api={api}>
        <EditorShell api={api} previewHostRef={previewHostRef} refreshFailed={query.isError} />
      </TrackOpsProvider>
    </EditorThemeContext.Provider>
  );
}
