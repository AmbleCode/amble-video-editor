import { useCallback, useMemo } from "react";
import type { EditorDocument, EditorSnapshot, VideoAsset } from "../../shared/editor";
import {
  PACKAGE_MAX_BYTES,
  buildProjectPackage,
  packageDownloadName,
  parseProjectPackage,
  verifyPackageMedia,
} from "../../shared/package";
import { base64ToBytes, type BrowserWindow } from "../dom";
import { errorCode } from "../format";
import { pickFile, pickSave, uploadSelectedFile } from "../media";
import type { VideoEditorRpc } from "../rpc";
import type { EditorStore } from "../state";
import { exactBuffer, fileZipSource, zipEntryFile } from "./package-files";
import type { ProjectActions } from "./types";

/** Switching, creating, templating and packaging video projects of one workspace. */
export function useProjectActions(input: {
  browser: BrowserWindow | null;
  /** Includes `videoProjectId` once the first snapshot has arrived. */
  scope: { projectId: string; workspaceId: string; videoProjectId?: string };
  rpc: VideoEditorRpc;
  store: EditorStore;
  document: EditorDocument | undefined;
  videoProjectId: string | null;
  update(snapshot: EditorSnapshot): void;
  refetch(): Promise<unknown>;
  run(label: string, action: () => Promise<EditorSnapshot>): Promise<void>;
}): ProjectActions {
  const { browser, scope, rpc, store, document, videoProjectId, update, refetch, run } = input;
  const {
    applyTemplate,
    appendImport,
    beginImport,
    cancelImport,
    createProject,
    deleteProject,
    finishImport,
    importDocument,
    listProjects,
    openProject,
    readChunk,
    renameProject,
  } = rpc;
  const base = useMemo(
    () => ({ projectId: scope.projectId, workspaceId: scope.workspaceId }),
    [scope.projectId, scope.workspaceId],
  );

  /** A new project means a new timeline: selection and playhead belong to the old one. */
  const resetView = useCallback(() => {
    store.set({ selectedClipId: null, selectedClipIds: [], playhead: 0, playing: false });
  }, [store]);

  const guarded = useCallback(
    async (label: string, action: () => Promise<void>) => {
      store.set({ busy: label, error: null, notice: null });
      try {
        await action();
      } catch (failure) {
        store.set({ error: errorCode(failure) });
        await refetch().catch(() => undefined);
      } finally {
        store.set({ busy: null });
      }
    },
    [refetch, store],
  );

  const open = useCallback(
    (videoProjectIdToOpen: string) =>
      guarded("Opening project", async () => {
        const snapshot = await openProject({ ...base, videoProjectId: videoProjectIdToOpen });
        resetView();
        update(snapshot);
      }),
    [base, guarded, openProject, resetView, update],
  );

  const create = useCallback(
    (details: { title?: string; templateId?: string }) =>
      guarded("Creating project", async () => {
        const result = await createProject({
          ...base,
          ...(details.title ? { title: details.title } : {}),
          ...(details.templateId ? { templateId: details.templateId } : {}),
          activate: true,
        });
        resetView();
        update(result.snapshot);
      }),
    [base, createProject, guarded, resetView, update],
  );

  const rename = useCallback(
    (videoProjectIdToRename: string, title: string) =>
      guarded("Renaming project", async () => {
        await renameProject({ ...base, videoProjectId: videoProjectIdToRename, title });
        await refetch();
      }),
    [base, guarded, refetch, renameProject],
  );

  const remove = useCallback(
    (videoProjectIdToRemove: string) =>
      guarded("Deleting project", async () => {
        await deleteProject({ ...base, videoProjectId: videoProjectIdToRemove });
        resetView();
        await refetch();
      }),
    [base, deleteProject, guarded, refetch, resetView],
  );

  const applyTemplateById = useCallback(
    async (templateId: string) => {
      if (!document) return;
      await run("Applying template", () =>
        applyTemplate({
          ...scope,
          templateId,
          expectedRevision: document.revision,
          applyCanvas: true,
        }),
      );
    },
    [applyTemplate, document, run, scope],
  );

  const exportPackage = useCallback(
    () =>
      guarded("Preparing package", async () => {
        if (!browser || !document) return;
        const assets = document.assets.filter((asset) => asset.source.kind === "store");
        const known = assets.reduce((total, asset) => total + asset.bytes, 0);
        if (known > PACKAGE_MAX_BYTES * 0.97) throw new Error("VIDEO_EDITOR_PACKAGE_LIMIT");
        const media: Array<{ asset: VideoAsset; parts: Uint8Array[] | null }> = [];
        let done = 0;
        for (const asset of document.assets) {
          if (asset.source.kind !== "store" || asset.missing) {
            media.push({ asset, parts: null });
            continue;
          }
          const parts: Uint8Array[] = [];
          let offset = 0;
          for (;;) {
            const chunk = await readChunk({
              ...scope,
              key: asset.source.key,
              offset,
              length: 768 * 1024,
            });
            if (chunk.length > 0) parts.push(base64ToBytes(chunk.data, browser));
            offset += chunk.length;
            done += chunk.length;
            store.set({
              busy: `Preparing package ${Math.min(99, Math.round((done / Math.max(1, known)) * 100))}%`,
            });
            if (chunk.eof) break;
          }
          media.push({ asset: { ...asset, bytes: offset }, parts });
        }
        const built = buildProjectPackage({
          document,
          exportedAt: new Date().toISOString(),
          media,
        });
        const blob = new browser.Blob(built.parts.map(exactBuffer), { type: "application/zip" });
        pickSave(browser, blob, packageDownloadName(document.title));
        const missing = built.omitted.length;
        store.set({
          notice: `Package saved (${(built.bytes / 1024 / 1024).toFixed(1)} MiB)${
            missing > 0
              ? `; ${missing} missing ${missing === 1 ? "file was" : "files were"} left out.`
              : "."
          }`,
        });
      }),
    [browser, document, guarded, readChunk, scope, store],
  );

  const importPackage = useCallback(
    () =>
      guarded("Reading package", async () => {
        if (!browser) return;
        const file = await pickFile(browser, ".zip,application/zip");
        if (!file) return;
        const parsed = await parseProjectPackage(fileZipSource(file));
        await verifyPackageMedia(parsed, (done, total) =>
          store.set({ busy: `Checking package ${Math.round((done / Math.max(1, total)) * 100)}%` }),
        );
        const created = await createProject({
          ...base,
          title: parsed.document.title,
          activate: true,
        });
        resetView();
        update(created.snapshot);
        const target = { ...base, videoProjectId: created.videoProjectId };
        try {
          let revision = created.snapshot.document.revision;
          const mapping: Array<{ from: string; to: string | null }> = [];
          let index = 0;
          for (const item of parsed.media) {
            index += 1;
            if (!item.entry) {
              mapping.push({ from: item.asset.id, to: null });
              continue;
            }
            const entryFile = zipEntryFile(
              parsed.source,
              item.entry,
              item.asset.name,
              item.asset.mime,
            );
            const result = await uploadSelectedFile({
              browser,
              file: entryFile,
              scope: target,
              expectedRevision: revision,
              metadata: {
                duration: item.asset.duration,
                width: item.asset.width,
                height: item.asset.height,
              },
              begin: (request) => rpc.beginImport(request),
              append: (request) => appendImport(request),
              finish: (request) => finishImport(request),
              cancel: (request) => cancelImport(request),
              onProgress: (progress) =>
                store.set({
                  busy: `Importing package: file ${index} of ${parsed.media.length} (${Math.round(progress * 100)}%)`,
                }),
            });
            revision = result.revision;
            mapping.push({ from: item.asset.id, to: result.asset.id });
          }
          const snapshot = await importDocument({
            ...target,
            expectedRevision: revision,
            document: parsed.document,
            assets: mapping,
          });
          update(snapshot);
          const missing = mapping.filter((entry) => entry.to === null).length;
          store.set({
            notice: `Imported "${snapshot.document.title}"${
              missing > 0
                ? `; ${missing} missing ${missing === 1 ? "file needs" : "files need"} relinking.`
                : "."
            }`,
          });
        } catch (failure) {
          // Do not leave a half-imported project behind.
          await deleteProject({ ...base, videoProjectId: created.videoProjectId }).catch(
            () => undefined,
          );
          await refetch().catch(() => undefined);
          throw failure;
        }
      }),
    [
      appendImport,
      base,
      browser,
      cancelImport,
      createProject,
      deleteProject,
      finishImport,
      guarded,
      importDocument,
      refetch,
      resetView,
      rpc,
      store,
      update,
    ],
  );

  const list = useCallback(() => listProjects(base), [base, listProjects]);

  return useMemo(
    () => ({
      list,
      open,
      create,
      rename,
      remove,
      applyTemplate: applyTemplateById,
      exportPackage,
      importPackage,
      activeId: videoProjectId,
    }),
    [
      applyTemplateById,
      create,
      exportPackage,
      importPackage,
      list,
      open,
      remove,
      rename,
      videoProjectId,
    ],
  );
}
