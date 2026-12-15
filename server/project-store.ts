import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  VIDEO_EDITOR_MAX_HISTORY,
  VIDEO_EDITOR_SCHEMA_VERSION,
  VIDEO_EDITOR_MAX_JOBS,
  defaultEditorDocument,
  editorDocumentSchema,
  effectiveExportStatus,
  exportJobSchema,
  projectDuration,
  validateEditorDocument,
  type EditorActor,
  type EditorDocument,
  type EditorSnapshot,
} from "../shared/editor";
import { migrateStoredProject } from "../shared/migrations";
import type { VideoEditorProjectScope } from "./scope";

const historyEntrySchema = z
  .strictObject({
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(200),
    actor: z.enum(["manual", "agent"]),
    at: z.string().min(1).max(40),
    document: editorDocumentSchema,
  })
  .strict();
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

const storedProjectSchema = z
  .strictObject({
    schemaVersion: z.literal(VIDEO_EDITOR_SCHEMA_VERSION),
    projectId: z.string().min(1).max(200),
    workspaceId: z.string().min(1).max(200),
    document: editorDocumentSchema,
    past: z.array(historyEntrySchema).max(VIDEO_EDITOR_MAX_HISTORY),
    future: z.array(historyEntrySchema).max(VIDEO_EDITOR_MAX_HISTORY),
    jobs: z.array(exportJobSchema).max(VIDEO_EDITOR_MAX_JOBS),
  })
  .strict();
export type VideoEditorProject = z.infer<typeof storedProjectSchema>;

/** The first (and, for existing data, only) video project of a workspace. */
export const DEFAULT_VIDEO_PROJECT_ID = "main";
export const MAX_VIDEO_PROJECTS = 50;
const VIDEO_PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Which video projects a workspace has, which is active, and when each was last opened.
// Absent for workspaces that never created a second project; their one project is "main".
const projectIndexSchema = z
  .strictObject({
    version: z.literal(1),
    active: z.string().regex(VIDEO_PROJECT_ID),
    order: z.array(z.string().regex(VIDEO_PROJECT_ID)).min(1).max(MAX_VIDEO_PROJECTS),
    opened: z.record(z.string().regex(VIDEO_PROJECT_ID), z.string().min(1).max(40)),
  })
  .strict();
type ProjectIndex = z.infer<typeof projectIndexSchema>;

export interface VideoProjectSummary {
  id: string;
  title: string;
  updatedAt: string;
  revision: number;
  assets: number;
  clips: number;
  duration: number;
  bytes: number;
  isActive: boolean;
  isDefault: boolean;
  lastOpenedAt: string | null;
  error?: string;
}

export interface HistoryListing {
  revision: number;
  /** Number of applied edits among `entries`; the document is the state after that many. */
  current: number;
  entries: Array<{ index: number; label: string; actor: "manual" | "agent"; at: string }>;
}

export interface ProjectStoreDependencies {
  root: string;
  now?: () => string;
  id?: () => string;
  exists?: (key: string) => Promise<boolean>;
  /** True while the framed editor owns this video project; the copy here is then read-only. */
  frozen?: (scope: VideoEditorProjectScope, videoId: string) => Promise<boolean>;
}

export class ProjectStore {
  private readonly root: string;
  private readonly now: () => string;
  private readonly id: () => string;
  private readonly exists: (key: string) => Promise<boolean>;
  private readonly frozen: ProjectStoreDependencies["frozen"];
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(dependencies: ProjectStoreDependencies) {
    this.root = path.join(dependencies.root, "projects");
    this.now = dependencies.now ?? (() => new Date().toISOString());
    this.id = dependencies.id ?? randomUUID;
    this.exists = dependencies.exists ?? (async () => true);
    this.frozen = dependencies.frozen;
  }

  private digest(scope: VideoEditorProjectScope): string {
    return createHash("sha256")
      .update(`${scope.projectId}\u0000${scope.workspaceId}`)
      .digest("hex")
      .slice(0, 32);
  }

