import { ScrollView, Text, View } from "react-native";
import { clipName } from "../format";
import { activeInspectorTab, INSPECTOR_TABS } from "../inspector";
import { buildClipOperation, draftValidity, useClipDraft } from "../inspector/clip-draft";
import { useEditorState, type EditorApi } from "../state";
import { CLIP_INK, LAYOUT, clipColor, useEditorTheme, useStyles } from "../theme";
import { Action, TabStrip } from "../ui";

function kindLabel(kind: string): string {
  return kind === "media" ? "CLIP" : kind.toUpperCase();
}

/**
 * The inspector card: selection header, registered tabs, and the "Apply clip" footer
 * that applies the clip drafts shared by the tabs.
 */
export function InspectorCard({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const preferred = useEditorState(api.store, (state) => state.inspectorTab);
  const busy = !!useEditorState(api.store, (state) => state.busy);
  const { clip, document } = api;
  const draft = useClipDraft(clip);
  const tabs = INSPECTOR_TABS.filter((tab) => tab.appliesTo(clip));
  const active = activeInspectorTab(preferred, clip);
  const Body = active.Component;
  const validity = clip ? draftValidity(clip, draft) : null;
  const valid = !!validity && validity.numbersValid && validity.titleValid;
  return (
    <View style={[styles.card, { flex: 1, minHeight: 0 }]}>
      <View style={styles.cardHeader}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={styles.cardTitle}>
            {clip ? clipName(document.assets, clip) : "No selection"}
          </Text>
          <Text style={styles.subtitle}>
            {clip
              ? `${clip.duration.toFixed(2)}s on ${clip.trackId}`
              : "Select a clip on the timeline."}
          </Text>
        </View>
        {clip ? (
          <View
            style={{
              backgroundColor: clipColor(clip, document.assets),
              borderRadius: 5,
              paddingHorizontal: 6,
              paddingVertical: 2,
            }}
          >
            <Text style={{ color: CLIP_INK, fontSize: 10, fontWeight: "700" }}>
              {kindLabel(clip.kind)}
            </Text>
          </View>
        ) : null}
      </View>
      <TabStrip
        tabs={tabs}
        active={active.id}
        onSelect={(id) => api.store.set({ inspectorTab: id })}
      />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 8 }}>
        <Body api={api} clip={clip} draft={draft} busy={busy} />
      </ScrollView>
      {clip ? (
        <View
          style={{ padding: 12, gap: 6, borderTopWidth: 1, borderTopColor: theme.colors.border }}
        >
          {validity && !validity.numbersValid ? (
            <Text style={styles.danger}>Enter valid non-negative numbers before applying.</Text>
          ) : null}
          {validity && !validity.titleValid ? (
            <Text style={styles.danger}>Enter a valid title size and #rrggbb color.</Text>
          ) : null}
          <Action
            label="Apply clip"
            primary
            disabled={busy || !valid}
            onPress={() => {
              const operation = buildClipOperation(clip, draft);
              if (operation) api.apply(operation);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
