import { Text, TextInput, View } from "react-native";
import type { TitleClip } from "../../shared/editor";
import {
  TEXT_ALIGNS,
  TEXT_ANIMATIONS,
  TEXT_FONTS,
  TEXT_RANGES,
  TITLE_PRESETS,
  fontStack,
  resolveTextStyle,
  type TitleStylePatch,
} from "../../shared/features/text";
import { useEditorTheme, useStyles } from "../theme";
import { Action, Field } from "../ui";
import type { EditorApi } from "../state";
import { AddTitleBox } from "../tools/text";
import { ColorControl, Chips, NumberControl, SectionTitle, ToggleControl } from "./style-controls";
import type { InspectorTabProps } from "./types";

const SHADOW_DEFAULT = { color: "#000000", blur: 6, x: 0, y: 2, opacity: 0.6 };
const OUTLINE_DEFAULT = { color: "#000000", width: 3 };
const labelOf = (id: string) =>
  id.replace(/-/g, " ").replace(/^./, (letter) => letter.toUpperCase());
const ANIMATION_OPTIONS = TEXT_ANIMATIONS.map((id) => ({ id, label: labelOf(id) }));
const ALIGN_OPTIONS = TEXT_ALIGNS.map((id) => ({ id, label: labelOf(id) }));
const FONT_OPTIONS = TEXT_FONTS.map((font) => ({ id: font.id, label: font.label }));
const POSITION_OPTIONS = (["top", "middle", "bottom"] as const).map((id) => ({
  id,
  label: labelOf(id),
}));
const RESET_STYLE: TitleStylePatch = {
  font: null,
  weight: null,
  italic: null,
  align: null,
  lineHeight: null,
  letterSpacing: null,
  outline: null,
  shadow: null,
  animation: null,
  boxOpacity: null,
  boxPadding: null,
  boxRadius: null,
  maxWidth: null,
  autoFit: null,
  uppercase: null,
};