  /** The default project keeps the path it has always had; others sit beside it. */
  private file(scope: VideoEditorProjectScope, videoId: string): string {
    const digest = this.digest(scope);
    return path.join(
      this.root,
      videoId === DEFAULT_VIDEO_PROJECT_ID ? `${digest}.json` : `${digest}.vp-${videoId}.json`,
    );
  }

  private indexFile(scope: VideoEditorProjectScope): string {
    return path.join(this.root, `${this.digest(scope)}.index.json`);
  }

  private key(scope: VideoEditorProjectScope): string {
    return `${scope.projectId}\u0000${scope.workspaceId}`;
  }

  // -------------------------------------------------------------------------------------
  // Video project index

  /** Reads the index. Never writes: a workspace with no index has exactly one project. */
  private async readIndex(scope: VideoEditorProjectScope): Promise<ProjectIndex> {
    let text: string;
    try {
      text = await readFile(this.indexFile(scope), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return {
        version: 1,
        active: DEFAULT_VIDEO_PROJECT_ID,
        order: [DEFAULT_VIDEO_PROJECT_ID],
        opened: {},
      };
    }
    const parsed = projectIndexSchema.safeParse(safeJson(text));
    if (parsed.success && parsed.data.order.includes(parsed.data.active)) return parsed.data;
    return this.rebuildIndex(scope);
  }

  /** The index is only bookkeeping: if it is damaged, the project files are the truth. */
  private async rebuildIndex(scope: VideoEditorProjectScope): Promise<ProjectIndex> {
    const digest = this.digest(scope);
    const names = await readdir(this.root).catch(() => [] as string[]);
    const ids: string[] = [];
    if (names.includes(`${digest}.json`)) ids.push(DEFAULT_VIDEO_PROJECT_ID);
    const prefix = `${digest}.vp-`;
    for (const name of [...names].sort()) {
      if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
      const id = name.slice(prefix.length, -".json".length);
      if (VIDEO_PROJECT_ID.test(id)) ids.push(id);
    }
    const order = ids.length > 0 ? ids.slice(0, MAX_VIDEO_PROJECTS) : [DEFAULT_VIDEO_PROJECT_ID];
    return { version: 1, active: order[0]!, order, opened: {} };
  }

  private async writeIndex(scope: VideoEditorProjectScope, index: ProjectIndex): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await this.writeAtomic(this.indexFile(scope), `${JSON.stringify(index, null, 2)}\n`);
  }

