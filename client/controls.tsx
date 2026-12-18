import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, Text, View, type PressableProps, type ViewStyle } from "react-native";
import { useId, useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react";
import { showFocusRing } from "./web";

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

type ControlProps = Omit<
  PressableProps,
  | "children"
  | "accessibilityRole"
  | "onPointerDown"
  | "onKeyDown"
  | "onBlur"
  | "onFocus"
  | "onHoverIn"
  | "onHoverOut"
>;

// A click and a keystroke on the same target need to change the ring even
// when focus doesn't move. Round controls keep their full press target.
export function Control({
  theme,
  children,
  style,
  disabled,
  accessibilityHint,
  onPreview,
  ...props
}: ControlProps & {
  theme: Theme;
  children: ReactNode | ((ring: ViewStyle | undefined) => ReactNode);
  onPreview?: (active: boolean) => void;
}) {
  const [keyboard, setKeyboard] = useState<boolean>();
  const description = useId();
  // Disabling a pending action can move focus without delivering onBlur.
  useLayoutEffect(() => {
    if (disabled) setKeyboard(undefined);
  }, [disabled]);
  const inner = typeof children === "function";
  const ring: ViewStyle | undefined =
    keyboard && !disabled
      ? {
          outlineColor: theme.colors.accent,
          outlineWidth: 2,
          outlineOffset: inner ? 3 : 1,
          outlineStyle: "solid",
        }
      : undefined;
  const describe = Platform.OS === "web" && !!accessibilityHint;
  return (
    <Pressable
      {...props}
      accessibilityRole="button"
      accessibilityHint={accessibilityHint}
      {...(describe ? { "aria-describedby": description } : {})}
      disabled={disabled}
      {...(Platform.OS === "web"
        ? {
            onPointerDown: () => setKeyboard(false),
            // Tab is handled by onFocus. Shortcuts belong to the host.
            onKeyDown: (event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
              if (
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                (event.key === "Enter" || event.key === " ")
              )
                setKeyboard(true);
            },
          }
        : {})}
      onFocus={(event) => {
        const visible = showFocusRing(event.currentTarget);
        setKeyboard(visible);
        if (visible) onPreview?.(true);
      }}
      onBlur={() => {
        setKeyboard(undefined);
        onPreview?.(false);
      }}
      onHoverIn={() => onPreview?.(true)}
      onHoverOut={() => onPreview?.(false)}
      style={(state) => [
        typeof style === "function" ? style(state) : style,
        // Chromium can still paint its automatic outline at zero width.
        keyboard === false || (ring && inner) ? { outlineStyle: "solid", outlineWidth: 0 } : ring,
      ]}
    >
      {inner ? children(ring) : children}
      {describe && (
        <Text nativeID={description} style={{ display: "none" }}>
          {accessibilityHint}
        </Text>
      )}
    </Pressable>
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
  const color = primary
    ? c.accentForeground
    : danger
      ? c.statusDanger
      : selected || quiet
        ? c.accent
        : c.foreground;
  return (
    <Control
      theme={theme}
      accessibilityLabel={label}
      aria-pressed={selected}
      accessibilityState={{ disabled: !!disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 6,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: primary ? 24 : quiet ? 8 : 18,
        paddingHorizontal: (quiet ? 4 : 13) - (selected ? 1 : 0),
        paddingVertical: (primary ? 12 : 8) - (selected ? 1 : 0),
        minHeight: primary ? 46 : 38,
        maxWidth: "100%",
        borderWidth: selected ? 1 : 0,
        borderColor: c.accent,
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
    </Control>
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
  return (
    <Control
      theme={theme}
      accessibilityLabel={label}
      accessibilityHint={detail}
      accessibilityValue={value ? { text: value } : undefined}
      aria-expanded={expanded}
      accessibilityState={{ expanded, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingVertical: 10,
        paddingHorizontal: 5,
        minHeight: 48,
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
    </Control>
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

// Keep hints in the layout so a narrow panel never clips a floating tooltip.
// The same details can be opened by touch without changing the selected value.
export function ChoiceHint({ theme, label, children, help }: Content & { label: string; help?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ flex: 1 }}>
          <Label theme={theme} muted small>
            {children}
          </Label>
        </View>
        {help && (
          <Control
            theme={theme}
            accessibilityLabel={label}
            aria-expanded={open}
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            style={({ pressed }) => ({
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: open || pressed ? theme.colors.surface2 : "transparent",
            })}
          >
            <Icon name={open ? "ChevronUp" : "Info"} color={theme.colors.accent} size={size(theme) + 4} />
          </Control>
        )}
      </View>
      {open && <View style={{ gap: 10, paddingVertical: 6 }}>{help}</View>}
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
  help,
  helpLabel,
}: {
  theme: Theme;
  label: string;
  items: readonly (readonly [T, string, string?])[];
  value: T;
  onChange: (choice: T) => void;
  disabled?: boolean;
  help?: ReactNode;
  helpLabel?: string;
}) {
  const [preview, setPreview] = useState<T>();
  useLayoutEffect(() => {
    if (disabled) setPreview(undefined);
  }, [disabled]);
  const hint = items.find(([id]) => id === (preview ?? value));
  const c = theme.colors;
  return (
    <View style={{ gap: 6 }}>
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
        {items.map(([id, text, tip]) => (
          <Control
            theme={theme}
            key={id}
            accessibilityLabel={text}
            accessibilityHint={tip}
            aria-pressed={value === id}
            accessibilityState={{ selected: value === id, disabled }}
            disabled={disabled}
            onPreview={(active) => setPreview((old) => (active ? id : old === id ? undefined : old))}
            onPress={() => {
              setPreview(undefined);
              onChange(id);
            }}
            style={({ pressed }) => ({
              flexGrow: 1,
              flexBasis: "auto",
              maxWidth: "100%",
              minHeight: 38,
              paddingVertical: 8,
              paddingHorizontal: 9,
              justifyContent: "center",
              borderRadius: 11,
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
          </Control>
        ))}
      </View>
      {!!hint?.[2] && (
        <ChoiceHint theme={theme} help={help} label={helpLabel ?? label + " help"}>
          {preview && preview !== value ? hint[1] + " · " : ""}
          {hint[2]}
        </ChoiceHint>
      )}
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
