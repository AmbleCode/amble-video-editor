import { useWorkspace, type PluginWorkspacePanelProps } from "@amble/plugin/client";
import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { EditorFrame } from "./editor-frame";
import { VideoEditorPanel } from "./panel";

/**
 * Picks the editor this client can run. A desktop app that serves the editor interface shows it;
 * every other client keeps the built-in panel, which leaves projects the desktop editor has
 * taken over unchanged.
 */

type Availability =
  | { state: "checking" }
  | { state: "unavailable" }
  | { state: "ready"; origin: string };

interface Project {
  id: string;
  name: string;
}

/** Asks the desktop app whether it serves this add-on's interface. Older apps do not. */
async function findInterface(): Promise<Availability> {
  try {
    const response = await fetch("/addon-web-status/video-editor");
    const status = (await response.json()) as { installed?: boolean; origin?: string };
    if (status.installed && status.origin) return { state: "ready", origin: status.origin };
  } catch {
    // Not the desktop app, or one from before it served add-on interfaces.
  }
  return { state: "unavailable" };
}

type Props = Omit<PluginWorkspacePanelProps, "params" | "revision" | "tab">;

export function EditorPanel(props: Props) {
  const workspace = useWorkspace(props.workspaceId, (item) => ({
    projectId: item.projectId,
    archivingAt: item.archivingAt,
  }));
  const web = props.layout.platform === "web";
  const [availability, setAvailability] = useState<Availability>({
    state: web ? "checking" : "unavailable",
  });
  useEffect(() => {
    if (!web) return;
    let current = true;
    void findInterface().then((found) => current && setAvailability(found));
    return () => {
      current = false;
    };
  }, [web]);

  if (availability.state === "unavailable" || !workspace || workspace.archivingAt) {
    return <VideoEditorPanel {...props} />;
  }
  if (availability.state === "checking") {
    return (
      <View style={{ flex: 1, padding: 16, backgroundColor: props.theme.colors.surface0 }}>
        <Text style={{ color: props.theme.colors.foregroundMuted }}>Opening the video editor…</Text>
      </View>
    );
  }
  return (
    <DesktopEditor
      key={JSON.stringify([props.host.id, workspace.projectId, props.workspaceId])}
      {...props}
      origin={availability.origin}
      projectId={workspace.projectId}
    />
  );
}

function DesktopEditor(props: Props & { origin: string; projectId: string }) {
  const { theme, origin, projectId, workspaceId } = props;
  const [chosen, setChosen] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [previous, setPrevious] = useState(false);
  const onProjects = useCallback((list: Project[], open: string | null, found: string[]) => {
    setProjects(list);
    setOpenId(open);
    setNotes(found);
  }, []);
  const text = { color: theme.colors.foregroundMuted };
  const button = {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.colors.border,
  };
  const earlier = previous || projects.some((project) => project.id.startsWith("amble-"));
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {projects.length > 1 || earlier ? (
        <ScrollView
          horizontal
          style={{ flexGrow: 0 }}
          contentContainerStyle={{ gap: 6, padding: 6, alignItems: "center" }}
        >
          {previous
            ? null
            : projects.map((project) => (
                <Pressable
                  key={project.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: project.id === openId }}
                  onPress={() => setChosen(project.id)}
                  style={[
                    button,
                    project.id === openId ? { backgroundColor: theme.colors.surface2 } : null,
                  ]}
                >
                  <Text style={text}>{project.name}</Text>
                </Pressable>
              ))}
          {earlier ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setPrevious((value) => !value)}
              style={button}
            >
              <Text style={text}>{previous ? "Back to the editor" : "Previous editor"}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : null}
      {!previous && notes.length ? (
        <View accessibilityRole="alert" style={{ paddingHorizontal: 8, paddingBottom: 6 }}>
          <Text style={text}>
            Brought over from the previous editor, which still has the original. {notes.join(" ")}
          </Text>
        </View>
      ) : null}
      {previous ? (
        <VideoEditorPanel {...props} />
      ) : (
        <EditorFrame
          origin={origin}
          scope={{ projectId, workspaceId }}
          editorProjectId={chosen}
          onProjects={onProjects}
          colors={{ background: theme.colors.surface0, text: theme.colors.foregroundMuted }}
        />
      )}
    </View>
  );
}
