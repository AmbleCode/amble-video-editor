import { randomUUID } from "node:crypto";
import type { EditorScopeKey } from "./editor-project-store";

/**
 * Tool calls from agents, run by the open editor panel. Held in memory: a call that was never
 * claimed is dropped, and one whose panel went away is reported as unknown, never re-run.
 */
export interface EditorCall {
  id: string;
  kind: "list" | "run";
  query?: string;
  tool?: string;
  args?: Record<string, unknown>;
}

export interface EditorCallReply {
  status: "done" | "failed" | "waiting";
  callId: string;
  editorOpen: boolean;
  result?: unknown;
  error?: string;
}

interface Pending {
  scope: string;
  call: EditorCall;
  claimed: boolean;
  createdAt: number;
  outcome: { ok: boolean; result: string } | null;
  waiting: Array<() => void>;
}

const KEEP_MS = 10 * 60_000;
const PANEL_SEEN_MS = 5_000;
const MAX_CALLS = 100;

const scopeName = (scope: EditorScopeKey) => `${scope.projectId}\u0000${scope.workspaceId}`;

export class EditorCalls {
  private readonly calls = new Map<string, Pending>();
  private readonly seen = new Map<string, number>();
  private readonly now: () => number;
  private readonly waitMs: number;

  constructor(options: { now?: () => number; waitMs?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.waitMs = options.waitMs ?? 20_000;
  }

  private sweep(): void {
    for (const [id, pending] of this.calls) {
      if (this.now() - pending.createdAt > KEEP_MS) this.calls.delete(id);
    }
  }

  /** Whether a panel of this workspace's framed editor has checked in just now. */
  isOpen(scope: EditorScopeKey): boolean {
    return this.editorOpen(scopeName(scope));
  }

  private editorOpen(scope: string): boolean {
    return this.now() - (this.seen.get(scope) ?? -Infinity) < PANEL_SEEN_MS;
  }

  async submit(scope: EditorScopeKey, call: Omit<EditorCall, "id">): Promise<EditorCallReply> {
    this.sweep();
    if (this.calls.size >= MAX_CALLS) throw new Error("VIDEO_EDITOR_BUSY");
    const name = scopeName(scope);
    const id = randomUUID();
    const pending: Pending = {
      scope: name,
      call: { ...call, id },
      claimed: false,
      createdAt: this.now(),
      outcome: null,
      waiting: [],
    };
    if (!this.editorOpen(name)) {
      // Nothing would run it, so it is not queued to run later by surprise.
      return {
        status: "failed",
        callId: id,
        editorOpen: false,
        error:
          "VIDEO_EDITOR_NOT_OPEN: Open the Video editor panel in this workspace on a desktop computer, then try again.",
      };
    }
    this.calls.set(id, pending);
    const answered = new Promise<void>((resolve) => pending.waiting.push(resolve));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.waitMs);
    });
    await Promise.race([answered, waited]);
    clearTimeout(timer);
    return this.read(scope, id);
  }

  read(scope: EditorScopeKey, id: string): EditorCallReply {
    const name = scopeName(scope);
    const pending = this.calls.get(id);
    if (!pending || pending.scope !== name) throw new Error("VIDEO_EDITOR_CALL_UNKNOWN");
    const editorOpen = this.editorOpen(name);
    const outcome = pending.outcome;
    if (!outcome) return { status: "waiting", callId: id, editorOpen };
    if (!outcome.ok) {
      return { status: "failed", callId: id, editorOpen, error: outcome.result };
    }
    return { status: "done", callId: id, editorOpen, result: JSON.parse(outcome.result) };
  }

  /** The oldest unclaimed call. A call is handed out once. */
  claim(scope: EditorScopeKey): EditorCall | null {
    this.sweep();
    const name = scopeName(scope);
    this.seen.set(name, this.now());
    for (const pending of this.calls.values()) {
      if (pending.scope === name && !pending.claimed) {
        pending.claimed = true;
        return pending.call;
      }
    }
    return null;
  }

  answer(scope: EditorScopeKey, id: string, ok: boolean, result: string): boolean {
    const pending = this.calls.get(id);
    if (!pending || pending.scope !== scopeName(scope) || !pending.claimed || pending.outcome) {
      return false;
    }
    pending.outcome = { ok, result };
    for (const wake of pending.waiting.splice(0)) wake();
    return true;
  }
}
