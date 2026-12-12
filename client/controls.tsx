import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, Text, View } from "react-native";
import { useState, type ComponentProps, type ReactNode } from "react";

export type Theme = PluginTheme;
type Content = { theme: Theme; children: ReactNode };
export const callFont = Platform.select({ web: "Inter, system-ui, sans-serif" });
export function size(theme: Theme) {
  return (theme as Theme & { fontSize?: { base?: number } }).fontSize?.base ?? 14;
}

// Match the transcript measure, even in a full-width panel.
export const column = {
  width: "100%",
  maxWidth: 700,
  alignSelf: "center",
} as const;

export function Heading({ theme, children }: Content) {
  const fontSize = size(theme) + 7;
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: theme.colors.foreground,
        fontFamily: callFont,
        fontWeight: "600",
        fontSize,
        lineHeight: Math.round(fontSize * 1.24),
        letterSpacing: -0.5,
      }}
    >
      {children}
    </Text>
  );
}

export function Label({
  theme,
  children,
  muted,
  bold,
  warn,
  small,
  accent,
}: Content & {
  muted?: boolean;
  bold?: boolean;
  warn?: boolean;
  small?: boolean;
  accent?: boolean;
}) {
  const c = theme.colors;
  const fontSize = size(theme) + (small ? -1 : bold ? 1 : 0);
  return (
    <Text
      selectable
      style={{
        fontFamily: callFont,
        fontWeight: bold ? "600" : "400",
        fontSize,
        letterSpacing: -0.12,
        lineHeight: Math.round(fontSize * 1.46),
        color: warn ? c.statusWarning : accent ? c.accent : muted ? c.foregroundMuted : c.foreground,
      }}
    >
      {children}
    </Text>
  );
}

export function Pair({ theme, label, children }: Content & { label: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View style={{ width: Math.ceil(size(theme) * 3.9) }}>
        <Label theme={theme} muted small bold>
          {label}
        </Label>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 6 }}>{children}</View>
    </View>
  );
}

export function Row({ children, spread }: { children: ReactNode; spread?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        flexWrap: "wrap",
        justifyContent: spread ? "space-between" : "flex-start",
      }}
    >
      {children}
    </View>
  );
}

export function Section({ theme, title, children }: Content & { title?: string }) {
  return (
    <View style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 14, gap: 10 }}>
      {!!title && (
        <Label theme={theme} bold>
          {title}
        </Label>
      )}
      {children}
    </View>
  );
}

type Action = {
  theme: Theme;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  icon?: string;
};
export function Button({
  theme,
  label,
  onPress,
  disabled,
  primary,
  danger,
  selected,
  quiet,
  icon,
}: Action & {
  primary?: boolean;
  danger?: boolean;
  selected?: boolean;
  quiet?: boolean;
}) {
  const c = theme.colors;
  const [focus, setFocus] = useState(false);
  const color = primary
    ? c.accentForeground
    : danger
      ? c.statusDanger
      : selected || quiet
        ? c.accent
        : c.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-pressed={selected}
      accessibilityState={{ disabled: !!disabled, selected }}
      disabled={disabled}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 6,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: primary ? 24 : quiet ? 8 : 18,
        paddingHorizontal: quiet ? 3 : 12,
        paddingVertical: primary ? 11 : 7,
        minHeight: primary ? 46 : 38,
        maxWidth: "100%",
        borderWidth: 1.5,
        borderColor: focus ? c.foreground : selected ? c.accent : "transparent",
        backgroundColor: primary
          ? c.accent
          : pressed
            ? c.border
            : quiet && !selected
              ? "transparent"
              : c.surface2,
        opacity: disabled ? 0.53 : pressed ? 0.78 : 1,
      })}
    >
      {icon && <Icon name={icon} color={color} size={size(theme) + 3} />}
      <Text
        style={{
          flexShrink: 1,
          textAlign: "center",
          fontFamily: callFont,
          fontWeight: "600",
          fontSize: size(theme) + (primary ? 1 : -1),
          color,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

// A list entry is one target, including the text, value and trailing affordance.
export function Entry({
  theme,
  label,
  icon,
  onPress,
  detail,
  expanded,
  disabled,
  value,
  warn,
}: Action & {
  detail?: string;
  expanded?: boolean;
  value?: string;
  warn?: boolean;
}) {
  const c = theme.colors;
  const [focus, setFocus] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={detail}
      accessibilityValue={value ? { text: value } : undefined}
      aria-expanded={expanded}
      accessibilityState={{ expanded, disabled }}
      disabled={disabled}
      onPress={onPress}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingVertical: 9,
        paddingHorizontal: 4,
        minHeight: 48,
        borderWidth: 1.5,
        borderColor: focus ? c.foreground : "transparent",
        backgroundColor: pressed ? c.surface2 : "transparent",
        borderRadius: 9,
        opacity: disabled ? 0.55 : 1,
      })}
    >
      {!!icon && <Icon name={icon} size={size(theme) + 5} color={warn ? c.statusWarning : c.accent} />}
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text
          style={{
            fontFamily: callFont,
            fontSize: size(theme) + 1,
            fontWeight: "500",
            color: warn ? c.statusWarning : c.foreground,
          }}
        >
          {label}
        </Text>
        {!!detail && (
          <Text
            style={{
              fontFamily: callFont,
              fontSize: size(theme) - 1,
              lineHeight: size(theme) + 4,
              color: c.foregroundMuted,
            }}
          >
            {detail}
          </Text>
        )}
      </View>
      {!!value && (
        <Text
          style={{
            maxWidth: "38%",
            fontFamily: callFont,
            fontSize: size(theme) - 1,
            color: c.foregroundMuted,
          }}
        >
          {value}
        </Text>
      )}
      <Icon
        name={expanded === undefined ? "ChevronRight" : expanded ? "ChevronUp" : "ChevronDown"}
        size={17}
        color={c.foregroundMuted}
      />
    </Pressable>
  );
}

