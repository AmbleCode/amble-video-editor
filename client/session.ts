import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import type { PluginWorkspacePanelProps } from "@amble/plugin/client";
import type { EditorOperation, EditorSnapshot } from "../shared/editor";
import { setWaveformSource } from "./audio/waveform";
import { browserWindow } from "./dom";
import { useExportRunner } from "./export/use-export-runner";
import { errorCode } from "./format";
import { useMediaActions } from "./media/use-media-actions";
import { createAssetUrls } from "./media";
import { useProjectActions } from "./projects/use-project-actions";
import { usePreview } from "./preview/use-preview";
import { useVideoEditorRpc } from "./rpc";
import type { EditorApi, EditorStore, EditorUiState } from "./state";

/**
 * Wires the project query, the shared edit handler, the preview engine, the media
 * actions and the export runner into one `EditorApi` for the layout to render.
 */
export function useEditorSession(input: {
  host: PluginWorkspacePanelProps["host"];
  layout: PluginWorkspacePanelProps["layout"];
  workspaceId: string;
  projectId: string;
  workspaceName: string;
  store: EditorStore;
  ui: EditorUiState;
}) {
  const { host, layout, workspaceId, projectId, workspaceName, store, ui } = input;
  const queryClient = useQueryClient();
  const rpc = useVideoEditorRpc();
  const queryKey = useMemo(
    () => ["video-editor", host.id, projectId, workspaceId],
    [host.id, projectId, workspaceId],
  );
  // The query follows the workspace's active video project. Everything that writes uses
  // `scope`, which is pinned to the project the shown snapshot belongs to (stream F), so an
  // edit can never land in a different video project than the one on screen.
  const baseScope = useMemo(() => ({ projectId, workspaceId }), [projectId, workspaceId]);
  const browser = useMemo(() => browserWindow(), []);
  const visible = layout.visible !== false;

  const query = useQuery({
    queryKey,
    queryFn: () => rpc.getEditor(baseScope),
    retry: false,
    refetchInterval: visible ? 3_000 : false,
  });
  const snapshot = query.data;
  const document = snapshot?.document;
  const videoProjectId = snapshot?.videoProjectId ?? null;
  const scope = useMemo(
    () => (videoProjectId ? { ...baseScope, videoProjectId } : baseScope),
    [baseScope, videoProjectId],
  );
  const refetch = query.refetch;
  const clip = document?.clips.find((candidate) => candidate.id === ui.selectedClipId) ?? null;

  useEffect(() => {
    if (!visible) store.set({ playing: false });
  }, [store, visible]);

  const update = useCallback(
    (next: EditorSnapshot) => {
      // A poll that started before this write must not bring an older snapshot back.
      void queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, next);
    },
    [queryClient, queryKey],
  );

  const run = useCallback(
    async (label: string, action: () => Promise<EditorSnapshot>) => {
      store.set({ busy: label, error: null, notice: null });
      try {
        update(await action());
      } catch (failure) {
        store.set({ error: errorCode(failure) });
        await refetch();
      } finally {
        store.set({ busy: null });
      }
    },
    [refetch, store, update],
  );

  const applyEdit = rpc.applyEdit;
  const apply = useCallback(
    (operation: EditorOperation) => {
      if (!document) return;
      const revision = document.revision;
      void run("Applying edit", () =>
        applyEdit({ ...scope, expectedRevision: revision, operation }),
      );
    },
    [applyEdit, document, run, scope],
  );

  const readChunk = rpc.readChunk;
  const assetUrls = useMemo(() => {
    if (!browser) return null;
    return createAssetUrls({ browser, scope, read: (request) => readChunk(request) });
  }, [browser, readChunk, scope]);

  // Stream D: lets timeline clips decode their waveform lazily (client/audio/waveform.tsx).
  const projectAssets = document?.assets;
  useEffect(() => {
    if (!browser || !assetUrls) return;
    setWaveformSource({
      id: `${projectId}:${workspaceId}`,
      browser,
      resolve: (asset) => assetUrls.resolve(asset),
      assets: projectAssets ?? [],
    });
    return () => setWaveformSource(null);
  }, [assetUrls, browser, projectAssets, projectId, workspaceId]);

  const setPlayhead = useCallback((time: number) => store.set({ playhead: time }), [store]);
  const setPlaying = useCallback((playing: boolean) => store.set({ playing }), [store]);
  const preview = usePreview({
    browser,
    assetUrls,
    document,
    playhead: ui.playhead,
    playing: ui.playing,
    setPlayhead,
    setPlaying,
  });
  const duration = preview.duration;

  const media = useMediaActions({
    browser,
    document,
    scope,
    rpc,
    store,
    playhead: ui.playhead,
    refetch,
    run,
    apply,
    assetUrls,
  });
  const projects = useProjectActions({
    browser,
    scope,
    rpc,
    store,
    document,
    videoProjectId,
    update,
    refetch,
    run,
  });
  const exports = useExportRunner({
    browser,
    assetUrls,
    document,
    snapshot,
    visible,
    scope,
    rpc,
    store,
    exporting: ui.exporting,
    refetch,
  });

  const api: EditorApi | null = useMemo(() => {
    if (!snapshot || !document) return null;
    return {
      store,
      snapshot,
      document,
      duration,
      clip,
      workspaceName,
      compact: layout.compact,
      apply,
      run,
      undo: () =>
        void run("Undoing", () => rpc.undo({ ...scope, expectedRevision: document.revision })),
      redo: () =>
        void run("Redoing", () => rpc.redo({ ...scope, expectedRevision: document.revision })),
      refresh: () => void refetch(),
      refreshing: query.isFetching,
      select: (clipId) => store.set({ selectedClipId: clipId }),
      seek: (time) =>
        store.set({ playing: false, playhead: Math.max(0, Math.min(duration, time)) }),
      togglePlay: () => {
        const state = store.get();
        if (state.playhead >= duration) store.set({ playhead: 0 });
        store.set({ playing: !store.get().playing });
      },
      media,
      exports,
      scope,
      projects,
    };
  }, [
    apply,
    clip,
    document,
    duration,
    exports,
    layout.compact,
    media,
    projects,
    query.isFetching,
    refetch,
    rpc,
    run,
    scope,
    snapshot,
    store,
    workspaceName,
  ]);

  return { api, query, browser, previewHostRef: preview.hostRef };
}