/** Styling controls for a selected title. Every control applies at once through set_title_style. */
function TitleStyleControls({ api, clip }: { api: EditorApi; clip: TitleClip }) {
  const theme = useEditorTheme();
  const style = resolveTextStyle(clip.title);
  const patch = (nextStyle: TitleStylePatch) =>
    api.apply({ type: "set_title_style", clipId: clip.id, style: nextStyle });
  const animation = style.animation;
  const withAnimation = (
    next: Partial<{ preset: string; duration: number; out: string | undefined }>,
  ) => {
    const merged = { ...animation, ...next };
    patch({
      animation: {
        preset: merged.preset as (typeof TEXT_ANIMATIONS)[number],
        duration: merged.duration,
        ...(merged.out && merged.out !== "none"
          ? { out: merged.out as (typeof TEXT_ANIMATIONS)[number] }
          : {}),
      },
    });
  };
  const shadow = style.shadow ?? SHADOW_DEFAULT;
  const outline = style.outline ?? OUTLINE_DEFAULT;
  return (
    <View style={{ gap: 8 }}>
      <SectionTitle>Look</SectionTitle>
      <Chips
        label="Preset"
        options={TITLE_PRESETS.map((preset) => ({ id: preset.id, label: preset.label }))}
        value={null}
        onSelect={(preset) => api.apply({ type: "set_title_style", clipId: clip.id, preset })}
      />
      <Chips
        label="Font"
        options={FONT_OPTIONS}
        value={style.font}
        onSelect={(font) => patch({ font })}
        fontFamilyFor={fontStack}
      />
      <NumberControl
        label="Weight"
        value={style.weight}
        min={TEXT_RANGES.weight[0]}
        max={TEXT_RANGES.weight[1]}
        step={100}
        onCommit={(weight) => patch({ weight })}
      />
      <View style={{ flexDirection: "row", gap: 16, flexWrap: "wrap" }}>
        <ToggleControl
          label="Italic"
          value={style.italic}
          onToggle={(italic) => patch({ italic })}
        />
        <ToggleControl
          label="Uppercase"
          value={style.uppercase}
          onToggle={(uppercase) => patch({ uppercase })}
        />
        <ToggleControl
          label="Auto-fit"
          value={style.autoFit}
          onToggle={(autoFit) => patch({ autoFit })}
        />
      </View>
      <Chips
        label="Align"
        options={ALIGN_OPTIONS}
        value={style.align}
        onSelect={(align) => patch({ align })}
      />
      <Chips
        label="Position"
        options={POSITION_OPTIONS}
        value={clip.title.position}
        onSelect={(position) => patch({ position })}
      />
      <NumberControl
        label="Line height"
        value={style.lineHeight}
        min={TEXT_RANGES.lineHeight[0]}
        max={TEXT_RANGES.lineHeight[1]}
        step={0.1}
        onCommit={(lineHeight) => patch({ lineHeight })}
      />
      <NumberControl
        label="Letter spacing (em)"
        value={style.letterSpacing}
        min={TEXT_RANGES.letterSpacing[0]}
        max={TEXT_RANGES.letterSpacing[1]}
        step={0.02}
        onCommit={(letterSpacing) => patch({ letterSpacing })}
      />
      <NumberControl
        label="Max width"
        value={style.maxWidth}
        min={TEXT_RANGES.maxWidth[0]}
        max={TEXT_RANGES.maxWidth[1]}
        step={0.05}
        displayScale={100}
        suffix="%"
        onCommit={(maxWidth) => patch({ maxWidth })}
      />

      <SectionTitle>Background box</SectionTitle>
      <ColorControl
        label="Box color"
        value={clip.title.background}
        onCommit={(background) => patch({ background })}
      />
      <NumberControl
        label="Box opacity"
        value={style.boxOpacity}
        min={0}
        max={1}
        step={0.1}
        displayScale={100}
        suffix="%"
        onCommit={(boxOpacity) => patch({ boxOpacity })}
      />
      <NumberControl
        label="Box padding (em)"
        value={style.boxPadding}
        min={TEXT_RANGES.boxPadding[0]}
        max={TEXT_RANGES.boxPadding[1]}
        step={0.05}
        onCommit={(boxPadding) => patch({ boxPadding })}
      />
      <NumberControl
        label="Box radius (em)"
        value={style.boxRadius}
        min={TEXT_RANGES.boxRadius[0]}
        max={TEXT_RANGES.boxRadius[1]}
        step={0.05}
        onCommit={(boxRadius) => patch({ boxRadius })}
      />

      <SectionTitle>Outline</SectionTitle>
      <ToggleControl
        label="Outline"
        value={style.outline !== null}
        onToggle={(on) => patch({ outline: on ? OUTLINE_DEFAULT : null })}
      />
      {style.outline ? (
        <View style={{ gap: 6 }}>
          <NumberControl
            label="Outline width"
            value={outline.width}
            min={0.5}
            max={TEXT_RANGES.outlineWidth[1]}
            step={0.5}
            onCommit={(width) => patch({ outline: { ...outline, width } })}
          />
          <ColorControl
            label="Outline color"
            value={outline.color}
            onCommit={(color) => patch({ outline: { ...outline, color } })}
          />
        </View>
      ) : null}

      <SectionTitle>Shadow</SectionTitle>
      <ToggleControl
        label="Shadow"
        value={style.shadow !== null}
        onToggle={(on) => patch({ shadow: on ? SHADOW_DEFAULT : null })}
      />
      {style.shadow ? (
        <View style={{ gap: 6 }}>
          <NumberControl
            label="Shadow blur"
            value={shadow.blur}
            min={0}
            max={TEXT_RANGES.shadowBlur[1]}
            step={1}
            onCommit={(blur) => patch({ shadow: { ...shadow, blur } })}
          />
          <NumberControl
            label="Shadow x"
            value={shadow.x}
            min={TEXT_RANGES.shadowOffset[0]}
            max={TEXT_RANGES.shadowOffset[1]}
            step={1}
            onCommit={(x) => patch({ shadow: { ...shadow, x } })}
          />
          <NumberControl
            label="Shadow y"
            value={shadow.y}
            min={TEXT_RANGES.shadowOffset[0]}
            max={TEXT_RANGES.shadowOffset[1]}
            step={1}
            onCommit={(y) => patch({ shadow: { ...shadow, y } })}
          />
          <NumberControl
            label="Shadow opacity"
            value={shadow.opacity}
            min={0.05}
            max={1}
            step={0.1}
            displayScale={100}
            suffix="%"
            onCommit={(opacity) => patch({ shadow: { ...shadow, opacity } })}
          />
          <ColorControl
            label="Shadow color"
            value={shadow.color}
            onCommit={(color) => patch({ shadow: { ...shadow, color } })}
          />
        </View>
      ) : null}

      <SectionTitle>Animation</SectionTitle>
      <Chips
        label="In"
        options={ANIMATION_OPTIONS}
        value={animation.preset}
        onSelect={(preset) => withAnimation({ preset })}
      />
      <Chips
        label="Out"
        options={ANIMATION_OPTIONS}
        value={animation.out ?? "none"}
        onSelect={(out) => withAnimation({ out })}
      />
      <NumberControl
        label="Animation seconds"
        value={animation.duration}
        min={TEXT_RANGES.animationDuration[0]}
        max={TEXT_RANGES.animationDuration[1]}
        step={0.1}
        onCommit={(duration) => withAnimation({ duration })}
      />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
        Move, scale or rotate the title with the Transform tab.
      </Text>
      <Action label="Reset style" onPress={() => patch(RESET_STYLE)} />
    </View>
  );
}

/**
 * Title text, size, colour and position for a selected title (applied with "Apply clip"),
 * and its full style (applied at once), plus the "Add a title" box. Shapes have their own tab.
 */
export function TextTab({ api, clip, draft }: InspectorTabProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  return (
    <View style={{ gap: 10 }}>
      {clip?.kind === "title" ? (
        <>
          <View style={styles.section}>
            <Text style={styles.text}>Title</Text>
            <TextInput
              value={draft.title}
              onChangeText={(title) => draft.set({ title })}
              maxLength={500}
              multiline
              numberOfLines={3}
              style={[styles.input, { minHeight: 56, textAlignVertical: "top" }]}
              placeholder="Title text (Enter adds a line)"
              placeholderTextColor={theme.colors.foregroundMuted}
            />
            <Field
              label="Title size"
              value={draft.fontSize}
              setValue={(fontSize) => draft.set({ fontSize })}
            />
            <TextInput
              value={draft.titleColor}
              onChangeText={(titleColor) => draft.set({ titleColor })}
              maxLength={7}
              style={styles.input}
              placeholder="#ffffff"
              placeholderTextColor={theme.colors.foregroundMuted}
            />
            <View style={styles.row}>
              {(["top", "middle", "bottom"] as const).map((position) => (
                <Action
                  key={position}
                  label={position[0]!.toUpperCase() + position.slice(1)}
                  primary={draft.titlePosition === position}
                  onPress={() => draft.set({ titlePosition: position })}
                />
              ))}
            </View>
          </View>
          <View style={styles.section}>
            <TitleStyleControls api={api} clip={clip} />
          </View>
        </>
      ) : null}
      <AddTitleBox api={api} />
    </View>
  );
}
