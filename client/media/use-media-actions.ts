import { useCallback, useMemo, useRef } from "react";
import type {
  EditorDocument,
  EditorOperation,
  EditorSnapshot,
  VideoAsset,
} from "../../shared/editor";
import type { BrowserWindow, DomFile } from "../dom";
import { ACCEPT, errorCode, randomId } from "../format";
import {
  blobAsFile,
  looksImportable,
  pickFile,
  pickFiles,
  probeAssetMetadata,
  uploadSelectedFile,
  type AssetUrls,
} from "../media";
import type { VideoEditorRpc } from "../rpc";
import type { EditorStore, MediaActions } from "../state";
import { THUMBNAIL_MAX_SOURCE_BYTES, makeThumbnail, pngDataUrl } from "./thumbnails";
import type { ImportQueueItem, RecordedClip } from "./types";

interface QueuedFile {
  item: ImportQueueItem;
  file: DomFile;
  metadata?: { duration: number | null; width: number | null; height: number | null };
}

/** Import, relink, forget and add-to-timeline for the media bin, plus the import queue. */
export function useMediaActions(input: {
  browser: BrowserWindow | null;
  document: EditorDocument | undefined;
  scope: { projectId: string; workspaceId: string };
  rpc: VideoEditorRpc;
  store: EditorStore;
  playhead: number;
  refetch(): Promise<unknown>;
  run(label: string, action: () => Promise<EditorSnapshot>): Promise<void>;
  apply(operation: EditorOperation): void;
  assetUrls?: AssetUrls | null;
}): MediaActions {
  const { browser, document, scope, rpc, store, playhead, refetch, run, apply, assetUrls } = input;
  const {
    appendImport,
    beginImport,
    cancelImport,
    finishImport,
    forget,
    setMetadata,
    applyEdit,
    importWorkspace,
    getEditor,
    getThumbnail,
    setThumbnail,
  } = rpc;
  const pending = useRef<QueuedFile[]>([]);
  const running = useRef(false);
  const skipped = useRef(0);
  const thumbnails = useRef(new Map<string, Promise<string | null>>());
  const thumbnailChain = useRef<Promise<unknown>>(Promise.resolve());

  const patchItem = useCallback(
    (id: string, patch: Partial<ImportQueueItem>) => {
      store.set((state) => ({
        importQueue: state.importQueue.map((item) =>
          item.id === id ? { ...item, ...patch } : item,
        ),
      }));
    },
    [store],
  );

  const uploadOne = useCallback(
    async (entry: QueuedFile, revision: number) => {
      if (!browser) throw new Error("VIDEO_EDITOR_WEB_ONLY");
      return uploadSelectedFile({
        browser,
        file: entry.file,
        scope,
        expectedRevision: revision,
        ...(entry.metadata ? { metadata: entry.metadata } : {}),
        begin: (request) => beginImport(request),
        append: (request) => appendImport(request),
        finish: (request) => finishImport(request),
        cancel: (request) => cancelImport(request),
        onProgress: (progress) => patchItem(entry.item.id, { progress }),
      });
    },
    [appendImport, beginImport, browser, cancelImport, finishImport, patchItem, scope],
  );

  /** A preview image for a file that was just imported, stored beside the asset. */
  const saveThumbnail = useCallback(
    async (asset: VideoAsset, file: DomFile) => {
      if (!browser || asset.kind === "audio") return;
      const url = browser.URL.createObjectURL(file);
      try {
        const data = await makeThumbnail(browser, { url, kind: asset.kind });
        if (data) await setThumbnail({ ...scope, assetId: asset.id, data });
      } catch {
        // A preview is a convenience; the import itself already succeeded.
      } finally {
        browser.URL.revokeObjectURL(url);
      }
    },
    [browser, scope, setThumbnail],
  );

  const drain = useCallback(async () => {
    if (running.current || !browser) return;
    running.current = true;
    let imported = 0;
    let failed = 0;
    const uploadWithRetry = async (entry: Parameters<typeof uploadOne>[0]) => {
      const revision = async () => (await getEditor(scope)).document.revision;
      try {
        return await uploadOne(entry, await revision());
      } catch (failure) {
        // Someone (often the agent) edited between reading the revision and finishing.
        if (errorCode(failure) !== "VIDEO_EDITOR_REVISION_CONFLICT") throw failure;
        return uploadOne(entry, await revision());
      }
    };
    try {
      while (pending.current.length > 0) {
        const entry = pending.current.shift()!;
        const remaining = pending.current.length;
        store.set({
          busy: remaining > 0 ? `Importing media (${remaining} more waiting)` : "Importing media",
          error: null,
        });
        patchItem(entry.item.id, { state: "uploading", progress: 0 });
        try {
          const result = await uploadWithRetry(entry);
          imported += 1;
          patchItem(entry.item.id, { state: "done", progress: 1 });
          await saveThumbnail(result.asset, entry.file);
          await refetch();
        } catch (failure) {
          failed += 1;
          patchItem(entry.item.id, { state: "failed", error: errorCode(failure) });
        }
      }
    } finally {
      running.current = false;
      const skippedCount = skipped.current;
      skipped.current = 0;
      const state = store.get();
      const lastFailure = [...state.importQueue]
        .toReversed()
        .find((item) => item.state === "failed");
      store.set({
        busy: null,
        notice:
          imported > 0
            ? `Imported ${imported} ${imported === 1 ? "file" : "files"}${failed > 0 ? `, ${failed} failed` : ""}${
                skippedCount > 0
                  ? `, skipped ${skippedCount} that ${skippedCount === 1 ? "is" : "are"} not video, audio or image`
                  : ""
              }.`
            : state.notice,
        error:
          failed > 0 && imported === 0
            ? (lastFailure?.error ?? "VIDEO_EDITOR_FAILED")
            : state.error,
      });
      await refetch();
    }
  }, [browser, getEditor, patchItem, refetch, saveThumbnail, scope, store, uploadOne]);

  const enqueue = useCallback(
    async (entries: Array<{ file: DomFile; metadata?: QueuedFile["metadata"] }>) => {
      if (!browser || entries.length === 0) return;
      const queued: QueuedFile[] = entries.map(({ file, metadata }) => ({
        item: { id: randomId(), name: file.name, size: file.size, state: "waiting", progress: 0 },
        file,
        ...(metadata ? { metadata } : {}),
      }));
      store.set((state) => ({
        // Finished rows are dropped when a new batch starts so the list stays about this batch.
        importQueue: [
          ...state.importQueue.filter(
            (item) => item.state === "waiting" || item.state === "uploading",
          ),
          ...queued.map((entry) => entry.item),
        ],
      }));
      pending.current.push(...queued);
      await drain();
    },
    [browser, drain, store],
  );

  const importFiles = useCallback(
    async (files: DomFile[]) => {
      const accepted = files.filter(looksImportable);
      if (accepted.length === 0) {
        if (files.length > 0) store.set({ error: "VIDEO_EDITOR_MEDIA_TYPE", notice: null });
        return;
      }
      skipped.current = files.length - accepted.length;
      if (skipped.current > 0) {
        store.set({
          notice: `Skipped ${skipped.current} file(s) that are not video, audio or image.`,
        });
      }
      await enqueue(accepted.map((file) => ({ file })));
    },
    [enqueue, store],
  );

  const importFile = useCallback(
    async (assetId?: string, kind?: VideoAsset["kind"]) => {
      if (!browser || !document) return;
      if (!assetId) {
        const files = await pickFiles(browser, ACCEPT);
        await importFiles(files);
        return;
      }
      // Relink one existing asset: single file, same asset id.
      const accept =
        kind === "video"
          ? "video/*"
          : kind === "audio"
            ? "audio/*"
            : kind === "image"
              ? "image/*"
              : ACCEPT;
      const file = await pickFile(browser, accept);
      if (!file) return;
      store.set({ busy: "Importing media", error: null, notice: null });
      try {
        const result = await uploadSelectedFile({
          browser,
          file,
          scope,
          assetId,
          expectedRevision: document.revision,
          begin: (request) => beginImport(request),
          append: (request) => appendImport(request),
          finish: (request) => finishImport(request),
          cancel: (request) => cancelImport(request),
          onProgress: (progress) =>
            store.set({ busy: `Importing media ${Math.round(progress * 100)}%` }),
        });
        store.set({ notice: `Imported ${result.asset.name}` });
        await refetch();
      } catch (failure) {
        store.set({ error: errorCode(failure) });
        await refetch();
      } finally {
        store.set({ busy: null });
      }
    },
    [
      appendImport,
      beginImport,
      browser,
      cancelImport,
      document,
      finishImport,
      importFiles,
      refetch,
      scope,
      store,
    ],
  );

  const importRecording = useCallback(
    async (recording: RecordedClip) => {
      await enqueue([
        {
          file: blobAsFile(recording.blob, recording.name, recording.mime),
          metadata: {
            duration: recording.duration,
            width: recording.width,
            height: recording.height,
          },
        },
      ]);
    },
    [enqueue],
  );

  const clearImportQueue = useCallback(() => {
    store.set((state) => ({
      importQueue: state.importQueue.filter(
        (item) => item.state === "waiting" || item.state === "uploading",
      ),
    }));
  }, [store]);

  const thumbnail = useCallback(
    (asset: VideoAsset): Promise<string | null> => {
      if (!browser || asset.kind === "audio" || asset.missing) return Promise.resolve(null);
      const key = `${scope.projectId}/${scope.workspaceId}/${asset.id}/${asset.source.kind === "store" ? asset.source.key : ""}`;
      const cached = thumbnails.current.get(key);
      if (cached) return cached;
      const task = async (): Promise<string | null> => {
        try {
          const stored = await getThumbnail({ ...scope, assetId: asset.id });
          if (stored.data) return pngDataUrl(stored.data);
        } catch {
          // fall through to making one
        }
        if (!assetUrls || asset.bytes > THUMBNAIL_MAX_SOURCE_BYTES) return null;
        try {
          const url = await assetUrls.resolve(asset);
          const data = await makeThumbnail(browser, {
            url,
            kind: asset.kind === "image" ? "image" : "video",
          });
          if (!data) return null;
          await setThumbnail({ ...scope, assetId: asset.id, data }).catch(() => undefined);
          return pngDataUrl(data);
        } catch {
          return null;
        }
      };
      // One at a time: making a preview downloads the whole asset.
      const chained = thumbnailChain.current.then(task, task);
      thumbnailChain.current = chained.catch(() => undefined);
      thumbnails.current.set(key, chained);
      return chained;
    },
    [assetUrls, browser, getThumbnail, scope, setThumbnail],
  );

  const addToTimeline = useCallback(
    (asset: VideoAsset) => {
      if (!document) return;
      const track = document.tracks.find((candidate) =>
        asset.kind === "audio" ? candidate.kind === "audio" : candidate.kind === "video",
      );
      if (!track) {
        store.set({ error: "VIDEO_EDITOR_TRACK_NOT_FOUND" });
        return;
      }
      if (asset.duration !== null || asset.kind === "image") {
        apply({ type: "add_clip", trackId: track.id, assetId: asset.id, start: playhead });
        return;
      }
      // Imported from the workspace: the server never learned the length. Measure it here,
      // record it on the asset (so the bin, trim limits and agents see it), then add the clip
      // in the same step using the revision the metadata write returned.
      void (async () => {
        const measured =
          browser && assetUrls ? await probeAssetMetadata(browser, assetUrls, asset) : null;
        if (!measured || measured.duration === null) {
          store.set({ error: "VIDEO_EDITOR_DURATION_UNKNOWN", notice: null });
          return;
        }
        const { duration, width, height } = measured;
        const revision = document.revision;
        await run("Adding to timeline", async () => {
          const recorded = await setMetadata({
            ...scope,
            assetId: asset.id,
            expectedRevision: revision,
            duration,
            ...(width !== null ? { width } : {}),
            ...(height !== null ? { height } : {}),
          });
          return applyEdit({
            ...scope,
            expectedRevision: recorded.document.revision,
            operation: {
              type: "add_clip",
              trackId: track.id,
              assetId: asset.id,
              start: playhead,
              duration: Math.floor(duration * 1000) / 1000,
            },
          });
        });
      })();
    },
    [apply, applyEdit, assetUrls, browser, document, playhead, run, scope, setMetadata, store],
  );

  const importFromWorkspace = useCallback(
    (path: string) => {
      if (!document || !path.trim()) return;
      void run("Importing workspace media", () =>
        importWorkspace({
          ...scope,
          path: path.trim(),
          expectedRevision: document.revision,
        }).then((result: { snapshot: EditorSnapshot }) => result.snapshot),
      );
    },
    [document, importWorkspace, run, scope],
  );

  const forgetAsset = useCallback(
    (asset: VideoAsset) => {
      if (!document) return;
      void run("Removing asset", () =>
        forget({ ...scope, assetId: asset.id, expectedRevision: document.revision }),
      );
    },
    [document, forget, run, scope],
  );

  return useMemo(
    () => ({
      importFile,
      importWorkspace: importFromWorkspace,
      forgetAsset,
      addToTimeline,
      importFiles,
      importRecording,
      thumbnail,
      clearImportQueue,
    }),
    [
      addToTimeline,
      clearImportQueue,
      forgetAsset,
      importFile,
      importFiles,
      importFromWorkspace,
      importRecording,
      thumbnail,
    ],
  );
}
