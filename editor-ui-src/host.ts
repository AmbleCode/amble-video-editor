// The frame's side of shared/editor-bridge.ts: keeps the project on the workspace's computer and
// runs the tools agents ask for, through the editor's own tool registry.
import { executeTool, toMcpToolsAnnotated } from "@openreel/agent";
import { ProjectSerializer } from "@openreel/core/storage/project-serializer";
import { useProjectStore } from "../../src/stores/project-store";
import { useUIStore } from "../../src/stores/ui-store";
import { loadEngineModules } from "../../src/services/lazy-engines";
import { getLiveEditorHost, runExclusive } from "../../src/services/agent/host-singleton";
import { projectManager } from "../../src/services/project-manager";
import {
  EDITOR_BRIDGE,
  type EditorAgentCall,
  type EditorHostMethod,
  type EditorHostMethods,
  type EditorMediaRef,
  type PanelMessage,
} from "./editor-bridge";

const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
let nextRequest = 0;

const send = (message: Record<string, unknown>, transfer: Transferable[] = []) =>
  window.parent.postMessage({ channel: EDITOR_BRIDGE, ...message }, "*", transfer);

function request<M extends EditorHostMethod>(
  method: M,
  params: EditorHostMethods[M]["params"],
  transfer: Transferable[] = [],
): Promise<EditorHostMethods[M]["result"]> {
  const id = ++nextRequest;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    send({ type: "request", id, method, params }, transfer);
  });
}

const serializer = new ProjectSerializer();
const stored = new Map<string, EditorMediaRef & { blob: Blob }>();
let revision = 0;
let lastSaved = "";
let saving: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** Settles once the saved project is in the editor, or could not be brought in. */
let opening: Promise<void> | null = null;

async function open(): Promise<void> {
  const reply = await request("open", {});
  revision = reply.revision;
  if (!reply.project) {
    useProjectStore.getState().createNewProject("New Project");
  } else {
    const project = await projectManager.parseProjectContent(reply.project);
    // The store puts a project off until these are loaded, and would still hold the empty one
    // when this returns.
    await loadEngineModules();
    const items = await Promise.all(
      project.mediaLibrary.items.map(async (item) => {
        const ref = reply.media.find((media) => media.mediaId === item.id);
        if (!ref) return item;
        const data = await request("readMedia", { key: ref.key, bytes: ref.bytes });
        const blob = new File([data], ref.name, { type: ref.mime });
        stored.set(item.id, { ...ref, blob });
        return { ...item, blob, isPlaceholder: false };
      }),
    );
    useProjectStore.getState().loadProject({
      ...project,
      mediaLibrary: { ...project.mediaLibrary, items },
    });
    // Opening is not an edit: nothing is written until the person or an agent changes it.
    lastSaved = serializer.exportToJson(useProjectStore.getState().getFullProject());
  }
  location.hash = "#/editor";
}

/** Uploads media the computer does not have yet, then saves the project. */
async function save(): Promise<void> {
  if (!useProjectStore.getState().hasOpenProject) return;
  const project = useProjectStore.getState().getFullProject();
  const media: EditorMediaRef[] = [];
  for (const item of project.mediaLibrary.items) {
    let ref = stored.get(item.id);
    if (item.blob && (!ref || ref.blob !== item.blob)) {
      const data = await item.blob.arrayBuffer();
      const described = {
        mediaId: item.id,
        name: item.name.slice(0, 200) || item.id,
        mime: item.blob.type || "application/octet-stream",
        bytes: data.byteLength,
      };
      const { key } = await request(
        "writeMedia",
        { mediaId: item.id, name: described.name, mime: described.mime, data },
        [data],
      );
      ref = { ...described, key, blob: item.blob };
      stored.set(item.id, ref);
    }
    if (ref) {
      const { blob: _blob, ...reference } = ref;
      media.push(reference);
    }
  }
  const json = serializer.exportToJson(project);
  if (json === lastSaved) return;
  send({ type: "status", state: "saving" });
  ({ revision } = await request("save", { expectedRevision: revision, project: json, media }));
  lastSaved = json;
  send({ type: "status", state: "saved" });
}

function scheduleSave(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void flush(), 800);
}

