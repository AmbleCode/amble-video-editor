// The page around the built editor in the smoke run: the real panel bridge and the real import of
// an earlier project, with the computer's storage held in this tab.
import { createEditorHost, fromBase64, toBase64 } from "../../../client/editor-host";
import { defaultEditorDocument, editorDocumentSchema } from "../../../shared/editor";
import { importEditorDocument } from "../../../shared/editor-import";

interface Saved {
  current: { key: string; bytes: number } | null;
  revision: number;
  media: unknown[];
}

const page = window as unknown as Record<string, unknown>;
const store = new Map<string, Uint8Array>();
const saved: Saved = JSON.parse(
  sessionStorage.getItem("saved") ?? '{"current":null,"revision":0,"media":[]}',
);
for (const [key, data] of JSON.parse(sessionStorage.getItem("store") ?? "[]")) {
  store.set(key, fromBase64(data));
}
const savedText = () =>
  saved.current ? new TextDecoder().decode(store.get(saved.current.key)) : "";
// Kept for the reload check. Later checks add media far larger than session storage holds, and
// never reload, so the copy simply stops being refreshed then.
const persist = () => {
  if ([...store.values()].reduce((sum, bytes) => sum + bytes.length, 0) > 1_000_000) return;
  sessionStorage.setItem("saved", JSON.stringify(saved));
  sessionStorage.setItem(
    "store",
    JSON.stringify([...store].map(([key, bytes]) => [key, toBase64(bytes)])),
  );
};
const log = {
  statuses: [] as string[],
  answers: {} as Record<string, unknown>,
  saves: 0,
  errors: [] as string[],
  notes: [] as string[],
  project: savedText(),
};
const queue: unknown[] = [];
page.log = log;
page.queue = queue;
page.exported = (path: string) => toBase64(store.get(path)!);
let uploads = 0;

async function picture(): Promise<Uint8Array> {
  const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#e33";
  context.fillRect(0, 0, 320, 180);
  const blob: Blob = await new Promise((done) => canvas.toBlob((made) => done(made!), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

/** A project as the previous editor stored it: one picture with an effect on it. */
function earlierProject(bytes: number) {
  return editorDocumentSchema.parse({
    ...defaultEditorDocument(new Date(0).toISOString()),
    assets: [
      {
        id: "a",
        kind: "image",
        name: "red.png",
        mime: "image/png",
        bytes,
        duration: 5,
        width: 320,
        height: 180,
        missing: false,
        source: { kind: "store", key: "assets/a/a.png" },
      },
    ],
    clips: [
      {
        id: "c",
        kind: "media",
        trackId: "V1",
        assetId: "a",
        start: 0,
        duration: 4,
        inPoint: 0,
        opacity: 1,
        volume: 1,
        muted: false,
        speed: 1,
        transform: { x: 0, y: 0, scale: 1 },
        filters: { brightness: 0.1 },
      },
    ],
  });
}

page.start = async (origin: string) => {
  const png = await picture();
  store.set("assets/a/a.png", png);
  const imported = importEditorDocument({
    id: "amble-main",
    document: earlierProject(png.length),
    now: 0,
  });
  const frame = document.querySelector("iframe")!;
  const host = createEditorHost({
    scope: { projectId: "p", workspaceId: "w" },
    post: (message, transfer) => frame.contentWindow!.postMessage(message, "*", transfer),
    onStatus: (state) => log.statuses.push(state),
    onProjects: (_projects, _open, notes) => log.notes.push(...notes),
    rpc: {
      open: async () => ({
        revision: saved.revision,
        editorProjectId: "amble-main",
        project: saved.current,
        imported: saved.current
          ? null
          : { project: JSON.stringify(imported.project), notes: imported.notes },
        media: (saved.current ? saved.media : imported.media) as never,
        projects: [],
      }),
      begin: async ({ name, export: render }) => {
        const key = `${render ? "exports" : "up"}/${++uploads}-${Date.now()}/${name}`;
        store.set(key, new Uint8Array());
        return { uploadId: key, key };
      },
      append: async ({ uploadId, data }) => {
        const before = store.get(uploadId)!;
        const added = fromBase64(data);
        const joined = new Uint8Array(before.length + added.length);
        joined.set(before);
        joined.set(added, before.length);
        store.set(uploadId, joined);
      },
      finish: async ({ uploadId }) => ({
        key: uploadId,
        ...(uploadId.startsWith("exports/") ? { path: uploadId } : {}),
      }),
      read: async ({ key, offset }) => {
        const all = store.get(key);
        if (!all) throw new Error(`missing ${key}`);
        const part = all.subarray(offset, offset + 768 * 1024);
        return { data: toBase64(part), eof: offset + part.length >= all.length };
      },
      save: async (input) => {
        saved.revision = input.expectedRevision + 1;
        saved.current = { key: input.projectKey, bytes: store.get(input.projectKey)!.length };
        saved.media = input.media;
        log.saves++;
        log.project = savedText();
        persist();
        return { revision: saved.revision };
      },
      claim: async () => ({ call: (queue.shift() ?? null) as never }),
      answer: async ({ id, ok, result }) => {
        log.answers[id] = { ok, result };
      },
    },
  });
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    void host.receive(event.data).catch((error) => log.errors.push(String(error)));
  });
  setInterval(() => void host.poll().catch((error) => log.errors.push(String(error))), 500);
  frame.src = `${origin}/`;
};
