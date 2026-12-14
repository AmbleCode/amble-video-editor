import { useRpc } from "@amble/plugin/client";
import { createElement, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  answerEditorCall,
  appendEditorUpload,
  beginEditorUpload,
  claimEditorCall,
  finishEditorUpload,
  openEditorProject,
  readEditorChunk,
  saveEditorProject,
} from "../shared/actions/editor";
import type { FrameMessage } from "../shared/editor-bridge";
import { createEditorHost, type EditorScope } from "./editor-host";

interface FrameWindow {
  postMessage(message: unknown, targetOrigin: string, transfer?: ArrayBuffer[]): void;
}
interface FrameElement {
  contentWindow: FrameWindow | null;
}
interface MessageSource {
  addEventListener(type: "message", listener: (event: MessageLike) => void): void;
  removeEventListener(type: "message", listener: (event: MessageLike) => void): void;
}
interface MessageLike {
  source: unknown;
  data: unknown;
}

/** The editor interface the desktop app serves, wired to this workspace. */
export function EditorFrame({
  origin,
  scope,
  editorProjectId,
  onProjects,
  colors,
}: {
  origin: string;
  scope: EditorScope;
  editorProjectId: string | null;
  onProjects(
    projects: { id: string; name: string }[],
    openId: string | null,
    notes: string[],
  ): void;
  colors: { background: string; text: string };
}) {
  const open = useRpc(openEditorProject);
  const begin = useRpc(beginEditorUpload);
  const append = useRpc(appendEditorUpload);
  const finish = useRpc(finishEditorUpload);
  const read = useRpc(readEditorChunk);
  const save = useRpc(saveEditorProject);
  const claim = useRpc(claimEditorCall);
  const answer = useRpc(answerEditorCall);
  const calls = { open, begin, append, finish, read, save, claim, answer };
  // The calls are read when a message arrives, so their identity does not restart the frame.
  const latest = useRef(calls);
  latest.current = calls;
  const report = useRef(onProjects);
  report.current = onProjects;

  const [failed, setFailed] = useState(false);
  const frame = useRef<FrameElement | null>(null);

  const { projectId, workspaceId } = scope;
  const host = useMemo(
    () =>
      createEditorHost({
        scope: { projectId, workspaceId },
        ...(editorProjectId ? { editorProjectId } : {}),
        onProjects: (projects, openId, notes) => report.current(projects, openId, notes),
        rpc: {
          open: (input) => latest.current.open(input),
          begin: (input) => latest.current.begin(input),
          append: (input) => latest.current.append(input),
          finish: (input) => latest.current.finish(input),
          read: (input) => latest.current.read(input),
          save: (input) => latest.current.save(input),
          claim: (input) => latest.current.claim(input),
          answer: (input) => latest.current.answer(input),
        },
        // The frame's origin has no network, so nothing posted to it can leave the computer.
        post: (message, transfer) =>
          frame.current?.contentWindow?.postMessage(message, "*", transfer),
        onStatus: (state) => setFailed(state === "failed"),
      }),
    [projectId, workspaceId, editorProjectId],
  );

  useEffect(() => {
    const source = globalThis as unknown as MessageSource;
    const receive = (event: MessageLike) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      void host.receive(event.data as FrameMessage);
    };
    source.addEventListener("message", receive);
    let polling = false;
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      void host
        .poll()
        .catch(() => undefined)
        .finally(() => {
          polling = false;
        });
    }, 1_000);
    return () => {
      clearInterval(timer);
      source.removeEventListener("message", receive);
    };
  }, [host]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {failed ? (
        <Text accessibilityRole="alert" style={{ color: colors.text, padding: 8 }}>
          VIDEO_EDITOR_SAVE_FAILED: The last change is not saved yet. Keep this panel open.
        </Text>
      ) : null}
      {createElement("iframe", {
        ref: frame,
        src: `${origin}/`,
        key: editorProjectId ?? "current",
        title: "Video editor",
        // The frame keeps its own origin, which is not the app's, so it cannot reach into the app
        // or drop its own sandbox. It needs that origin for workers and storage, and downloads
        // for exports. Same rule exception as the app's browser pane.
        // oxlint-disable-next-line react/iframe-missing-sandbox
        sandbox: "allow-scripts allow-same-origin allow-downloads allow-modals allow-forms",
        allow: "fullscreen; clipboard-read; clipboard-write; microphone; camera; display-capture",
        style: { border: 0, width: "100%", height: "100%", flexGrow: 1 },
      })}
    </View>
  );
}
