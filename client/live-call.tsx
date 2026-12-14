import { memo, useLayoutEffect, useRef, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Text, View, type ScrollView as ScrollRef } from "react-native";
import { voiceStopRpc, type VoiceSessionSnapshot } from "../shared/contracts";
import { Button, Control, size, callFont, type Theme } from "./controls";
import { voiceClientStore as store } from "./voice-store";

type Layout = { theme: Theme; compact: boolean };
type Action = "Mute" | "Unmute" | "Interrupt" | "Hang up";

function CallButton({ theme, compact, action, onPress }: Layout & { action: Action; onPress: () => void }) {
  const c = theme.colors;
  const hang = action === "Hang up",
    muted = action === "Unmute";
  const diameter = compact ? 44 : 54;
  const icon = compact ? 20 : 23;
  return (
    <Control
      theme={theme}
      accessibilityLabel={action === "Interrupt" ? "Interrupt speech" : action}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        minWidth: 0,
        maxWidth: 185,
        gap: compact ? 5 : 8,
        alignItems: "center",
        opacity: pressed ? 0.65 : 1,
        padding: 2,
      })}
    >
      {(ring) => (
        <>
          <View
            style={{
              ...ring,
              width: diameter,
              height: diameter,
              borderRadius: diameter / 2,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: hang ? c.statusDanger : muted ? c.accent : c.surface1,
            }}
          >
            {!hang && !muted && (
              <View
                style={{
                  position: "absolute",
                  width: diameter,
                  height: diameter,
                  borderRadius: diameter / 2,
                  backgroundColor: c.accent,
                  opacity: 0.11,
                }}
              />
            )}
            {hang ? (
              <View style={{ transform: [{ rotate: "135deg" }] }}>
                <Icon name="Phone" size={icon} color={c.surface0} />
              </View>
            ) : action === "Interrupt" ? (
              <View
                style={{
                  backgroundColor: c.accent,
                  borderWidth: 1,
                  borderColor: c.accent,
                  width: icon * 0.57,
                  height: icon * 0.57,
                  borderRadius: 3,
                }}
              />
            ) : (
              <Icon
                name={muted ? "MicOff" : "Mic"}
                size={icon}
                color={muted ? c.accentForeground : c.accent}
              />
            )}
          </View>
          <Text
            style={{
              color: c.foreground,
              fontWeight: "600",
              fontFamily: callFont,
              fontSize: size(theme) - 1,
              lineHeight: size(theme) + 2,
              textAlign: "center",
            }}
          >
            {action}
          </Text>
        </>
      )}
    </Control>
  );
}

export const CallControls = memo(function CallControls({
  theme,
  compact,
  muted,
}: Layout & { muted: boolean }) {
  const stop = useRpc(voiceStopRpc);
  return (
    <View
      style={{
        flexDirection: "row",
        justifyContent: "center",
        gap: 4,
        paddingHorizontal: compact ? 13 : 17,
        paddingVertical: compact ? 8 : 15,
        borderTopWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <CallButton
        theme={theme}
        compact={compact}
        action={muted ? "Unmute" : "Mute"}
        onPress={() => store.toggleMute()}
      />
      <CallButton
        theme={theme}
        compact={compact}
        action="Interrupt"
        onPress={() => store.interruptSpeech()}
      />
      <CallButton
        theme={theme}
        compact={compact}
        action="Hang up"
        onPress={() => void store.stopActive(stop)}
      />
    </View>
  );
});

export const Line = memo(function Line({
  theme,
  compact,
  narrow,
  large,
  role,
  text,
  interim,
  delegated,
}: Layout & {
  narrow: boolean;
  large: boolean;
  role: "user" | "assistant";
  text: string;
  interim?: boolean;
  delegated?: boolean;
}) {
  const c = theme.colors,
    user = role === "user";
  const base = size(theme);
  const fontSize = base + (large ? 7 : compact ? 1.36 : 2);
  const lineHeight = Math.round(fontSize * 1.49);
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: narrow ? 7 : 12 }}>
      <Text
        style={{
          color: user ? c.foregroundMuted : c.accent,
          fontWeight: "600",
          fontFamily: callFont,
          fontSize: base - 0.5,
          width: Math.ceil(base * 2.9),
          lineHeight: Math.round(base * 1.48),
          letterSpacing: -0.1,
        }}
      >
        {user ? "You" : "Voice"}
      </Text>
      <Text
        selectable
        style={{
          flex: 1,
          minWidth: 0,
          fontFamily: callFont,
          fontSize,
          lineHeight,
          letterSpacing: -0.014 * fontSize,
          fontWeight: interim ? "500" : "400",
          color: c.foreground,
          opacity: user && !interim ? 0.84 : 1,
        }}
      >
        {text}
        {user && delegated && (
          <Text style={{ color: c.accent, fontSize: base - 1 }}> {" · Sent to Paseo"}</Text>
        )}
        {interim && (
          <View
            accessibilityElementsHidden
            style={{
              width: 3,
              height: fontSize * 0.9,
              borderRadius: 2,
              marginLeft: 3,
              borderColor: c.accent,
              borderWidth: 1,
              backgroundColor: c.accent,
            }}
          />
        )}
      </Text>
    </View>
  );
});

