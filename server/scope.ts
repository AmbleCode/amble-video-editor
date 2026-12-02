export interface VideoEditorProjectScope {
  projectId: string;
  workspaceId: string;
  /** Act on this video project instead of the workspace's active one (stream F). */
  videoProjectId?: string | undefined;
}