/** One save at a time, so revisions stay in order. */
async function flush(): Promise<void> {
  if (saving) {
    await saving;
  }
  saving = save().catch((error: unknown) => {
    console.error("[video-editor] save failed", error);
    send({ type: "status", state: "failed" });
  });
  await saving;
  saving = null;
}

/**
 * Upstream connects rendering to agent tools only in its desktop shell. Here the same runner is
 * connected, and what it renders is saved on the workspace's computer.
 */
let exports_: Promise<void> | null = null;
function connectExports(): Promise<void> {
  exports_ ??= import("../../src/services/agent/export-job-runner").then((jobs) => {
    (globalThis as { ambleSaveExport?: unknown }).ambleSaveExport = async (
      name: string,
      blob: Blob,
    ) => {
      const data = await blob.arrayBuffer();
      return (await request("writeExport", { name, data }, [data])).path;
    };
    getLiveEditorHost().setJobRunner(jobs.createExportJobRunner());
  });
  return exports_;
}

/** The editor keeps undo history itself but offers no tool for it, so these two are added here. */
const HISTORY_TOOLS = (["undo", "redo"] as const).map((name) => ({
  name,
  description: `${name === "undo" ? "Undo" : "Redo"} the last editing step of this session.`,
  inputSchema: { type: "object" as const, properties: {} },
}));

async function stepHistory(name: "undo" | "redo") {
  const result = await runExclusive(() => useProjectStore.getState()[name]());
  await flush();
  return result.success
    ? { ok: true, summary: `${name} applied` }
    : { ok: false, summary: result.error?.message ?? `Nothing to ${name}` };
}

async function answer(call: EditorAgentCall): Promise<unknown> {
  if (call.kind === "list") {
    const words = (call.query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
    const tools = [...HISTORY_TOOLS, ...toMcpToolsAnnotated()].filter((tool) => {
      const text = `${tool.name} ${tool.description ?? ""}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    // Names and summaries for a broad search; full input schemas once it is narrow.
    return tools.length <= 8
      ? { total: tools.length, tools }
      : {
          total: tools.length,
          tools: tools.slice(0, 80).map((tool) => ({
            name: tool.name,
            description: tool.description?.split(". ")[0],
          })),
        };
  }
  // Until the saved project is in, the store holds an empty one: a tool would describe that, or
  // change and save it, in place of the person's project.
  await opening;
  if (call.tool === "undo" || call.tool === "redo") return stepHistory(call.tool);
  await loadEngineModules();
  await connectExports();
  const result = await runExclusive(() =>
    Promise.resolve(executeTool(call.tool, call.args, getLiveEditorHost())),
  );
  await flush();
  return result;
}

/**
 * Covers the editor until the saved project is in. What is underneath is an empty project that is
 * never saved: uncovered, it looks like lost work, and anything started in it would be dropped.
 */
function coverUntil(opened: Promise<void>): void {
  const cover = document.createElement("div");
  cover.className = "amble-opening";
  cover.setAttribute("role", "status");
  cover.textContent = "Opening the project…";
  document.body.append(cover);
  opened.then(
    () => cover.remove(),
    (error: unknown) => {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      cover.setAttribute("role", "alert");
      cover.textContent =
        "VIDEO_EDITOR_OPEN_FAILED: The saved project could not be opened, so nothing can be " +
        "edited here. It is unchanged on the computer. Close this tab and open the Video editor " +
        `again. (${reason})`;
    },
  );
}

export async function connectHost(): Promise<void> {
  window.addEventListener("message", (event: MessageEvent<PanelMessage>) => {
    if (event.source !== window.parent || event.data?.channel !== EDITOR_BRIDGE) return;
    const message = event.data;
    if (message.type === "response") {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (message.ok) waiting?.resolve(message.result);
      else waiting?.reject(new Error(message.error ?? "Request failed"));
      return;
    }
    void answer(message.call).then(
      (result) => send({ type: "answer", id: message.id, ok: true, result }),
      (error: unknown) =>
        send({
          type: "answer",
          id: message.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  });
  useUIStore.setState({ skipWelcomeScreen: true });
  opening = open();
  coverUntil(opening);
  await opening;
  useProjectStore.subscribe((state, previous) => {
    if (state.project !== previous.project) scheduleSave();
  });
  send({ type: "ready" });
}
