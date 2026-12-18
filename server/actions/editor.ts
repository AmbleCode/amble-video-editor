import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PluginServerContext } from "@amble/plugin/server";
import {
  answerEditorCall,
  appendEditorUpload,
  beginEditorUpload,
  claimEditorCall,
  findVideoEditorTools,
  finishEditorUpload,
  getVideoEditorResult,
  openEditorProject,
  readEditorChunk,
  runVideoEditorTool,
  saveEditorProject,
} from "../../shared/actions/editor";
import { importEditorDocument } from "../../shared/editor-import";
import type { EditorCalls } from "../editor-calls";
import type { EditorProjectStore, EditorScopeKey } from "../editor-project-store";
import type { VideoEditorService } from "../editor-service";
import { MediaStore } from "../media-store";

const CHUNK = 768 * 1024;
const IMPORTED = "amble-";

/** The framed editor's id for a video project the earlier editor saved. */
export function importedProjectId(videoId: string): string {
  return `${IMPORTED}${videoId}`;
}
const uploads = (scope: EditorScopeKey) =>
  `editor\u0000${scope.projectId}\u0000${scope.workspaceId}`;

export function registerEditorActions(
  server: Pick<PluginServerContext, "handle">,
  dependencies: {
    service: VideoEditorService;
    store: EditorProjectStore;
    media: MediaStore;
    calls: EditorCalls;
  },
): void {
  const { service, store, media, calls } = dependencies;

  /** Media of the earlier editor's projects: the framed editor may use them, never change them. */
  async function earlierKeys(scope: EditorScopeKey): Promise<Set<string>> {
    const earlier = await service.earlierProjects(scope);
    const keys = new Set<string>();
    for (const project of earlier.projects) {
      for (const asset of (await earlier.read(project.id)).assets) {
        if (asset.source.kind === "store") keys.add(asset.source.key);
      }
    }
    return keys;
  }

  server.handle(openEditorProject, async (input, context) => {
    await service.authorize(input, context);
    const index = await store.read(input);
    const earlier = await service.earlierProjects(input);
    const projects = [
      ...Object.entries(index.projects).map(([id, entry]) => ({ id, name: entry.name })),
      ...earlier.projects
        .filter((project) => !Object.hasOwn(index.projects, importedProjectId(project.id)))
        .map((project) => ({ id: importedProjectId(project.id), name: project.title })),
    ];
    const known = (id: string | null | undefined) =>
      projects.some((project) => project.id === id) ? id! : null;
    const id =
      known(input.editorProjectId) ??
      known(index.current) ??
      known(importedProjectId(earlier.active)) ??
      projects[0]?.id ??
      null;
    const reply = {
      revision: index.revision,
      editorProjectId: id,
      project: null,
      imported: null,
      media: [],
      projects,
    };
    const entry = id ? index.projects[id] : undefined;
    if (entry) {
      return {
        ...reply,
        project: { key: entry.projectKey, bytes: await media.size(entry.projectKey) },
        media: entry.media,
      };
    }
    if (!id) return reply;
    const videoId = id.slice(IMPORTED.length);
    const imported = importEditorDocument({
      id,
      document: await earlier.read(videoId),
      now: Date.now(),
    });
    return {
      ...reply,
      imported: { project: JSON.stringify(imported.project), notes: imported.notes },
      media: imported.media,
    };
  });

  server.handle(beginEditorUpload, async (input, context) => {
    await service.authorize(input, context);
    const id = `editor_${randomUUID().replaceAll("-", "")}`;
    const request = { scopeKey: uploads(input), name: input.name, bytes: input.bytes };
    const upload = input.export
      ? await media.beginExport({ ...request, jobId: id })
      : await media.beginAsset({ ...request, assetId: id });
    return { uploadId: upload.uploadId, key: upload.key };
  });

  server.handle(appendEditorUpload, async (input, context) => {
    await service.authorize(input, context);
    return {
      received: await media.append({
        scopeKey: uploads(input),
        uploadId: input.uploadId,
        data: input.data,
      }),
    };
  });

  server.handle(finishEditorUpload, async (input, context) => {
    await service.authorize(input, context);
    const done = await media.finish({ scopeKey: uploads(input), uploadId: input.uploadId });
    return done.key.startsWith("exports/")
      ? { ...done, path: path.join(media.root, ...done.key.split("/")) }
      : done;
  });

  server.handle(readEditorChunk, async (input, context) => {
    await service.authorize(input, context);
    const index = await store.read(input);
    const known = Object.values(index.projects).some(
      (entry) =>
        entry.projectKey === input.key || entry.media.some((item) => item.key === input.key),
    );
    if (!known && !(await earlierKeys(input)).has(input.key)) {
      throw new Error("VIDEO_EDITOR_MEDIA_KEY");
    }
    const chunk = await media.readChunk(input.key, input.offset, CHUNK);
    return { data: chunk.data, eof: chunk.eof };
  });

  server.handle(saveEditorProject, async (input, context) => {
    await service.authorize(input, context);
    // Every file a save names must be one this workspace already refers to or has just sent.
    const index = await store.read(input);
    const referenced = new Set(
      Object.values(index.projects).flatMap((entry) => entry.media.map((item) => item.key)),
    );
    const earlier = await earlierKeys(input);
    for (const key of [input.projectKey, ...input.media.map((item) => item.key)]) {
      const mine = referenced.has(key) || earlier.has(key) || media.uploadedBy(uploads(input), key);
      if (!mine || !(await media.has(key))) throw new Error("VIDEO_EDITOR_MEDIA_KEY");
    }
    const saved = await store.save(input, input);
    await Promise.all(saved.unused.map((key) => media.remove(key)));
    return { revision: saved.revision };
  });

  server.handle(claimEditorCall, async (input, context) => {
    await service.authorize(input, context);
    return { call: calls.claim(input) };
  });
  server.handle(answerEditorCall, async (input, context) => {
    await service.authorize(input, context);
    return { accepted: calls.answer(input, input.id, input.ok, input.result) };
  });
  server.handle(findVideoEditorTools, async (input, context) => {
    await service.authorize(input, context);
    return calls.submit(input, {
      kind: "list",
      ...(input.query !== undefined ? { query: input.query } : {}),
    });
  });
  server.handle(runVideoEditorTool, async (input, context) => {
    await service.authorize(input, context);
    return calls.submit(input, { kind: "run", tool: input.tool, args: input.args });
  });
  server.handle(getVideoEditorResult, async (input, context) => {
    await service.authorize(input, context);
    return calls.read(input, input.callId);
  });
}
