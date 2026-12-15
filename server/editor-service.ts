import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PluginHandlerContext } from "@amble/plugin/server";
import {
  VIDEO_EDITOR_MAX_DURATION,
  VIDEO_EDITOR_MAX_EXPORT_SECONDS,
  VIDEO_EDITOR_MAX_JOBS,
  VIDEO_EDITOR_MAX_PROJECT_BYTES,
  applyEditorOperation,
  projectDuration,
  effectiveExportStatus,
  type EditorActor,
  type EditorDocument,
  type EditorOperation,
  type EditorSnapshot,
  type ExportJob,
  type ExportJobView,
  type ExportOutput,
  type VideoAsset,
} from "../shared/editor";
import {
  exportPresetById,
  resolveExportOptions,
  type ExportOptionsInput,
} from "../shared/export-options";
import { parsePackageDocument } from "../shared/package";
import { applyTemplate, listTemplates, templateById } from "../shared/templates";
import type { VideoEditorProjectScope } from "./scope";
import { MediaStore } from "./media-store";
import { ProjectStore, type ProjectStoreDependencies } from "./project-store";

const WORKSPACE_READ_LIMIT = 16 * 1024 * 1024;

export interface VideoEditorServiceDependencies {
  projectStore: ProjectStore;
  mediaStore: MediaStore;
  now?: () => string;
  id?: () => string;
}

export interface ExportJobResult {
  job: ExportJobView;
}

function jobView(job: ExportJob, now: number): ExportJobView {
  return { ...job, status: effectiveExportStatus(job, now) };
}

