import { useCallback, useEffect, useMemo, useRef } from "react";
import type { EditorDocument, EditorSnapshot, ExportJobView } from "../../shared/editor";
import { exportComposition } from "./render-export";
import { base64ToBytes, type BrowserWindow } from "../dom";
import { errorCode, randomId } from "../format";
import { pickSave, uploadExportBlob, type AssetUrls } from "../media";
import type { VideoEditorRpc } from "../rpc";
import type { EditorStore, ExportActions } from "../state";
import type { ExportRequest } from "./types";

/**
 * The export flow, unchanged from the single-file panel: queue a job, claim and render
 * queued jobs while the panel is visible, heartbeat, upload, and save a finished output.
 */
export function useExportRunner(input: {
  browser: BrowserWindow | null;
  assetUrls: AssetUrls | null;
  document: EditorDocument | undefined;
  snapshot: EditorSnapshot | undefined;
  visible: boolean;
  scope: { projectId: string; workspaceId: string };
  rpc: VideoEditorRpc;
  store: EditorStore;
  exporting: string | null;
  refetch(): Promise<unknown>;
}): ExportActions {
  const { browser, assetUrls, document, snapshot, visible, scope, rpc, store, exporting, refetch } =
    input;
  const {
    appendExport,
    beginExport,
    cancelImport,
    cancelJob,
    claim,
    failExport,
    finishExport,
    heartbeat,
    inspectExport,
    readChunk,
    startExport,
  } = rpc;
  const rendererId = useMemo(() => randomId(), []);
  const abortRef = useRef<AbortController | null>(null);
  const exportingRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, [assetUrls]);

  const exportNow = useCallback(
    async (format: "webm" | "mp4", request: ExportRequest = {}) => {
      if (!document) return;
      store.set({ busy: "Queueing export", error: null, notice: null });
      try {
        const result = await startExport({
          ...scope,
          expectedRevision: document.revision,
          // Without a request this is exactly the original call: project fps, whole project.
          fps: request.fps ?? document.fps,
          format,
          ...(request.preset ? { preset: request.preset } : {}),
          ...(request.width !== undefined && request.height !== undefined
            ? { width: request.width, height: request.height }
            : {}),
          ...(request.videoBitrate !== undefined ? { videoBitrate: request.videoBitrate } : {}),
          ...(request.audioBitrate !== undefined ? { audioBitrate: request.audioBitrate } : {}),
          ...(request.range ? { range: request.range } : {}),
        });
        store.set({ notice: `Export queued (${result.job.id}).` });
        await refetch();
      } catch (failure) {
        store.set({ error: errorCode(failure) });
      } finally {
        store.set({ busy: null });
      }
    },
    [document, refetch, scope, startExport, store],
  );

  const runJob = useCallback(
    async (job: ExportJobView) => {
      if (!browser || !assetUrls || !document) return;
      if (exportingRef.current) return;
      exportingRef.current = job.id;
      store.set({ exporting: job.id, exportProgress: 0, error: null });
      const controller = new AbortController();
      abortRef.current = controller;
      let lastHeartbeat = 0;
      let lastProgress = -1;
      try {
        const claimed = await claim({ ...scope, jobId: job.id, rendererId });
        const initialHeartbeat = await heartbeat({
          ...scope,
          jobId: job.id,
          rendererId,
          progress: 0,
        });
        if (initialHeartbeat.job.status !== "rendering")
          throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");
        const extraWarnings: string[] = [];
        const used: { engine: "fast" | "realtime" } = { engine: "realtime" };
        const result = await exportComposition({
          onWarning: (message) => extraWarnings.push(message),
          onEngine: (engine) => {
            used.engine = engine;
          },
          document: claimed.document,
          resolveUrl: (asset) => assetUrls.resolve(asset),
          fps: claimed.job.fps,
          format: claimed.job.format,
          ...(claimed.job.width !== undefined && claimed.job.height !== undefined
            ? { width: claimed.job.width, height: claimed.job.height }
            : {}),
          ...(claimed.job.videoBitrate !== undefined
            ? { videoBitrate: claimed.job.videoBitrate }
            : {}),
          ...(claimed.job.audioBitrate !== undefined
            ? { audioBitrate: claimed.job.audioBitrate }
            : {}),
          ...(claimed.job.range ? { range: claimed.job.range } : {}),
          signal: controller.signal,
          browser,
          onProgress: (progress) => {
            if (progress === 1 || progress - lastProgress >= 0.02) {
              lastProgress = progress;
              store.set({ exportProgress: progress });
            }
            const now = Date.now();
            if (now - lastHeartbeat > 10_000) {
              lastHeartbeat = now;
              void heartbeat({ ...scope, jobId: job.id, rendererId, progress }).catch(
                () => undefined,
              );
            }
          },
        });
        const outputName = `${claimed.document.title.replace(/[^A-Za-z0-9._ -]+/g, "_") || "video"}.${claimed.job.format}`;
        lastProgress = -1;
        await uploadExportBlob({
          browser,
          blob: result.blob,
          name: outputName,
          mime: result.mime,
          duration: result.duration,
          scope,
          jobId: job.id,
          rendererId,
          begin: (request) => beginExport(request),
          append: (request) => appendExport(request),
          finish: (request) => finishExport(request),
          cancel: (request) => cancelImport(request),
          onProgress: (progress) => {
            if (progress === 1 || progress - lastProgress >= 0.02) {
              lastProgress = progress;
              store.set({ exportProgress: Math.max(0, Math.min(1, progress)) });
            }
            const now = Date.now();
            if (now - lastHeartbeat > 10_000) {
              lastHeartbeat = now;
              void heartbeat({ ...scope, jobId: job.id, rendererId, progress: 0.99 }).catch(
                () => undefined,
              );
            }
          },
        });
        // Stream D: audio warnings (e.g. fell back to real-time capture) stay visible.
        store.set({
          notice: [
            used.engine === "fast"
              ? "Export complete (rendered faster than real time). Save it from the export jobs list."
              : "Export complete. Save it from the export jobs list.",
            ...new Set([...(result.warnings ?? []), ...extraWarnings]),
          ].join(" "),
        });
        await refetch();
      } catch (failure) {
        const code = errorCode(failure);
        await failExport({ ...scope, jobId: job.id, rendererId, error: code }).catch(
          () => undefined,
        );
        if (code === "VIDEO_EDITOR_EXPORT_CANCELLED") store.set({ notice: "Export cancelled." });
        else store.set({ error: code });
        await refetch();
      } finally {
        abortRef.current = null;
        exportingRef.current = null;
        store.set({ exporting: null, exportProgress: null });
      }
    },
    [
      appendExport,
      assetUrls,
      beginExport,
      browser,
      cancelImport,
      claim,
      document,
      failExport,
      finishExport,
      heartbeat,
      refetch,
      rendererId,
      scope,
      store,
    ],
  );

  useEffect(() => {
    if (!snapshot || exporting || !visible) return;
    const queued = snapshot.jobs.find((job) => job.status === "queued");
    if (queued) void runJob(queued);
  }, [exporting, runJob, snapshot, visible]);

  const save = useCallback(
    async (job: ExportJobView) => {
      const output = job.output;
      if (!browser || !output) return;
      store.set({ busy: "Preparing export" });
      try {
        const chunks: ArrayBuffer[] = [];
        let offset = 0;
        for (;;) {
          const chunk = await readChunk({
            ...scope,
            key: output.key,
            offset,
            length: 768 * 1024,
          });
          if (chunk.length > 0) {
            const bytes = base64ToBytes(chunk.data, browser);
            chunks.push(bytes.slice().buffer as ArrayBuffer);
          }
          offset += chunk.length;
          if (chunk.eof) break;
        }
        const blob = new browser.Blob(chunks, { type: output.mime });
        pickSave(browser, blob, output.name);
      } catch (failure) {
        store.set({ error: errorCode(failure) });
      } finally {
        store.set({ busy: null });
      }
    },
    [browser, readChunk, scope, store],
  );

  const cancel = useCallback(
    (job: ExportJobView) => {
      if (job.id === exportingRef.current) abortRef.current?.abort();
      void cancelJob({ ...scope, jobId: job.id })
        .then(() => refetch())
        .catch((failure) => store.set({ error: errorCode(failure) }));
    },
    [cancelJob, refetch, scope, store],
  );

  const check = useCallback(
    (job: ExportJobView) => {
      void inspectExport({ ...scope, jobId: job.id }).then(() => refetch());
    },
    [inspectExport, refetch, scope],
  );

  return useMemo(
    () => ({ start: exportNow, save, cancel, check }),
    [cancel, check, exportNow, save],
  );
}
