import type { PluginTheme } from "@getpaseo/plugin";
import { Platform, Pressable, Text, View } from "react-native";
import { useState, type ReactNode } from "react";
export type Theme = PluginTheme;
export const callFont = Platform.select({ web: "Inter, system-ui, sans-serif" });
export function size(theme: Theme) {
  return (theme as Theme & { fontSize?: { base?: number } }).fontSize?.base ?? 14;
}
export function Button({
  theme,
  label,
  onPress,
  disabled,
  primary,
  danger,
  selected,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
  selected?: boolean;
}) {
  const c = theme.colors;
  const [focus, setFocus] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!selected }}
      disabled={disabled}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      onPress={onPress}
      style={({ pressed }) => ({
        borderRadius: 9,
        paddingHorizontal: 11,
        paddingVertical: 9,
        minHeight: 38,
        justifyContent: "center",
        maxWidth: "100%",
        borderWidth: 1,
        borderColor: focus ? c.foreground : selected ? c.accent : "transparent",
        backgroundColor: primary ? c.accent : pressed ? c.border : c.surface2,
        opacity: disabled ? 0.48 : 1,
      })}
    >
      <Text
        style={{
          fontWeight: "600",
          fontSize: size(theme),
          color: primary ? c.accentForeground : danger ? c.statusDanger : selected ? c.accent : c.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
export function Row({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>{children}</View>
  );
}
export function Label({
  theme,
  children,
  muted,
  bold,
  warn,
}: {
  theme: Theme;
  children: ReactNode;
  muted?: boolean;
  bold?: boolean;
  warn?: boolean;
}) {
  return (
    <Text
      selectable
      style={{
        fontWeight: bold ? "700" : "400",
        fontSize: size(theme) + (bold ? 1 : 0),
        color: warn
          ? theme.colors.statusWarning
          : muted
            ? theme.colors.foregroundMuted
            : theme.colors.foreground,
      }}
    >
      {children}
    </Text>
  );
}