export function Fold({
  children,
  ...props
}: Omit<Action, "onPress"> & { children: ReactNode; detail?: string; value?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Entry {...props} expanded={open} onPress={() => setOpen(!open)} />
      {open && <View style={{ gap: 10, paddingBottom: 10 }}>{children}</View>}
    </View>
  );
}

export function Choices<T extends string>({
  theme,
  label,
  items,
  value,
  onChange,
  disabled,
}: {
  theme: Theme;
  label: string;
  items: readonly (readonly [T, string])[];
  value: T;
  onChange: (choice: T) => void;
  disabled?: boolean;
}) {
  const [focus, setFocus] = useState<T>();
  const c = theme.colors;
  return (
    <View
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 3,
        padding: 4,
        backgroundColor: c.surface1,
        borderRadius: 15,
      }}
    >
      {items.map(([id, text]) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityLabel={text}
          aria-pressed={value === id}
          accessibilityState={{ selected: value === id, disabled }}
          disabled={disabled}
          onFocus={() => setFocus(id)}
          onBlur={() => setFocus(undefined)}
          onPress={() => onChange(id)}
          style={({ pressed }) => ({
            flexGrow: 1,
            flexBasis: "auto",
            maxWidth: "100%",
            minHeight: 38,
            paddingVertical: 7,
            paddingHorizontal: 8,
            justifyContent: "center",
            borderRadius: 11,
            borderWidth: 1.5,
            borderColor: focus === id ? c.foreground : "transparent",
            backgroundColor: value === id || pressed ? c.surface2 : "transparent",
            opacity: disabled ? 0.55 : 1,
          })}
        >
          <Text
            style={{
              textAlign: "center",
              fontFamily: callFont,
              fontSize: size(theme) - 1,
              fontWeight: value === id ? "700" : "500",
              color: value === id ? c.accent : c.foregroundMuted,
            }}
          >
            {text}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Field({ theme, ...props }: { theme: Theme } & ComponentProps<typeof TextInput>) {
  const [focus, setFocus] = useState(false);
  const c = theme.colors;
  return (
    <TextInput
      {...props}
      placeholderTextColor={c.foregroundMuted}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      style={{
        minHeight: props.multiline ? 118 : 44,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1.5,
        borderColor: focus ? c.accent : c.border,
        backgroundColor: c.surface1,
        color: c.foreground,
        fontFamily: callFont,
        fontSize: size(theme) + 1,
        lineHeight: size(theme) + 8,
        textAlignVertical: props.multiline ? "top" : "center",
      }}
    />
  );
}
