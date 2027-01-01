import { describe, expect, test } from "vitest";
import { EditorCalls } from "./editor-calls";

const scope = { projectId: "p", workspaceId: "w" };
const other = { projectId: "p", workspaceId: "other" };

function clock() {
  let now = 1_000_000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("EditorCalls", () => {
  test("a call with no open panel fails at once and is never queued", async () => {
    const calls = new EditorCalls({ waitMs: 5 });
    const reply = await calls.submit(scope, { kind: "list" });
    expect(reply).toMatchObject({ status: "failed", editorOpen: false });
    expect(reply.error).toContain("VIDEO_EDITOR_NOT_OPEN");
    // Opening the panel afterwards must not run it by surprise.
    expect(calls.claim(scope)).toBeNull();
    expect(() => calls.read(scope, reply.callId)).toThrow("VIDEO_EDITOR_CALL_UNKNOWN");
  });

  test("claim marks the panel as open and hands each call out exactly once, oldest first", async () => {
    const time = clock();
    const calls = new EditorCalls({ now: time.now, waitMs: 1 });
    expect(calls.isOpen(scope)).toBe(false);
    calls.claim(scope);
    expect(calls.isOpen(scope)).toBe(true);
    const first = calls.submit(scope, { kind: "run", tool: "a", args: {} });
    const second = calls.submit(scope, { kind: "run", tool: "b", args: {} });
    const one = calls.claim(scope);
    const two = calls.claim(scope);
    expect([one?.tool, two?.tool]).toEqual(["a", "b"]);
    expect(calls.claim(scope)).toBeNull();
    await Promise.all([first, second]);
  });

  test("a call that is not answered in time reports waiting and can be read later", async () => {
    const calls = new EditorCalls({ waitMs: 5 });
    calls.claim(scope);
    const waiting = await calls.submit(scope, { kind: "list", query: "marker" });
    expect(waiting).toMatchObject({ status: "waiting", editorOpen: true });
    const call = calls.claim(scope)!;
    expect(call).toMatchObject({ id: waiting.callId, kind: "list", query: "marker" });
    expect(calls.read(scope, call.id).status).toBe("waiting");
    expect(calls.answer(scope, call.id, true, JSON.stringify({ tools: [] }))).toBe(true);
    expect(calls.read(scope, call.id)).toMatchObject({ status: "done", result: { tools: [] } });
  });

  test("an answer that arrives during the wait is returned by submit itself", async () => {
    const calls = new EditorCalls({ waitMs: 5_000 });
    calls.claim(scope);
    const pending = calls.submit(scope, { kind: "run", tool: "t", args: { x: 1 } });
    const call = calls.claim(scope)!;
    calls.answer(scope, call.id, false, "VIDEO_EDITOR_TIME");
    const reply = await pending;
    expect(reply).toMatchObject({ status: "failed", error: "VIDEO_EDITOR_TIME" });
  });

  test("an answer needs a claimed call, the right scope, and only counts once", async () => {
    const calls = new EditorCalls({ waitMs: 1 });
    calls.claim(scope);
    const reply = await calls.submit(scope, { kind: "list" });
    // Not claimed yet.
    expect(calls.answer(scope, reply.callId, true, "{}")).toBe(false);
    calls.claim(scope);
    // Another workspace cannot answer or read it.
    expect(calls.answer(other, reply.callId, true, "{}")).toBe(false);
    expect(() => calls.read(other, reply.callId)).toThrow("VIDEO_EDITOR_CALL_UNKNOWN");
    expect(calls.answer(scope, "no-such-call", true, "{}")).toBe(false);
    expect(calls.answer(scope, reply.callId, true, '{"first":true}')).toBe(true);
    expect(calls.answer(scope, reply.callId, true, '{"second":true}')).toBe(false);
    expect(calls.read(scope, reply.callId)).toMatchObject({ result: { first: true } });
  });

  test("scopes are isolated: a panel only claims its own workspace's calls", async () => {
    const calls = new EditorCalls({ waitMs: 1 });
    calls.claim(scope);
    calls.claim(other);
    await calls.submit(scope, { kind: "list" });
    expect(calls.claim(other)).toBeNull();
    expect(calls.claim(scope)).not.toBeNull();
  });

  test("the panel counts as closed five seconds after its last check-in", () => {
    const time = clock();
    const calls = new EditorCalls({ now: time.now });
    calls.claim(scope);
    time.advance(4_999);
    expect(calls.isOpen(scope)).toBe(true);
    time.advance(2);
    expect(calls.isOpen(scope)).toBe(false);
  });

  test("calls are forgotten after ten minutes", async () => {
    const time = clock();
    const calls = new EditorCalls({ now: time.now, waitMs: 1 });
    calls.claim(scope);
    const reply = await calls.submit(scope, { kind: "list" });
    time.advance(10 * 60_000 + 1);
    calls.claim(scope);
    expect(() => calls.read(scope, reply.callId)).toThrow("VIDEO_EDITOR_CALL_UNKNOWN");
  });

  test("more than one hundred live calls is refused as busy", async () => {
    const time = clock();
    const calls = new EditorCalls({ now: time.now, waitMs: 1 });
    calls.claim(scope);
    for (let index = 0; index < 100; index += 1) await calls.submit(scope, { kind: "list" });
    await expect(calls.submit(scope, { kind: "list" })).rejects.toThrow("VIDEO_EDITOR_BUSY");
  });
});