  private async writeAtomic(file: string, text: string): Promise<void> {
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, text, "utf8");
    try {
      await rename(temporary, file);
    } catch {
      await rm(file, { force: true });
      await rename(temporary, file);
    }
  }

  /** The video project an operation targets: the pinned one, else the active one. */
  private async resolve(scope: VideoEditorProjectScope): Promise<string> {
    const index = await this.readIndex(scope);
    const id = scope.videoProjectId ?? index.active;
    if (!VIDEO_PROJECT_ID.test(id) || !index.order.includes(id))
      throw new Error("VIDEO_EDITOR_PROJECT_NOT_FOUND");
    return id;
  }

  private async indexMutate<T>(
    scope: VideoEditorProjectScope,
    action: (index: ProjectIndex) => T | Promise<T>,
  ): Promise<T> {
    return this.chain(`${this.key(scope)}\u0000index`, async () => {
      const index = await this.readIndex(scope);
      const result = await action(index);
      await this.writeIndex(scope, index);
      return result;
    });
  }

  private async chain<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const operation = previous.catch(() => undefined).then(task);
    this.chains.set(key, operation);
    try {
      return await operation;
    } finally {
      if (this.chains.get(key) === operation) this.chains.delete(key);
    }
  }

  // -------------------------------------------------------------------------------------
  // One project file

  private blankProject(scope: VideoEditorProjectScope): VideoEditorProject {
    return {
      schemaVersion: VIDEO_EDITOR_SCHEMA_VERSION,
      projectId: scope.projectId,
      workspaceId: scope.workspaceId,
      document: defaultEditorDocument(this.now()),
      past: [],
      future: [],
      jobs: [],
    };
  }

  private async read(scope: VideoEditorProjectScope, videoId: string): Promise<VideoEditorProject> {
    const file = this.file(scope, videoId);
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const recovered = await this.recover(file, scope);
      if (recovered) return this.withAssetStatus(recovered);
      // Only the first project is created on first read. A listed project whose file is gone
      // is reported, never silently replaced by an empty one.
      if (videoId !== DEFAULT_VIDEO_PROJECT_ID)
        throw new Error("VIDEO_EDITOR_PROJECT_NOT_FOUND", { cause: error });
      const project = this.blankProject(scope);
      await this.write(scope, videoId, project);
      return project;
    }
    const result = this.parse(text, scope);
    if (result) return this.withAssetStatus(result);
    const recovered = await this.recover(file, scope);
    if (recovered) return this.withAssetStatus(recovered);
    await this.quarantine(file);
    throw new Error("VIDEO_EDITOR_PROJECT_CORRUPT");
  }

  private parse(text: string, scope: VideoEditorProjectScope): VideoEditorProject | null {
    try {
      // Older files are upgraded in memory; the next write stores the current shape.
      const parsed = storedProjectSchema.parse(migrateStoredProject(JSON.parse(text)));
      if (parsed.projectId !== scope.projectId || parsed.workspaceId !== scope.workspaceId)
        return null;
      validateEditorDocument(parsed.document);
      return parsed;
    } catch {
      return null;
    }
  }

  private async recover(
    file: string,
    scope: VideoEditorProjectScope,
  ): Promise<VideoEditorProject | null> {
    try {
      const text = await readFile(`${file}.previous.json`, "utf8");
      const previous = this.parse(text, scope);
      if (!previous) return null;
      await this.quarantine(file);
      await writeFile(file, `${JSON.stringify(previous, null, 2)}\n`, "utf8");
      return previous;
    } catch {
      return null;
    }
  }

  private async withAssetStatus(project: VideoEditorProject): Promise<VideoEditorProject> {
    const assets = await Promise.all(
      project.document.assets.map(async (asset) => {
        if (asset.source.kind === "workspace") return { ...asset, missing: false };
        return { ...asset, missing: !(await this.exists(asset.source.key)) };
      }),
    );
    return { ...project, document: { ...project.document, assets } };
  }

  private async quarantine(file: string): Promise<void> {
    const target = `${file}.corrupt-${Date.now()}`;
    await rename(file, target).catch(() => undefined);
  }

  private async write(
    scope: VideoEditorProjectScope,
    videoId: string,
    project: VideoEditorProject,
    backup = true,
  ): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const file = this.file(scope, videoId);
    if (backup) await copyFile(file, `${file}.previous.json`).catch(() => undefined);
    await this.writeAtomic(file, `${JSON.stringify(project, null, 2)}\n`);
  }

  private async mutate<T>(
    scope: VideoEditorProjectScope,
    action: (project: VideoEditorProject, videoId: string) => T | Promise<T>,
    backup = true,
  ): Promise<T> {
    const videoId = await this.resolve(scope);
    return this.chain(`${this.key(scope)}\u0000${videoId}`, async () => {
      const project = await this.read(scope, videoId);
      const result = await action(project, videoId);
      await this.write(scope, videoId, project, backup);
      return result;
    });
  }

  private async assertEditable(scope: VideoEditorProjectScope, videoId: string): Promise<void> {
    if (await this.frozen?.(scope, videoId)) throw new Error("VIDEO_EDITOR_MOVED");
  }

  async snapshot(scope: VideoEditorProjectScope): Promise<EditorSnapshot> {
    const videoId = await this.resolve(scope);
    const project = await this.read(scope, videoId);
    return this.toSnapshot(project, videoId);
  }

  private toSnapshot(project: VideoEditorProject, videoId: string): EditorSnapshot {
    const now = Date.parse(this.now());
    const past = project.past[project.past.length - 1];
    const future = project.future[project.future.length - 1];
    return {
      document: project.document,
      canUndo: project.past.length > 0,
      canRedo: project.future.length > 0,
      undoLabel: past?.label ?? null,
      redoLabel: future?.label ?? null,
      jobs: project.jobs
        .slice(-8)
        .toReversed()
        .map((job) =>
          Object.assign({}, job, {
            status: effectiveExportStatus(job, Number.isFinite(now) ? now : Date.now()),
          }),
        ),
      videoProjectId: videoId,
      limits: {
        assets: 100,
        clips: 500,
        duration: 3_600,
        importBytes: 512 * 1024 * 1024,
      },
    };
  }

  /** `expectedRevision` null skips the conflict check (rename from the project list). */
  async apply(
    scope: VideoEditorProjectScope,
    expectedRevision: number | null,
    actor: EditorActor,
    edit: (document: EditorDocument) => {
      document: EditorDocument;
      label: string;
      changed: boolean;
    },
  ): Promise<EditorSnapshot> {
    return this.mutate(scope, async (project, videoId) => {
      await this.assertEditable(scope, videoId);
      if (expectedRevision !== null && project.document.revision !== expectedRevision) {
        throw new Error("VIDEO_EDITOR_REVISION_CONFLICT");
      }
      const result = edit(project.document);
      if (result.changed) {
        validateEditorDocument(result.document);
        project.past.push({
          id: this.id(),
          label: result.label.slice(0, 200),
          actor,
          at: this.now(),
          document: project.document,
        });
        if (project.past.length > VIDEO_EDITOR_MAX_HISTORY) project.past.shift();
        project.future = [];
        project.document = result.document;
      }
      return this.toSnapshot(project, videoId);
    });
  }

  async undo(scope: VideoEditorProjectScope, expectedRevision: number): Promise<EditorSnapshot> {
    return this.move(scope, expectedRevision, -1, true);
  }

  async redo(scope: VideoEditorProjectScope, expectedRevision: number): Promise<EditorSnapshot> {
    return this.move(scope, expectedRevision, 1, true);
  }

  /** Moves through history by `steps` (negative undoes, positive redoes) as one atomic write. */
  async jump(
    scope: VideoEditorProjectScope,
    expectedRevision: number,
    steps: number,
  ): Promise<EditorSnapshot> {
    return this.move(scope, expectedRevision, steps, false);
  }

  /** One undo or redo step. Returns false when there is nothing to move. */
  private step(project: VideoEditorProject, direction: "undo" | "redo"): boolean {
    const source = direction === "undo" ? project.past : project.future;
    const target = direction === "undo" ? project.future : project.past;
    const entry = source.pop();
    if (!entry) return false;
    const restored: EditorDocument = {
      ...entry.document,
      revision: project.document.revision + 1,
      updatedAt: this.now(),
    };
    target.push({
      id: this.id(),
      label: entry.label,
      actor: entry.actor,
      at: this.now(),
      document: project.document,
    });
    if (target.length > VIDEO_EDITOR_MAX_HISTORY) target.shift();
    project.document = restored;
    return true;
  }

  /**
   * A single undo/redo with nothing to move is a no-op (as before). A longer jump past the
   * end of history is an error, so it never lands somewhere the caller did not ask for.
   */
  private async move(
    scope: VideoEditorProjectScope,
    expectedRevision: number,
    steps: number,
    single: boolean,
  ): Promise<EditorSnapshot> {
    return this.mutate(scope, async (project, videoId) => {
      await this.assertEditable(scope, videoId);
      if (project.document.revision !== expectedRevision) {
        throw new Error("VIDEO_EDITOR_REVISION_CONFLICT");
      }
      const direction = steps < 0 ? "undo" : "redo";
      const available = direction === "undo" ? project.past.length : project.future.length;
      if (!single && Math.abs(steps) > available) throw new Error("VIDEO_EDITOR_HISTORY_RANGE");
      for (let index = 0; index < Math.abs(steps); index += 1) {
        if (!this.step(project, direction)) break;
      }
      return this.toSnapshot(project, videoId);
    });
  }

  /** Labelled history, oldest first: applied edits, then undone ones that can be redone. */
  async listHistory(scope: VideoEditorProjectScope): Promise<HistoryListing> {
    const videoId = await this.resolve(scope);
    const project = await this.read(scope, videoId);
    const entries = [
      ...project.past.map((entry) => ({ label: entry.label, actor: entry.actor, at: entry.at })),
      ...[...project.future].toReversed().map((entry) => ({
        label: entry.label,
        actor: entry.actor,
        at: entry.at,
      })),
    ].map((entry, index) => Object.assign({ index }, entry));
    return { revision: project.document.revision, current: project.past.length, entries };
  }

  async update(
    scope: VideoEditorProjectScope,
    action: (project: VideoEditorProject) => void | Promise<void>,
  ): Promise<EditorSnapshot> {
    return this.mutate(
      scope,
      async (project, videoId) => {
        await action(project);
        return this.toSnapshot(project, videoId);
      },
      false,
    );
  }

  async readProject(scope: VideoEditorProjectScope): Promise<VideoEditorProject> {
    return this.read(scope, await this.resolve(scope));
  }

  // -------------------------------------------------------------------------------------
  // Several video projects per workspace

  /** Read-only look at one project file: never creates, quarantines or rewrites anything. */
  private async peek(
    scope: VideoEditorProjectScope,
    videoId: string,
  ): Promise<VideoEditorProject | null> {
    const file = this.file(scope, videoId);
    for (const candidate of [file, `${file}.previous.json`]) {
      try {
        const parsed = this.parse(await readFile(candidate, "utf8"), scope);
        if (parsed) return parsed;
      } catch {
        // try the previous copy, then report as unreadable
      }
    }
    return null;
  }

  async listVideoProjects(
    scope: VideoEditorProjectScope,
  ): Promise<{ active: string; projects: VideoProjectSummary[] }> {
    const index = await this.readIndex(scope);
    const summaries: VideoProjectSummary[] = [];
    for (const id of index.order) {
      const project = await this.peek(scope, id);
      const lastOpenedAt = index.opened[id] ?? null;
      const base = {
        id,
        isActive: id === index.active,
        isDefault: id === DEFAULT_VIDEO_PROJECT_ID,
        lastOpenedAt,
      };
      if (!project) {
        // The default project is created lazily; before that it is an empty "Untitled video".
        const absent = id === DEFAULT_VIDEO_PROJECT_ID && !(await fileExists(this.file(scope, id)));
        const document = defaultEditorDocument(this.now());
        summaries.push({
          ...base,
          title: absent ? document.title : id,
          updatedAt: document.updatedAt,
          revision: document.revision,
          assets: 0,
          clips: 0,
          duration: 0,
          bytes: 0,
          ...(absent ? {} : { error: "VIDEO_EDITOR_PROJECT_CORRUPT" }),
        });
        continue;
      }
      const document = project.document;
      summaries.push({
        ...base,
        title: document.title,
        updatedAt: document.updatedAt,
        revision: document.revision,
        assets: document.assets.length,
        clips: document.clips.length,
        duration: projectDuration(document),
        bytes: document.assets.reduce((total, asset) => total + asset.bytes, 0),
      });
    }
    summaries.sort((left, right) => {
      const a = left.lastOpenedAt ?? left.updatedAt;
      const b = right.lastOpenedAt ?? right.updatedAt;
      return a < b ? 1 : a > b ? -1 : 0;
    });
    return { active: index.active, projects: summaries };
  }

  async createVideoProject(
    scope: VideoEditorProjectScope,
    input: {
      title?: string | undefined;
      activate: boolean;
      initialize?: (document: EditorDocument) => { document: EditorDocument; label: string };
    },
  ): Promise<{ videoProjectId: string; snapshot: EditorSnapshot }> {
    return this.indexMutate(scope, async (index) => {
      if (index.order.length >= MAX_VIDEO_PROJECTS) throw new Error("VIDEO_EDITOR_PROJECT_LIMIT");
      const slug =
        this.id()
          .replace(/[^A-Za-z0-9]/g, "")
          .slice(0, 24) || randomUUID().replace(/-/g, "").slice(0, 24);
      const videoId = `vp_${slug}`;
      if (index.order.includes(videoId)) throw new Error("VIDEO_EDITOR_PROJECT_LIMIT");
      const project = this.blankProject(scope);
      if (input.title) project.document.title = input.title;
      if (input.initialize) {
        const result = input.initialize(project.document);
        validateEditorDocument(result.document);
        project.past.push({
          id: this.id(),
          label: result.label.slice(0, 200),
          actor: "manual",
          at: this.now(),
          document: project.document,
        });
        project.document = result.document;
      }
      // The existing project is written before the index lists it, so a workspace that only
      // had the implicit default always has its file on disk once it has a second project.
      if (index.order.includes(DEFAULT_VIDEO_PROJECT_ID))
        await this.read(scope, DEFAULT_VIDEO_PROJECT_ID).catch(() => undefined);
      await this.write(scope, videoId, project, false);
      index.order.push(videoId);
      index.opened[videoId] = this.now();
      if (input.activate) index.active = videoId;
      return { videoProjectId: videoId, snapshot: this.toSnapshot(project, videoId) };
    });
  }

  async openVideoProject(scope: VideoEditorProjectScope, videoId: string): Promise<EditorSnapshot> {
    await this.indexMutate(scope, (index) => {
      if (!index.order.includes(videoId)) throw new Error("VIDEO_EDITOR_PROJECT_NOT_FOUND");
      index.active = videoId;
      index.opened[videoId] = this.now();
    });
    return this.snapshot({ ...scope, videoProjectId: videoId });
  }

  /**
   * Removes a project file and its place in the list. Returns what it held so the caller can
   * delete the media files. The last project cannot be deleted.
   */
  async deleteVideoProject(
    scope: VideoEditorProjectScope,
    videoId: string,
  ): Promise<{ active: string; mediaKeys: string[] }> {
    return this.indexMutate(scope, async (index) => {
      if (!index.order.includes(videoId)) throw new Error("VIDEO_EDITOR_PROJECT_NOT_FOUND");
      if (index.order.length <= 1) throw new Error("VIDEO_EDITOR_PROJECT_LAST");
      // Its media may be what the framed editor is using.
      await this.assertEditable(scope, videoId);
      const project = await this.peek(scope, videoId);
      const now = Date.parse(this.now());
      const busy = project?.jobs.some((job) => {
        const status = effectiveExportStatus(job, Number.isFinite(now) ? now : Date.now());
        return status === "queued" || status === "rendering" || status === "unknown";
      });
      if (busy) throw new Error("VIDEO_EDITOR_EXPORT_BUSY");
      const keys = new Set<string>();
      if (project) {
        const documents = [
          project.document,
          ...project.past.map((entry) => entry.document),
          ...project.future.map((entry) => entry.document),
        ];
        for (const document of documents) {
          for (const asset of document.assets) {
            if (asset.source.kind === "store") keys.add(asset.source.key);
            keys.add(`assets/${asset.id}/.thumbnail.png`);
          }
        }
        for (const job of project.jobs) if (job.output) keys.add(job.output.key);
      }
      await this.chain(`${this.key(scope)}\u0000${videoId}`, async () => {
        const file = this.file(scope, videoId);
        await rm(file, { force: true });
        await rm(`${file}.previous.json`, { force: true });
      });
      index.order = index.order.filter((id) => id !== videoId);
      delete index.opened[videoId];
      if (index.active === videoId) {
        const recent = [...index.order].sort((left, right) =>
          (index.opened[right] ?? "") < (index.opened[left] ?? "") ? -1 : 1,
        );
        index.active = recent[0] ?? index.order[0]!;
      }
      return { active: index.active, mediaKeys: [...keys] };
    });
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}
