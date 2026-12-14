import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * What the framed editor saved for one workspace. Each editor project keeps its own entry, so
 * opening or creating another project never writes over the one before. The files the earlier
 * Amble editor wrote are a different format in a different folder and are never changed here.
 */
export const editorMediaRefSchema = z
  .strictObject({
    mediaId: z.string().min(1).max(200),
    key: z.string().min(1).max(300),
    name: z.string().min(1).max(200),
    mime: z.string().min(1).max(100),
    bytes: z.number().int().min(0),
  })
  .strict();
export type StoredEditorMedia = z.infer<typeof editorMediaRefSchema>;

const entrySchema = z
  .strictObject({
    name: z.string().max(200),
    updatedAt: z.string().min(1).max(40),
    projectKey: z.string().min(1).max(300),
    /** The project file before the latest save, kept so one bad save loses nothing. */
    previousKey: z.string().min(1).max(300).nullable(),
    media: z.array(editorMediaRefSchema).max(2_000),
  })
  .strict();

const indexSchema = z
  .strictObject({
    version: z.literal(1),
    revision: z.number().int().min(0),
    current: z.string().max(200).nullable(),
    projects: z.record(z.string().min(1).max(200), entrySchema),
  })
  .strict();
export type EditorIndex = z.infer<typeof indexSchema>;

export interface EditorScopeKey {
  projectId: string;
  workspaceId: string;
}

const empty = (): EditorIndex => ({ version: 1, revision: 0, current: null, projects: {} });

export class EditorProjectStore {
  private readonly root: string;
  private readonly now: () => string;
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(dependencies: { root: string; now?: () => string }) {
    this.root = path.join(dependencies.root, "editor");
    this.now = dependencies.now ?? (() => new Date().toISOString());
  }

  private file(scope: EditorScopeKey): string {
    const digest = createHash("sha256")
      .update(`${scope.projectId}\u0000${scope.workspaceId}`)
      .digest("hex")
      .slice(0, 32);
    return path.join(this.root, `${digest}.json`);
  }

  /** A file that is there but unreadable is an error, never treated as "nothing saved". */
  async read(scope: EditorScopeKey): Promise<EditorIndex> {
    let text: string;
    try {
      text = await readFile(this.file(scope), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
      throw error;
    }
    try {
      return indexSchema.parse(JSON.parse(text));
    } catch {
      throw new Error("VIDEO_EDITOR_PROJECT_CORRUPT");
    }
  }

  async save(
    scope: EditorScopeKey,
    input: {
      expectedRevision: number;
      editorProjectId: string;
      name: string;
      projectKey: string;
      media: StoredEditorMedia[];
    },
  ): Promise<{ revision: number; unused: string[] }> {
    const file = this.file(scope);
    const run = async () => {
      const index = await this.read(scope);
      if (index.revision !== input.expectedRevision) {
        throw new Error("VIDEO_EDITOR_REVISION_CONFLICT");
      }
      const before = index.projects[input.editorProjectId];
      index.revision += 1;
      index.current = input.editorProjectId;
      index.projects[input.editorProjectId] = {
        name: input.name.slice(0, 200),
        updatedAt: this.now(),
        projectKey: input.projectKey,
        previousKey: before?.projectKey ?? null,
        media: input.media,
      };
      await mkdir(this.root, { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(index), { flag: "wx" });
      await rename(temporary, file);
      // Only superseded project files may be removed; media is never deleted by a save.
      return { revision: index.revision, unused: before?.previousKey ? [before.previousKey] : [] };
    };
    const key = file;
    const next = (this.chains.get(key) ?? Promise.resolve()).then(run, run);
    this.chains.set(key, next);
    return next;
  }
}
