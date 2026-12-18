import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { VideoAsset } from "../../shared/editor";
import { attachDragSource, attachFileDrop } from "../dom";
import { friendlyError } from "../format";
import type { EditorApi } from "../state";
import { useEditorState } from "../state";
import { CLIP_COLORS, useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import {
  BIN_KINDS,
  BIN_SORTS,
  lengthBadge,
  sizeLabel,
  visibleAssets,
  type BinKindFilter,
  type BinSort,
} from "./bin-model";
import { ASSET_DRAG_MIME, dragPayload } from "./drag-payload";
import { RecorderPanel } from "./recorder-panel";

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress(): void }) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={{
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          color: active ? theme.colors.accentForeground : theme.colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** Bars standing in for a waveform on audio assets (the real one lives on the timeline). */
function WaveIcon({ color }: { color: string }) {
  const heights = [10, 22, 14, 28, 18, 30, 12, 24, 16, 8];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }} accessibilityLabel="Audio">
      {heights.map((height) => (
        <View key={height} style={{ width: 3, height, borderRadius: 2, backgroundColor: color }} />
      ))}
    </View>
  );
}

function Thumb({ api, asset }: { api: EditorApi; asset: VideoAsset }) {
  const theme = useEditorTheme();
  const [uri, setUri] = useState<string | null>(null);
  const thumbnail = api.media.thumbnail;
  useEffect(() => {
    let cancelled = false;
    setUri(null);
    void thumbnail(asset).then((value) => {
      if (!cancelled) setUri(value);
      return undefined;
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbnail, asset.id, asset.missing, asset.source.kind === "store" ? asset.source.key : ""]);
  const badge = lengthBadge(asset.duration);
  return (
    <View
      style={{
        width: 76,
        height: 46,
        borderRadius: 6,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: asset.kind === "audio" ? theme.colors.surface2 : "#000000",
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      {asset.kind === "audio" ? (
        <WaveIcon color={CLIP_COLORS.audio} />
      ) : uri ? (
        <Image
          accessibilityLabel={`Preview of ${asset.name}`}
          source={{ uri }}
          style={{ width: 76, height: 46 }}
          resizeMode="contain"
        />
      ) : (
        <Text style={{ fontSize: 10, color: "#9aa4b2" }}>
          {asset.kind === "image" ? "Image" : "Video"}
        </Text>
      )}
      {badge ? (
        <View
          style={{
            position: "absolute",
            right: 2,
            bottom: 2,
            paddingHorizontal: 4,
            borderRadius: 3,
            backgroundColor: "rgba(0,0,0,0.72)",
          }}
        >
          <Text style={{ fontSize: 9, color: "#ffffff" }}>{badge}</Text>
        </View>
      ) : null}
    </View>
  );
}

function AssetRow({ api, asset, busy }: { api: EditorApi; asset: VideoAsset; busy: boolean }) {
  const styles = useStyles(useEditorTheme());
  const [node, setNode] = useState<unknown>(null);
  useEffect(() => {
    if (!node || asset.missing) return;
    return attachDragSource(node, ASSET_DRAG_MIME, () => dragPayload(asset));
  }, [asset, node]);
  const size = asset.width && asset.height ? ` · ${asset.width}x${asset.height}` : "";
  return (
    <View ref={setNode as never} style={styles.section} accessibilityLabel={`Asset ${asset.name}`}>
      <View style={styles.row}>
        <Thumb api={api} asset={asset} />
        <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
          <Text numberOfLines={1} style={styles.text}>
            {asset.name}
          </Text>
          <Text numberOfLines={1} style={styles.muted}>
            {asset.kind} · {sizeLabel(asset.bytes)}
            {size}
            {asset.kind !== "image" && asset.duration === null ? " · length unknown" : ""}
          </Text>
        </View>
      </View>
      {asset.missing ? (
        <View style={styles.row}>
          <Text style={styles.danger}>Original missing</Text>
          <Action
            label="Relink"
            onPress={() => void api.media.importFile(asset.id, asset.kind)}
            disabled={busy}
          />
        </View>
      ) : (
        <View style={styles.wrap}>
          <Action
            label="Add to timeline"
            onPress={() => api.media.addToTimeline(asset)}
            disabled={busy}
          />
          <Action label="Forget" onPress={() => api.media.forgetAsset(asset)} disabled={busy} />
        </View>
      )}
    </View>
  );
}

function ImportQueue({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const queue = useEditorState(api.store, (state) => state.importQueue);
  if (queue.length === 0) return null;
  const finished = queue.some((item) => item.state === "done" || item.state === "failed");
  return (
    <View style={styles.section} accessibilityLabel="Import queue">
      <View style={[styles.row, { justifyContent: "space-between" }]}>
        <Text style={styles.text}>
          Importing · {queue.filter((item) => item.state === "done").length}/{queue.length}
        </Text>
        {finished ? <Action label="Clear list" onPress={api.media.clearImportQueue} /> : null}
      </View>
      {queue.map((item) => (
        <View key={item.id} style={{ gap: 3 }}>
          <Text numberOfLines={1} style={styles.muted}>
            {item.name} ·{" "}
            {item.state === "failed"
              ? "failed"
              : item.state === "done"
                ? "done"
                : item.state === "waiting"
                  ? "waiting"
                  : `${Math.round(item.progress * 100)}%`}
          </Text>
          <View
            style={{
              height: 4,
              borderRadius: 2,
              backgroundColor: theme.colors.surface2,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                height: 4,
                width: `${Math.round((item.state === "done" ? 1 : item.progress) * 100)}%`,
                backgroundColor:
                  item.state === "failed" ? theme.colors.statusDanger : theme.colors.accent,
              }}
            />
          </View>
          {item.error ? <Text style={styles.danger}>{friendlyError(item.error)}</Text> : null}
        </View>
      ))}
    </View>
  );
}

/**
 * The media bin: import (picker, drag and drop, several files at once), recording,
 * search/filter/sort, and one row per asset with preview, badges and actions.
 */
export function MediaBin({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const busy = useEditorState(api.store, (state) => state.busy);
  const workspacePath = useEditorState(api.store, (state) => state.workspacePath);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<BinKindFilter>("all");
  const [sort, setSort] = useState<BinSort>("newest");
  const [dropping, setDropping] = useState(false);
  const [node, setNode] = useState<unknown>(null);
  const [fromWorkspace, setFromWorkspace] = useState(false);

  const importFiles = api.media.importFiles;
  useEffect(() => {
    if (!node) return;
    return attachFileDrop(node, {
      onActive: setDropping,
      onFiles: (files) => void importFiles(files),
    });
  }, [importFiles, node]);

  const assets = api.document.assets;
  const shown = useMemo(
    () => visibleAssets(assets, { query, kind, sort }),
    [assets, kind, query, sort],
  );
  const isBusy = !!busy;
  return (
    <View
      ref={setNode as never}
      style={{
        flex: 1,
        minHeight: 0,
        borderWidth: 2,
        borderStyle: "dashed",
        borderColor: dropping ? theme.colors.accent : "transparent",
        borderRadius: 10,
      }}
    >
      <ScrollView contentContainerStyle={{ padding: 10, gap: 8 }}>
        <Action
          label="Import video, audio or image"
          primary
          onPress={() => void api.media.importFile()}
          disabled={isBusy}
        />
        <Text style={styles.label}>
          {dropping ? "Drop files to import them" : "Choose several files, or drop them here."}
        </Text>
        <ImportQueue api={api} />
        <RecorderPanel api={api} />
        {fromWorkspace ? (
          <View style={{ gap: 6 }}>
            <TextInput
              value={workspacePath}
              onChangeText={(value) => api.store.set({ workspacePath: value })}
              maxLength={4096}
              placeholder="Relative workspace path, e.g. assets/intro.mp4"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.input}
              accessibilityLabel="Workspace media path"
            />
            <Action
              label="Import from workspace"
              onPress={() => api.media.importWorkspace(workspacePath)}
              disabled={isBusy}
            />
          </View>
        ) : (
          <Action label="From a workspace file..." onPress={() => setFromWorkspace(true)} />
        )}
        {assets.length === 0 ? (
          <Text style={styles.muted}>
            Import a short video to start. Originals are preserved in the host data directory;
            workspace imports also keep the source file unchanged.
          </Text>
        ) : (
          <>
            <Text style={[styles.label, { marginTop: 4 }]}>
              Project media ·{" "}
              {shown.length === assets.length
                ? assets.length
                : `${shown.length} of ${assets.length}`}
            </Text>
            <TextInput
              value={query}
              onChangeText={setQuery}
              maxLength={80}
              placeholder="Search media"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.input}
              accessibilityLabel="Search media"
            />
            <View style={styles.wrap}>
              {BIN_KINDS.map((entry) => (
                <Chip
                  key={entry.id}
                  label={entry.label}
                  active={kind === entry.id}
                  onPress={() => setKind(entry.id)}
                />
              ))}
            </View>
            <View style={styles.wrap}>
              <Text style={[styles.label, { alignSelf: "center" }]}>Sort</Text>
              {BIN_SORTS.map((entry) => (
                <Chip
                  key={entry.id}
                  label={entry.label}
                  active={sort === entry.id}
                  onPress={() => setSort(entry.id)}
                />
              ))}
            </View>
            {shown.length === 0 ? <Text style={styles.muted}>No media matches.</Text> : null}
          </>
        )}
        {shown.map((asset) => (
          <AssetRow key={asset.id} api={api} asset={asset} busy={isBusy} />
        ))}
      </ScrollView>
    </View>
  );
}
