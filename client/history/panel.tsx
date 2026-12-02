import { useQuery } from "@tanstack/react-query";
import { Pressable, ScrollView, Text, View } from "react-native";
import { errorCode, friendlyError } from "../format";
import { useVideoEditorRpc } from "../rpc";
import { useEditorState, type EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import { rowState, stepsToEntry } from "./index";

/**
 * The undo/redo list: every retained step with its label and who made it, and a click on
 * any row jumps there in one atomic move. Shares the host history with agents and Undo/Redo.
 */
export function HistoryPanel({ api, onClose }: { api: EditorApi; onClose(): void }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const rpc = useVideoEditorRpc();
  const { getHistory, jumpHistory } = rpc;
  const scope = api.scope;
  const revision = api.document.revision;
  const history = useQuery({
    queryKey: [
      "video-editor-history",
      scope.projectId,
      scope.workspaceId,
      scope.videoProjectId ?? "",
      revision,
    ],
    queryFn: () => getHistory(scope),
    retry: false,
  });
  const data = history.data;
  const busy = !!useEditorState(api.store, (state) => state.busy);

  const jump = (steps: number) => {
    if (steps === 0 || busy) return;
    void api.run("Jumping in history", () =>
      jumpHistory({ ...scope, expectedRevision: api.document.revision, steps }),
    );
  };

  return (
    <View
      accessibilityLabel="History panel"
      style={{
        width: 340,
        maxWidth: "100%",
        maxHeight: "100%",
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 14,
        overflow: "hidden",
        boxShadow: "0 24px 60px rgba(0, 0, 0, 0.45)",
      }}
    >
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>History</Text>
        <Action label="Close history" onPress={onClose} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 8, gap: 4 }}>
        {history.isError ? (
          <Text accessibilityRole="alert" style={styles.danger}>
            {friendlyError(errorCode(history.error))}
          </Text>
        ) : null}
        {!data && !history.isError ? <Text style={styles.muted}>Loading history…</Text> : null}
        {data && data.entries.length === 0 ? (
          <Text style={styles.muted}>
            No edits yet. Each change you or the agent make is listed here.
          </Text>
        ) : null}
        {data && data.entries.length > 0 ? (
          <HistoryRow
            label="Start of retained history"
            detail={`Before the oldest of the last ${data.entries.length} steps`}
            state={data.current === 0 ? "current" : "applied"}
            onPress={() => jump(stepsToEntry(data.current, -1))}
            disabled={busy || data.current === 0}
          />
        ) : null}
        {data?.entries.map((entry) => (
          <HistoryRow
            key={entry.index}
            label={entry.label}
            detail={`${entry.actor === "manual" ? "Panel action" : "Edit"} · ${time(entry.at)}`}
            state={rowState(data.current, entry.index)}
            onPress={() => jump(stepsToEntry(data.current, entry.index))}
            disabled={busy || stepsToEntry(data.current, entry.index) === 0}
          />
        ))}
        {data ? (
          <Text style={[styles.muted, { padding: 6 }]}>
            The last 50 steps are kept. Making a new edit after jumping back drops the undone steps.
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

function time(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso.slice(11, 19) : date.toLocaleTimeString();
}

function HistoryRow(props: {
  label: string;
  detail: string;
  state: "applied" | "current" | "undone";
  disabled: boolean;
  onPress(): void;
}) {
  const theme = useEditorTheme();
  const current = props.state === "current";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.state === "undone" ? "Redo to" : "Go to"} ${props.label}`}
      accessibilityState={{ selected: current, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        borderLeftWidth: 3,
        borderLeftColor: current ? theme.colors.accent : "transparent",
        backgroundColor: current ? theme.colors.surface2 : "transparent",
        opacity: props.state === "undone" ? 0.55 : 1,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          color: theme.colors.foreground,
          fontSize: 12,
          fontWeight: current ? "600" : "400",
        }}
      >
        {props.label}
        {props.state === "undone" ? "  (undone)" : ""}
      </Text>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
        {props.detail}
      </Text>
    </Pressable>
  );
}
