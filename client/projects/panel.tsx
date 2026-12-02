import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { listTemplates } from "../../shared/templates";
import { errorCode, friendlyError, seconds } from "../format";
import { useEditorState, type EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";

function Chip({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress(): void;
  disabled?: boolean;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 999,
        opacity: disabled ? 0.45 : 1,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ fontSize: 11, color: theme.colors.foreground }}>{label}</Text>
    </Pressable>
  );
}

/**
 * Video projects of this workspace: switch, create (blank or from a template), rename,
 * delete, add a template to the open project, and export/import a project package.
 */
export function ProjectsPanel({ api, onClose }: { api: EditorApi; onClose(): void }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const projects = api.projects;
  const revision = api.document.revision;
  const list = useQuery({
    queryKey: [
      "video-editor-projects",
      api.scope.projectId,
      api.scope.workspaceId,
      projects.activeId ?? "",
      revision,
    ],
    queryFn: () => projects.list(),
    retry: false,
  });
  const [title, setTitle] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const busy = !!useEditorState(api.store, (state) => state.busy);
  const templates = listTemplates();
  const count = list.data?.projects.length ?? 0;

  const close = (action: () => unknown) => () => {
    void action();
  };

  return (
    <View
      accessibilityLabel="Projects panel"
      style={{
        width: 380,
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
        <Text style={styles.cardTitle}>Video projects{count > 0 ? ` · ${count}` : ""}</Text>
        <Action label="Close projects" onPress={onClose} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 10, gap: 8 }}>
        {list.isError ? (
          <Text accessibilityRole="alert" style={styles.danger}>
            {friendlyError(errorCode(list.error))}
          </Text>
        ) : null}
        {list.data?.projects.map((project) => {
          const isOpen = project.id === projects.activeId;
          return (
            <View
              key={project.id}
              style={styles.section}
              accessibilityLabel={`Project ${project.title}`}
            >
              {renaming?.id === project.id ? (
                <View style={styles.row}>
                  <TextInput
                    value={renaming.title}
                    onChangeText={(value) => setRenaming({ id: project.id, title: value })}
                    maxLength={120}
                    accessibilityLabel="Project name"
                    style={[styles.input, { flex: 1 }]}
                  />
                  <Action
                    label="Save name"
                    primary
                    disabled={busy || renaming.title.trim() === ""}
                    onPress={close(async () => {
                      await projects.rename(project.id, renaming.title.trim());
                      setRenaming(null);
                      await list.refetch();
                    })}
                  />
                </View>
              ) : (
                <View style={[styles.row, { justifyContent: "space-between" }]}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={styles.text}>
                      {project.title}
                      {isOpen ? "  (open)" : ""}
                    </Text>
                    <Text numberOfLines={1} style={styles.muted}>
                      {project.error
                        ? friendlyError(project.error)
                        : `${project.clips} clips · ${project.assets} media · ${seconds(project.duration)} · rev ${project.revision}`}
                    </Text>
                  </View>
                </View>
              )}
              <View style={styles.wrap}>
                <Action
                  label={`Open ${project.title}`}
                  disabled={busy || isOpen || !!project.error}
                  onPress={close(async () => {
                    await projects.open(project.id);
                    onClose();
                  })}
                />
                <Action
                  label={`Rename ${project.title}`}
                  disabled={busy}
                  onPress={() => setRenaming({ id: project.id, title: project.title })}
                />
                {confirmDelete === project.id ? (
                  <Action
                    label={`Confirm delete ${project.title}`}
                    disabled={busy}
                    onPress={close(async () => {
                      setConfirmDelete(null);
                      await projects.remove(project.id);
                      await list.refetch();
                    })}
                  />
                ) : (
                  <Action
                    label={`Delete ${project.title}`}
                    disabled={busy || count <= 1}
                    onPress={() => setConfirmDelete(project.id)}
                  />
                )}
              </View>
              {confirmDelete === project.id ? (
                <Text style={styles.danger}>
                  Deletes this project and its media files. This cannot be undone.
                </Text>
              ) : null}
            </View>
          );
        })}

        <Text style={styles.label}>New project</Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          maxLength={120}
          placeholder="Project name (optional)"
          placeholderTextColor={theme.colors.foregroundMuted}
          accessibilityLabel="New project name"
          style={styles.input}
        />
        <View style={styles.wrap}>
          <Action
            label="Blank project"
            primary
            disabled={busy}
            onPress={close(async () => {
              await projects.create({ ...(title.trim() ? { title: title.trim() } : {}) });
              setTitle("");
              onClose();
            })}
          />
        </View>
        <Text style={styles.label}>Templates</Text>
        {templates.map((template) => (
          <View key={template.id} style={{ gap: 4 }}>
            <View style={{ minWidth: 0 }}>
              <Text numberOfLines={1} style={styles.text}>
                {template.name}
              </Text>
              <Text numberOfLines={2} style={styles.muted}>
                {template.description}
                {template.canvas ? ` ${template.canvas.width}x${template.canvas.height}.` : ""}
              </Text>
            </View>
            <View style={styles.wrap}>
              <Chip
                label={`New from ${template.name}`}
                disabled={busy}
                onPress={close(async () => {
                  await projects.create({
                    templateId: template.id,
                    ...(title.trim() ? { title: title.trim() } : {}),
                  });
                  setTitle("");
                  onClose();
                })}
              />
              <Chip
                label={`Add ${template.name} here`}
                disabled={busy}
                onPress={close(async () => {
                  await projects.applyTemplate(template.id);
                  onClose();
                })}
              />
            </View>
          </View>
        ))}

        <Text style={styles.label}>Package</Text>
        <Text style={styles.muted}>
          A package is one ZIP with the project and its media. Importing makes a new project; your
          open one is not changed.
        </Text>
        <View style={styles.wrap}>
          <Action
            label="Export project package"
            disabled={busy}
            onPress={close(() => projects.exportPackage())}
          />
          <Action
            label="Import project package"
            disabled={busy}
            onPress={close(async () => {
              await projects.importPackage();
              onClose();
            })}
          />
        </View>
      </ScrollView>
    </View>
  );
}
