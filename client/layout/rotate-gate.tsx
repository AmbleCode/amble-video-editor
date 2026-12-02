import { useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { viewportInfo, watchViewport } from "../dom";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import { isPhonePortrait } from "./mode";

/** Kept for the session so a rotation-locked phone is only asked once. */
let continued = false;

/**
 * Asks a phone held upright to turn sideways. It covers the editor and does not unmount it, so
 * the project, selection and drafts are untouched. Browsers cannot lock orientation outside
 * full screen (iOS Safari not at all), so the person turns the phone or carries on upright.
 */
export function RotateGate() {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const portrait = useSyncExternalStore(
    watchViewport,
    () => isPhonePortrait(viewportInfo()),
    () => false,
  );
  const [dismissed, setDismissed] = useState(continued);
  if (!portrait || dismissed) return null;
  return (
    <View
      accessibilityViewIsModal
      accessibilityLabel="Rotate your phone"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 80,
        backgroundColor: theme.colors.surface0,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        gap: 12,
      }}
    >
      <Text accessibilityRole="header" style={[styles.title, { textAlign: "center" }]}>
        Turn your phone sideways
      </Text>
      <Text style={[styles.muted, { textAlign: "center", fontSize: 13, maxWidth: 300 }]}>
        The video editor is laid out for landscape. Your project stays as it is. If the screen does
        not turn, switch off rotation lock.
      </Text>
      <Action
        label="Continue upright"
        onPress={() => {
          continued = true;
          setDismissed(true);
        }}
      />
    </View>
  );
}