type Captions = Pick<VoiceSessionSnapshot, "recentTranscript" | "liveCaptionRole" | "liveCaptionText">;
export function Transcript({
  session,
  theme,
  compact,
  narrow,
  large,
}: Layout & { session: Captions; narrow: boolean; large: boolean }) {
  const scroll = useRef<ScrollRef>(null);
  const spacing = compact ? 15 : 22;
  // Snapshots only contain the latest 20 turns. Hold the visible page while reading
  // so an incoming final caption cannot evict the row under the reader.
  const [paused, setPaused] = useState<Captions>();
  const { recentTranscript, liveCaptionRole, liveCaptionText } = paused ?? session;
  // Scroll before the next paint, even if the rolling page keeps its height.
  useLayoutEffect(() => {
    if (!paused) scroll.current?.scrollToEnd({ animated: false });
  }, [paused, recentTranscript.at(-1)?.id, liveCaptionText]);
  const follow = () => {
    if (!paused) scroll.current?.scrollToEnd({ animated: false });
  };
  return (
    <>
      <ScrollView
        ref={scroll}
        accessibilityLabel="Live transcript"
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{
          gap: recentTranscript.length && liveCaptionText ? spacing : 0,
          paddingTop: compact ? 15 : 22,
          paddingBottom: compact ? 13 : 19,
          paddingHorizontal: narrow ? 15 : 20,
          width: "100%",
          maxWidth: 760,
          alignSelf: "center",
        }}
        scrollEventThrottle={50}
        onScroll={({ nativeEvent: { contentOffset, layoutMeasurement, contentSize } }) => {
          if (!layoutMeasurement.height) return;
          const atEnd = contentSize.height - contentOffset.y - layoutMeasurement.height < 32;
          if (!atEnd && !paused) setPaused({ recentTranscript, liveCaptionRole, liveCaptionText });
          if (atEnd && paused) setPaused(undefined);
        }}
        onContentSizeChange={follow}
        onLayout={follow}
      >
        {!recentTranscript.length && !liveCaptionText && (
          <Text style={{ fontSize: size(theme) + 1, color: theme.colors.foregroundMuted }}>
            Your conversation will appear here.
          </Text>
        )}
        <View accessibilityLiveRegion="polite" style={{ gap: spacing }}>
          {recentTranscript.map(({ id, role, text, delegated }) => (
            <Line
              key={id}
              theme={theme}
              compact={compact}
              narrow={narrow}
              large={large}
              role={role}
              delegated={delegated}
              text={text}
            />
          ))}
        </View>
        {!!liveCaptionText && liveCaptionRole && (
          <Line
            theme={theme}
            compact={compact}
            narrow={narrow}
            large={large}
            role={liveCaptionRole}
            text={liveCaptionText}
            interim
          />
        )}
      </ScrollView>
      {paused && (
        <View style={{ alignItems: "center", paddingBottom: 6 }}>
          <Button theme={theme} label="Jump to live" onPress={() => setPaused(undefined)} />
        </View>
      )}
    </>
  );
}