function mediaKind(mime: string, name: string): VideoAsset["kind"] | null {
  const extension = path.extname(name).toLowerCase();
  if (
    mime.startsWith("video/") ||
    [".mp4", ".m4v", ".webm", ".mov", ".ogv", ".mkv"].includes(extension)
  )
    return "video";
  if (
    mime.startsWith("audio/") ||
    [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac"].includes(extension)
  )
    return "audio";
  if (
    mime.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"].includes(extension)
  )
    return "image";
  return null;
}

function scopeKey(scope: VideoEditorProjectScope): string {
  return `${scope.projectId}\u0000${scope.workspaceId}`;
}

function safeDuration(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export class VideoEditorService {
  private readonly projects: ProjectStore;
  private readonly media: MediaStore;
  private readonly now: () => string;
  private readonly id: () => string;
  private readonly exportDurations = new Map<string, number>();

  constructor(dependencies: VideoEditorServiceDependencies) {
    this.projects = dependencies.projectStore;
    this.media = dependencies.mediaStore;
    this.now = dependencies.now ?? (() => new Date().toISOString());
    this.id = dependencies.id ?? randomUUID;
  }

  private nowMs(): number {
    const value = Date.parse(this.now());
    return Number.isFinite(value) ? value : Date.now();
  }

  /**
   * The video projects the earlier editor saved for a workspace that hold something. Reads
   * only: an untouched workspace is left without files.
   */
  async earlierProjects(scope: VideoEditorProjectScope): Promise<{
    active: string;
    projects: { id: string; title: string; updatedAt: string }[];
    read(id: string): Promise<EditorDocument>;
  }> {
    const listed = await this.projects.listVideoProjects(scope);
    return {
      active: listed.active,
      projects: listed.projects
        .filter((project) => !project.error && (project.assets > 0 || project.clips > 0))
        .map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
      read: async (id) =>
        (await this.projects.readProject({ ...scope, videoProjectId: id })).document,
    };
  }

  /** The one media store, shared with the framed editor's storage. */
  get mediaStore(): MediaStore {
    return this.media;
  }

  private async selected(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
  ): Promise<void> {
    const workspace = await context.paseo.workspaces.ref(scope.workspaceId).refresh();
    if (
      !workspace ||
      workspace.id !== scope.workspaceId ||
      workspace.projectId !== scope.projectId ||
      workspace.archivingAt
    ) {
      throw new Error("VIDEO_EDITOR_SCOPE_DENIED: Select an active workspace in this project.");
    }
  }

  /** Rejects a foreign, missing or archived workspace; for read-only handlers with static output. */
  async authorize(scope: VideoEditorProjectScope, context: PluginHandlerContext): Promise<void> {
    await this.selected(scope, context);
  }

  async snapshot(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.snapshot(scope);
  }

  async apply(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    expectedRevision: number,
    actor: EditorActor,
    operation: EditorOperation,
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.apply(scope, expectedRevision, actor, (document) =>
      applyEditorOperation(document, operation, {
        now: this.now(),
        actor,
        id: () => this.id(),
      }),
    );
  }

  async undo(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    expectedRevision: number,
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.undo(scope, expectedRevision);
  }

  async redo(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    expectedRevision: number,
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.redo(scope, expectedRevision);
  }

  async importWorkspaceMedia(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    expectedRevision: number,
    filePath: string,
  ): Promise<{ snapshot: EditorSnapshot; asset: VideoAsset }> {
    await this.selected(scope, context);
    const files = context.paseo.files;
    if (!files) throw new Error("VIDEO_EDITOR_UPDATE_REQUIRED");
    const name = path.basename(filePath.replace(/\\/g, "/"));
    const file = await files.read({
      ...scope,
      path: filePath,
      maxBytes: WORKSPACE_READ_LIMIT,
    });
    if (file.size > WORKSPACE_READ_LIMIT || file.bytes.byteLength > WORKSPACE_READ_LIMIT)
      throw new Error("VIDEO_EDITOR_IMPORT_LIMIT");
    const kind = mediaKind(file.mime, name);
    if (!kind) throw new Error("VIDEO_EDITOR_MEDIA_TYPE");
    const project = await this.projects.readProject(scope);
    this.assertProjectBytes(project.document, file.bytes.byteLength);
    const assetId = `asset_${this.id().replace(/-/g, "")}`;
    const storedName = MediaStore.safeName(name).slice(0, 200);
    const key = `assets/${assetId}/${storedName}`;
    await this.media.write(key, file.bytes);
    const asset: VideoAsset = {
      id: assetId,
      kind,
      name: storedName,
      mime: (file.mime || "application/octet-stream").slice(0, 100),
      bytes: file.bytes.byteLength,
      duration: null,
      width: null,
      height: null,
      missing: false,
      source: { kind: "store", key },
    };
    const snapshot = await this.projects.apply(scope, expectedRevision, "agent", (document) => ({
      document: this.withAsset(document, asset),
      label: `Import ${name}`,
      changed: true,
    }));
    return { snapshot, asset };
  }

  private assertProjectBytes(document: EditorDocument, bytes: number, replacing?: string): void {
    let total = 0;
    for (const asset of document.assets) {
      if (asset.id !== replacing) total += asset.bytes;
    }
    if (total + bytes > VIDEO_EDITOR_MAX_PROJECT_BYTES)
      throw new Error("VIDEO_EDITOR_IMPORT_LIMIT");
  }

  private withAsset(document: EditorDocument, asset: VideoAsset): EditorDocument {
    if (document.assets.length >= 100) throw new Error("VIDEO_EDITOR_ASSET_LIMIT");
    this.assertProjectBytes(document, asset.bytes);
    return {
      ...document,
      revision: document.revision + 1,
      updatedAt: this.now(),
      assets: [...document.assets, asset],
    };
  }

  async beginMediaImport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    input: {
      name: string;
      mime: string;
      bytes: number;
      assetId?: string;
    },
  ): Promise<{ uploadId: string; offset: number }> {
    await this.selected(scope, context);
    const current = await this.projects.readProject(scope);
    if (input.assetId) {
      const asset = current.document.assets.find((candidate) => candidate.id === input.assetId);
      if (!asset || asset.source.kind !== "store") throw new Error("VIDEO_EDITOR_ASSET_NOT_FOUND");
      this.assertProjectBytes(current.document, input.bytes, asset.id);
      const upload = await this.media.beginRelink({
        scopeKey: scopeKey(scope),
        key: asset.source.key,
        name: input.name,
        bytes: input.bytes,
      });
      return { uploadId: upload.uploadId, offset: upload.offset };
    }
    this.assertProjectBytes(current.document, input.bytes);
    const assetId = `asset_${this.id().replace(/-/g, "")}`;
    const upload = await this.media.beginAsset({
      scopeKey: scopeKey(scope),
      assetId,
      name: input.name,
      bytes: input.bytes,
    });
    return { uploadId: upload.uploadId, offset: upload.offset };
  }

  async appendMediaImport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    uploadId: string,
    data: string,
  ): Promise<{ received: number }> {
    await this.selected(scope, context);
    return { received: await this.media.append({ scopeKey: scopeKey(scope), uploadId, data }) };
  }

  async finishMediaImport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    input: {
      uploadId: string;
      expectedRevision: number;
      mime?: string;
      duration?: number | null;
      width?: number | null;
      height?: number | null;
    },
  ): Promise<{ snapshot: EditorSnapshot; asset: VideoAsset }> {
    await this.selected(scope, context);
    const result = await this.media.finish({ scopeKey: scopeKey(scope), uploadId: input.uploadId });
    const assetId = result.key.split("/")[1];
    if (!assetId) throw new Error("VIDEO_EDITOR_MEDIA_KEY");
    const project = await this.projects.readProject(scope);
    const existing = project.document.assets.find((asset) => asset.id === assetId);
    const name =
      project.document.assets.find((asset) => asset.id === assetId)?.name ??
      path.basename(result.key);
    const mime = existing?.mime ?? input.mime ?? "application/octet-stream";
    const kind = mediaKind(mime, name);
    if (!kind) throw new Error("VIDEO_EDITOR_MEDIA_TYPE");
    const asset: VideoAsset = {
      id: assetId,
      kind,
      name,
      mime,
      bytes: result.bytes,
      duration: safeDuration(input.duration) ?? existing?.duration ?? null,
      width: input.width ?? existing?.width ?? null,
      height: input.height ?? existing?.height ?? null,
      missing: false,
      source: { kind: "store", key: result.key },
    };
    const snapshot = existing
      ? await this.projects.apply(scope, input.expectedRevision, "manual", (document) => {
          this.assertProjectBytes(document, asset.bytes, assetId);
          return {
            document: {
              ...document,
              revision: document.revision + 1,
              updatedAt: this.now(),
              assets: document.assets.map((candidate) =>
                candidate.id === assetId ? asset : candidate,
              ),
            },
            label: `Relink ${asset.name}`,
            changed: true,
          };
        })
      : await this.projects.apply(scope, input.expectedRevision, "manual", (document) => ({
          document: this.withAsset(document, asset),
          label: `Import ${asset.name}`,
          changed: true,
        }));
    return { snapshot, asset };
  }

  async cancelMediaImport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    uploadId: string,
  ): Promise<{ cancelled: boolean }> {
    await this.selected(scope, context);
    return { cancelled: await this.media.cancel({ scopeKey: scopeKey(scope), uploadId }) };
  }

  async readMediaChunk(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    key: string,
    offset: number,
    length: number,
  ): Promise<{ data: string; offset: number; length: number; eof: boolean }> {
    await this.selected(scope, context);
    const project = await this.projects.readProject(scope);
    const asset = project.document.assets.some(
      (candidate) => candidate.source.kind === "store" && candidate.source.key === key,
    );
    const output = project.jobs.some((job) => job.output?.key === key);
    if (!asset && !output) throw new Error("VIDEO_EDITOR_MEDIA_KEY");
    return this.media.readChunk(key, offset, length);
  }

  async forgetAsset(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    expectedRevision: number,
    assetId: string,
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.apply(scope, expectedRevision, "manual", (document) => {
      const asset = document.assets.find((candidate) => candidate.id === assetId);
      if (!asset) throw new Error("VIDEO_EDITOR_ASSET_NOT_FOUND");
      if (document.clips.some((clip) => clip.kind === "media" && clip.assetId === assetId))
        throw new Error("VIDEO_EDITOR_ASSET_IN_USE");
      return {
        document: {
          ...document,
          revision: document.revision + 1,
          updatedAt: this.now(),
          assets: document.assets.filter((candidate) => candidate.id !== assetId),
        },
        label: `Remove ${asset.name} from project`,
        changed: true,
      };
    });
  }

  /**
   * Record browser-measured metadata on a stored asset. Fills only fields that are still
   * null (workspace imports), so a value recorded at import is never overwritten. Same
   * revision/history path and scope check as the other media edits.
   */
  async setAssetMetadata(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    expectedRevision: number,
    assetId: string,
    metadata: { duration?: number; width?: number; height?: number },
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    const { duration, width, height } = metadata;
    if (
      duration !== undefined &&
      !(Number.isFinite(duration) && duration > 0 && duration <= VIDEO_EDITOR_MAX_DURATION)
    )
      throw new Error("VIDEO_EDITOR_TIME");
    for (const side of [width, height]) {
      if (side !== undefined && !(Number.isInteger(side) && side >= 1 && side <= 16_384))
        throw new Error("VIDEO_EDITOR_MEDIA_RANGE");
    }
    return this.projects.apply(scope, expectedRevision, "manual", (document) => {
      const asset = document.assets.find((candidate) => candidate.id === assetId);
      if (!asset) throw new Error("VIDEO_EDITOR_ASSET_NOT_FOUND");
      const next: VideoAsset = {
        ...asset,
        duration:
          asset.duration === null && asset.kind !== "image" ? (duration ?? null) : asset.duration,
        width: asset.width === null ? (width ?? null) : asset.width,
        height: asset.height === null ? (height ?? null) : asset.height,
      };
      const changed =
        next.duration !== asset.duration ||
        next.width !== asset.width ||
        next.height !== asset.height;
      if (!changed) return { document, label: `Measure ${asset.name}`, changed: false };
      return {
        document: {
          ...document,
          revision: document.revision + 1,
          updatedAt: this.now(),
          assets: document.assets.map((candidate) => (candidate.id === assetId ? next : candidate)),
        },
        label: `Measure ${asset.name}`,
        changed: true,
      };
    });
  }

  async startExport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    input: { expectedRevision: number; format: "webm" | "mp4" } & ExportOptionsInput,
  ): Promise<{ job: ExportJob; message: string }> {
    await this.selected(scope, context);
    return this.projects
      .update(scope, (project) => {
        if (project.document.revision !== input.expectedRevision)
          throw new Error("VIDEO_EDITOR_REVISION_CONFLICT");
        const whole = projectDuration(project.document);
        if (whole < 0.02) throw new Error("VIDEO_EDITOR_EXPORT_EMPTY");
        // Validated before the busy check so a bad request is reported as what it is.
        const options = resolveExportOptions(input, {
          width: project.document.width,
          height: project.document.height,
          fps: project.document.fps,
          duration: whole,
        });
        const duration = options.duration;
        if (duration > VIDEO_EDITOR_MAX_EXPORT_SECONDS)
          throw new Error("VIDEO_EDITOR_EXPORT_LIMIT");
        const now = this.nowMs();
        const active = project.jobs.find((job) => {
          const status = effectiveExportStatus(job, now);
          return status === "queued" || status === "rendering" || status === "unknown";
        });
        if (active) throw new Error("VIDEO_EDITOR_EXPORT_BUSY");
        const timestamp = this.now();
        const job: ExportJob = {
          id: `export_${this.id().replace(/-/g, "")}`,
          status: "queued",
          revision: project.document.revision,
          fps: options.fps,
          format: input.format,
          ...(options.preset ? { preset: options.preset } : {}),
          // Stored only when asked for, so a plain request produces the original job shape.
          ...(input.width !== undefined || exportPresetById(options.preset ?? "")?.width
            ? { width: options.width, height: options.height }
            : {}),
          ...(options.videoBitrate !== undefined ? { videoBitrate: options.videoBitrate } : {}),
          ...(options.audioBitrate !== undefined ? { audioBitrate: options.audioBitrate } : {}),
          ...(options.range ? { range: options.range } : {}),
          createdAt: timestamp,
          updatedAt: timestamp,
          claimedBy: null,
          progress: null,
          output: null,
          error: null,
        };
        project.jobs.push(job);
        this.prune(project.jobs);
        return;
      })
      .then(async () => {
        const project = await this.projects.readProject(scope);
        const job = project.jobs[project.jobs.length - 1];
        if (!job) throw new Error("VIDEO_EDITOR_EXPORT_FAILED");
        return {
          job,
          message:
            "Export queued. The open main-panel editor renders it; poll get_video_export before retrying.",
        };
      });
  }

  private prune(jobs: ExportJob[]): void {
    while (jobs.length > VIDEO_EDITOR_MAX_JOBS) {
      const index = jobs.findIndex(
        (job) =>
          job.status === "completed" || job.status === "failed" || job.status === "cancelled",
      );
      if (index < 0) break;
      jobs.splice(index, 1);
    }
  }

  async getExport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    jobId: string,
  ): Promise<ExportJobResult> {
    await this.selected(scope, context);
    const project = await this.projects.readProject(scope);
    const job = project.jobs.find((candidate) => candidate.id === jobId);
    if (!job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    return { job: jobView(job, this.nowMs()) };
  }

  async cancelExport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    jobId: string,
  ): Promise<ExportJobResult> {
    await this.selected(scope, context);
    const output: { job?: ExportJobView } = {};
    await this.projects.update(scope, (project) => {
      const job = project.jobs.find((candidate) => candidate.id === jobId);
      if (!job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
      if (job.status !== "completed") {
        job.status = "cancelled";
        job.claimedBy = null;
        job.updatedAt = this.now();
        job.error = null;
      }
      output.job = jobView(job, this.nowMs());
    });
    if (!output.job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    return { job: output.job };
  }

  async claimExport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    jobId: string,
    rendererId: string,
  ): Promise<{ job: ExportJobView; document: EditorDocument }> {
    await this.selected(scope, context);
    const output: { job?: ExportJobView; document?: EditorDocument } = {};
    let stale = false;
    await this.projects.update(scope, (project) => {
      const job = project.jobs.find((candidate) => candidate.id === jobId);
      if (!job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
      if (job.status !== "queued") throw new Error("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
      if (job.revision !== project.document.revision) {
        job.status = "failed";
        job.error = "VIDEO_EDITOR_EXPORT_STALE";
        job.updatedAt = this.now();
        stale = true;
        return;
      }
      job.status = "rendering";
      job.claimedBy = rendererId;
      job.updatedAt = this.now();
      job.progress = 0;
      output.job = jobView(job, this.nowMs());
      output.document = project.document;
    });
    if (stale) throw new Error("VIDEO_EDITOR_EXPORT_STALE");
    if (!output.job || !output.document) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    return { job: output.job, document: output.document };
  }

  async heartbeatExport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    jobId: string,
    rendererId: string,
    progress: number,
  ): Promise<ExportJobResult> {
    await this.selected(scope, context);
    const output: { job?: ExportJobView } = {};
    await this.projects.update(scope, (project) => {
      const job = project.jobs.find((candidate) => candidate.id === jobId);
      if (!job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
      if (job.status !== "rendering" || job.claimedBy !== rendererId)
        throw new Error("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
      job.status = "rendering";
      job.progress = progress;
      job.updatedAt = this.now();
      output.job = jobView(job, this.nowMs());
    });
    if (!output.job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    return { job: output.job };
  }

  async beginExportUpload(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    input: {
      jobId: string;
      rendererId: string;
      name: string;
      mime: string;
      bytes: number;
      duration: number;
    },
  ): Promise<{ uploadId: string }> {
    await this.selected(scope, context);
    const project = await this.projects.readProject(scope);
    const job = project.jobs.find((candidate) => candidate.id === input.jobId);
    if (!job || job.status !== "rendering" || job.claimedBy !== input.rendererId)
      throw new Error("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
    const upload = await this.media.beginExport({
      scopeKey: scopeKey(scope),
      jobId: input.jobId,
      name: input.name,
      bytes: input.bytes,
    });
    this.exportDurations.set(upload.uploadId, input.duration);
    return { uploadId: upload.uploadId };
  }

  async appendExportChunk(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    uploadId: string,
    data: string,
  ): Promise<{ received: number }> {
    await this.selected(scope, context);
    return { received: await this.media.append({ scopeKey: scopeKey(scope), uploadId, data }) };
  }

  async finishExportUpload(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    uploadId: string,
    rendererId: string,
  ): Promise<ExportJobResult> {
    await this.selected(scope, context);
    const duration = this.exportDurations.get(uploadId);
    const result = await this.media.finish({ scopeKey: scopeKey(scope), uploadId });
    this.exportDurations.delete(uploadId);
    const jobId = result.key.split("/")[1];
    if (!jobId) throw new Error("VIDEO_EDITOR_MEDIA_KEY");
    const output: { job?: ExportJobView } = {};
    await this.projects.update(scope, (project) => {
      const job = project.jobs.find((candidate) => candidate.id === jobId);
      if (!job || job.status !== "rendering" || job.claimedBy !== rendererId) {
        // Cancelled or superseded while uploading: do not leave an unreferenced file.
        void this.media.remove(result.key).catch(() => undefined);
        throw new Error("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
      }
      const rendered: ExportOutput = {
        key: result.key,
        name: path.basename(result.key),
        mime: job.format === "mp4" ? "video/mp4" : "video/webm",
        bytes: result.bytes,
        duration: duration ?? 0.02,
      };
      job.status = "completed";
      job.progress = 1;
      job.output = rendered;
      job.updatedAt = this.now();
      output.job = jobView(job, this.nowMs());
    });
    if (!output.job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    return { job: output.job };
  }

  // -----------------------------------------------------------------------------------
  // Stream F: video projects, templates, history, thumbnails, package import

  async listVideoProjects(scope: VideoEditorProjectScope, context: PluginHandlerContext) {
    await this.selected(scope, context);
    return this.projects.listVideoProjects(scope);
  }

  async createVideoProject(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    input: { title?: string | undefined; templateId?: string | undefined; activate: boolean },
  ) {
    await this.selected(scope, context);
    if (input.templateId && !templateById(input.templateId))
      throw new Error("VIDEO_EDITOR_TEMPLATE_NOT_FOUND");
    const templateId = input.templateId;
    return this.projects.createVideoProject(scope, {
      title: input.title,
      activate: input.activate,
      ...(templateId
        ? {
            initialize: (document: EditorDocument) => {
              const result = applyTemplate(document, templateId, {
                now: this.now(),
                actor: "manual",
                id: () => this.id(),
              });
              return { document: result.document, label: result.label };
            },
          }
        : {}),
    });
  }

  async openVideoProject(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    videoProjectId: string,
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.openVideoProject(scope, videoProjectId);
  }

  async renameVideoProject(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    videoProjectId: string,
    title: string,
  ) {
    await this.selected(scope, context);
    await this.projects.apply({ ...scope, videoProjectId }, null, "manual", (document) =>
      applyEditorOperation(
        document,
        { type: "set_document", title },
        { now: this.now(), actor: "manual", id: () => this.id() },
      ),
    );
    return this.projects.listVideoProjects(scope);
  }

  async deleteVideoProject(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    videoProjectId: string,
  ) {
    await this.selected(scope, context);
    const removed = await this.projects.deleteVideoProject(scope, videoProjectId);
    // Best effort: a missing or already-removed file is not an error.
    await Promise.all(
      removed.mediaKeys.map((key) => this.media.remove(key).catch(() => undefined)),
    );
    return this.projects.listVideoProjects(scope);
  }

  listTemplates() {
    return { templates: listTemplates() };
  }

  async applyTemplate(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    input: {
      templateId: string;
      expectedRevision: number;
      start?: number | undefined;
      applyCanvas: boolean;
    },
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.apply(scope, input.expectedRevision, "agent", (document) =>
      applyTemplate(
        document,
        input.templateId,
        { now: this.now(), actor: "agent", id: () => this.id() },
        {
          ...(input.start !== undefined ? { start: input.start } : {}),
          applyCanvas: input.applyCanvas,
        },
      ),
    );
  }

  async getHistory(scope: VideoEditorProjectScope, context: PluginHandlerContext) {
    await this.selected(scope, context);
    return this.projects.listHistory(scope);
  }

  async jumpHistory(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    expectedRevision: number,
    steps: number,
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    return this.projects.jump(scope, expectedRevision, steps);
  }

  async setAssetThumbnail(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    assetId: string,
    data: string,
  ): Promise<{ stored: boolean }> {
    await this.selected(scope, context);
    const project = await this.projects.readProject(scope);
    const asset = project.document.assets.find((candidate) => candidate.id === assetId);
    if (!asset || asset.source.kind !== "store") throw new Error("VIDEO_EDITOR_ASSET_NOT_FOUND");
    const bytes = Buffer.from(data, "base64");
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (
      bytes.byteLength < 16 ||
      bytes.byteLength > 96 * 1024 ||
      !png.every((value, index) => bytes[index] === value)
    )
      throw new Error("VIDEO_EDITOR_THUMBNAIL_INVALID");
    await this.media.write(`assets/${asset.id}/.thumbnail.png`, bytes);
    return { stored: true };
  }

  async getAssetThumbnail(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    assetId: string,
  ): Promise<{ data: string | null }> {
    await this.selected(scope, context);
    const project = await this.projects.readProject(scope);
    if (!project.document.assets.some((candidate) => candidate.id === assetId))
      throw new Error("VIDEO_EDITOR_ASSET_NOT_FOUND");
    try {
      const chunk = await this.media.readChunk(`assets/${assetId}/.thumbnail.png`, 0, 96 * 1024);
      return { data: chunk.data };
    } catch {
      return { data: null };
    }
  }

  /**
   * Finishes a package import. The panel has already created an empty project and uploaded
   * each media file into it through the normal import calls (which assigned new asset ids).
   * This replaces the project content with the package document, mapping every package asset
   * id to the uploaded asset (or to a new "missing, relink" placeholder). Clip and track ids
   * are kept: they are only unique inside one project.
   */
  async importVideoDocument(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    input: {
      expectedRevision: number;
      document: unknown;
      assets: ReadonlyArray<{ from: string; to: string | null }>;
    },
  ): Promise<EditorSnapshot> {
    await this.selected(scope, context);
    const packaged = parsePackageDocument(input.document);
    const mapping = new Map<string, string | null>();
    for (const entry of input.assets) {
      if (mapping.has(entry.from)) throw new Error("VIDEO_EDITOR_PACKAGE_INVALID");
      mapping.set(entry.from, entry.to);
    }
    if (
      mapping.size !== packaged.assets.length ||
      packaged.assets.some((asset) => !mapping.has(asset.id))
    )
      throw new Error("VIDEO_EDITOR_PACKAGE_INVALID");
    await this.projects.apply(scope, input.expectedRevision, "manual", (current) => {
      const used = new Set<string>();
      const idByOld = new Map<string, string>();
      const assets: VideoAsset[] = [];
      for (const asset of packaged.assets) {
        const target = mapping.get(asset.id) ?? null;
        if (target !== null) {
          const uploaded = current.assets.find((candidate) => candidate.id === target);
          if (
            !uploaded ||
            used.has(target) ||
            uploaded.kind !== asset.kind ||
            uploaded.source.kind !== "store"
          )
            throw new Error("VIDEO_EDITOR_PACKAGE_INVALID");
          used.add(target);
          idByOld.set(asset.id, target);
          assets.push({
            ...uploaded,
            duration: uploaded.duration ?? asset.duration,
            width: uploaded.width ?? asset.width,
            height: uploaded.height ?? asset.height,
          });
          continue;
        }
        // The package had no bytes for this asset: keep the clips, mark it missing.
        const id = `asset_${this.id().replace(/-/g, "")}`;
        const name = MediaStore.safeName(asset.name).slice(0, 200);
        idByOld.set(asset.id, id);
        assets.push({
          ...asset,
          id,
          name,
          missing: true,
          source: { kind: "store", key: `assets/${id}/${name}` },
        });
      }
      const clips = packaged.clips.map((clip) =>
        clip.kind === "media"
          ? { ...clip, assetId: idByOld.get(clip.assetId) ?? clip.assetId }
          : clip,
      );
      const next: EditorDocument = {
        ...packaged,
        assets,
        clips,
        revision: current.revision + 1,
        updatedAt: this.now(),
      };
      this.assertProjectBytes(next, 0);
      return { document: next, label: "Import project package", changed: true };
    });
    // A freshly imported project starts with a clean history, not one step per upload.
    return this.projects.update(scope, (project) => {
      project.past = [];
      project.future = [];
    });
  }

  async dispose(): Promise<void> {
    await this.media.dispose();
  }

  async failExport(
    scope: VideoEditorProjectScope,
    context: PluginHandlerContext,
    jobId: string,
    rendererId: string,
    error: string,
  ): Promise<ExportJobResult> {
    await this.selected(scope, context);
    const output: { job?: ExportJobView } = {};
    await this.projects.update(scope, (project) => {
      const job = project.jobs.find((candidate) => candidate.id === jobId);
      if (!job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
      if (job.status === "completed") throw new Error("VIDEO_EDITOR_EXPORT_COMPLETED");
      if (job.status === "cancelled") {
        output.job = jobView(job, this.nowMs());
        return;
      }
      if (job.status === "rendering" && job.claimedBy !== null && job.claimedBy !== rendererId)
        throw new Error("VIDEO_EDITOR_EXPORT_UNAVAILABLE");
      job.status = "failed";
      job.claimedBy = null;
      job.error = error.slice(0, 200);
      job.updatedAt = this.now();
      output.job = jobView(job, this.nowMs());
    });
    if (!output.job) throw new Error("VIDEO_EDITOR_EXPORT_NOT_FOUND");
    return { job: output.job };
  }
}

export function createVideoEditorService(dependencies: {
  dataDirectory: string;
  now?: () => string;
  id?: () => string;
  frozen?: ProjectStoreDependencies["frozen"];
}): VideoEditorService {
  const id = dependencies.id ?? randomUUID;
  const mediaStore = new MediaStore({ root: dependencies.dataDirectory, id });
  const projectStore = new ProjectStore({
    root: dependencies.dataDirectory,
    id,
    ...(dependencies.now ? { now: dependencies.now } : {}),
    exists: (key) => mediaStore.has(key),
    ...(dependencies.frozen ? { frozen: dependencies.frozen } : {}),
  });
  return new VideoEditorService({
    projectStore,
    mediaStore,
    ...(dependencies.now ? { now: dependencies.now } : {}),
    id,
  });
}
