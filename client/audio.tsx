import { useEffect, useRef, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { setupRpc, voiceStopRpc } from "../shared/contracts";
import { Button, Entry, Label, Pair, Row, size, callFont, type Theme } from "./controls";
import {
  audioDevices,
  inspectBrowser,
  playCue,
  readDevices,
  saveDevices,
  testMic,
  type Devices,
} from "./web";
import { useMedia, voiceClientStore as store } from "./voice-store";

function Level({ theme, name, value }: { theme: Theme; name: string; value: number | null }) {
  return (
    <View style={{ gap: 4, flex: 1, minWidth: 95 }}>
      <Label theme={theme} muted>
        {name} {value === null ? "unavailable" : value + "%"}
      </Label>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value ?? undefined}
        aria-valuetext={value === null ? "Unavailable" : value + "%"}
        style={{ height: 6, borderRadius: 4, overflow: "hidden", backgroundColor: theme.colors.surface2 }}
      >
        <View
          style={{
            width: ((value ?? 0) + "%") as `${number}%`,
            height: 6,
            borderWidth: value ? 1 : 0,
            borderColor: theme.colors.accent,
            backgroundColor: theme.colors.accent,
          }}
        />
      </View>
    </View>
  );
}
export function elapsed(started: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(started)) / 1000));
  return Math.floor(seconds / 60) + "m " + String(seconds % 60).padStart(2, "0") + "s";
}
function Wave({ meterColor, strength }: { meterColor: string; strength: number }) {
  return (
    <>
      {[8, 15, 23, 11, 19, 7].map((peak) => (
        <View
          key={peak}
          style={{
            width: 3,
            borderRadius: 2,
            height: 3 + (peak - 3) * strength,
            backgroundColor: meterColor,
            borderColor: meterColor,
            borderWidth: 1,
          }}
        />
      ))}
    </>
  );
}

export function CallHeader({
  theme,
  started,
  muted,
  compact,
  onDevices,
}: {
  theme: Theme;
  started?: string;
  muted: boolean;
  compact: boolean;
  onDevices?: () => void;
}) {
  const audio = useMedia();
  const stop = useRpc(voiceStopRpc);
  const c = theme.colors;
  const connected = audio?.state === "connected" && !audio.reconnectUntil;
  const speaking = connected && !audio.blocked && (audio.output ?? 0) > 1;
  const status = audio?.reconnectUntil
    ? "Reconnecting"
    : audio?.state === "unavailable"
      ? "Connection status unavailable"
      : !connected
        ? "Connecting"
        : audio.blocked
          ? "Playback blocked"
          : speaking
            ? "Speaking"
            : audio.thinking
              ? "Thinking"
              : muted || audio.deviceLost
                ? "Muted"
                : "Listening";
  const label = audio?.reconnectUntil
    ? status + " · " + Math.max(0, Math.ceil((audio.reconnectUntil - Date.now()) / 1000)) + "s"
    : status;
  // The meter samples every 150 ms. Announce sustained speech changes and urgent
  // transitions, never a pause between words or the seconds of a countdown.
  const [announcement, setAnnouncement] = useState("");
  const announce = connected && !audio.blocked && muted ? "Muted" : status;
  useEffect(() => {
    const delay = ["Speaking", "Listening", "Thinking"].includes(announce) ? 1000 : 0;
    const timer = setTimeout(() => setAnnouncement(announce), delay);
    return () => clearTimeout(timer);
  }, [announce]);
  const channel = speaking ? "Playback" : "Mic";
  const level = !connected ? null : speaking ? audio.output : muted || audio.deviceLost ? 0 : audio.input;
  const meterColor = level === null || (!speaking && muted) ? c.foregroundMuted : c.accent;
  const missing = !connected
    ? "Audio levels unavailable"
    : audio.input === null && audio.output === null
      ? "Audio levels unavailable"
      : audio.input === null
        ? "Mic level unavailable"
        : audio.output === null
          ? "Playback level unavailable"
          : null;
  // One measured peak, displayed across six bars. Silence and unavailable data stay flat.
  const strength = Math.sqrt((level ?? 0) / 100);
  const seconds = started ? Math.max(0, Math.floor((Date.now() - Date.parse(started)) / 1000)) : 0;
  const alert = audio && (audio.blocked || audio.reconnectUntil || audio.outputFallback || audio.deviceLost);
  return (
    <View style={{ borderBottomWidth: 1, borderColor: c.border }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 21,
          minHeight: compact ? 44 : 58,
          gap: 11,
        }}
      >
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={channel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={level ?? undefined}
          aria-valuetext={level === null ? "Unavailable" : level + "%"}
          style={{ flexDirection: "row", alignItems: "center", gap: 2.5 }}
        >
          <Wave meterColor={meterColor} strength={strength} />
        </View>
        <Text
          style={{
            flex: 1,
            fontFamily: callFont,
            color: c.accent,
            fontSize: size(theme) + 0.5,
            fontWeight: "600",
          }}
        >
          {label}
        </Text>
        {started && (
          <Text
            style={{
              color: c.foregroundMuted,
              fontFamily: callFont,
              fontSize: size(theme) - 1,
              fontWeight: "500",
              fontVariant: ["tabular-nums"],
            }}
          >
            {String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}
          </Text>
        )}
      </View>
      <View style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
        <Text accessibilityLiveRegion="polite" style={{ color: c.foreground }}>
          {announcement && "Voice · " + announcement}
        </Text>
      </View>
      {missing && (
        <Text
          style={{
            fontSize: size(theme) - 1,
            color: c.foregroundMuted,
            paddingHorizontal: 21,
            paddingBottom: 6,
          }}
        >
          {missing}
        </Text>
      )}
      {alert && (
        <ScrollView
          style={{ flexGrow: 0, maxHeight: compact ? 100 : 170 }}
          contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 8, gap: 5 }}
        >
          {audio.outputFallback && (
            <Label theme={theme} muted>
              Saved speaker unavailable. Using system output.
            </Label>
          )}
          {audio.deviceLost && (
            <Label theme={theme} warn>
              Microphone removed. Choose another device, then unmute.
            </Label>
          )}
          <Row>
            {!!audio.reconnectUntil && (
              <Button
                theme={theme}
                label="Cancel recovery"
                onPress={() => void store.stopActive(stop, { interrupted: true })}
              />
            )}
            {audio.blocked && (
              <Button theme={theme} primary label="Resume audio" onPress={() => store.resumeAudio()} />
            )}
            {audio.deviceLost && onDevices && (
              <Button theme={theme} label="Choose microphone" onPress={onDevices} />
            )}
          </Row>
        </ScrollView>
      )}
    </View>
  );
}

export function AudioOptions({ theme, visible }: { theme: Theme; visible: boolean }) {
  const audio = useMedia(visible);
  const [devices, setDevices] = useState(false);
  if (!audio) return null;
  const connected = audio.state === "connected" && !audio.reconnectUntil;
  return (
    <View style={{ gap: 8 }}>
      <Entry
        theme={theme}
        label="Devices"
        icon="Headphones"
        value={audio.state}
        expanded={devices || audio.deviceLost}
        disabled={audio.deviceLost}
        onPress={() => setDevices(!devices)}
      />
      <Row>
        <Level name="Mic" theme={theme} value={connected ? audio.input : null} />
        <Level name="Output" theme={theme} value={connected ? audio.output : null} />
      </Row>
      {(devices || audio.deviceLost) && (
        <DevicePanel theme={theme} live lost={audio.deviceLost} fallback={audio.outputFallback} />
      )}
    </View>
  );
}
export function Setup({ theme }: { theme: Theme }) {
  const check = useRpc(setupRpc);
  const [results, setResults] = useState<[string, string][]>([]);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const [local, remote] = await Promise.allSettled([
      inspectBrowser(),
      Promise.resolve().then(() => check({})),
    ]);
    const rows: [string, string][] = [
      ["Device", local.status === "fulfilled" ? local.value : "Device check unavailable."],
    ];
    if (remote.status === "fulfilled") {
      const host = remote.value;
      if (host.transport === "live-api") {
        rows.push(
          ["Voice API", "Public GPT-Live API configured on the daemon. No Codex sign-in needed."],
          ["Paseo", host.paseo ? "Paseo CLI found." : "Add Paseo CLI to the daemon PATH."],
        );
      } else {
        rows.push(
          ["Codex", host.codex ? "Codex CLI found." : "Add Codex to the daemon PATH."],
          ["Paseo", host.paseo ? "Paseo CLI found." : "Add Paseo CLI to the daemon PATH."],
          [
            "Login",
            host.login === "present"
              ? "Sign-in found. Voice access untested."
              : host.login === "expired"
                ? "Expired login. Reauthenticate with Codex."
                : "Sign in to ChatGPT through Codex on this host.",
          ],
        );
      }
    } else {
      rows.push(["Host", "Setup check unavailable. Confirm the daemon is connected."]);
    }
    setResults(rows);
    setBusy(false);
  };
  return (
    <View style={{ gap: 10 }}>
      <Row spread>
        <Label theme={theme} bold>
          Setup
        </Label>
        <Button
          theme={theme}
          disabled={busy}
          label={busy ? "Checking…" : "Check setup"}
          onPress={() => void run()}
        />
      </Row>
      {!results.length && (
        <Label theme={theme} muted>
          Check this device and your sign-in without opening a call.
        </Label>
      )}
      <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
        {results.map(([label, msg]) => (
          <Pair theme={theme} key={label} label={label}>
            <Label theme={theme} small>
              {msg}
            </Label>
          </Pair>
        ))}
      </View>
    </View>
  );
}
export function DevicePanel({
  theme,
  live = false,
  lost = false,
  fallback = false,
}: {
  theme: Theme;
  live?: boolean;
  lost?: boolean;
  fallback?: boolean;
}) {
  const [list, setList] = useState<Awaited<ReturnType<typeof audioDevices>>>();
  const [prefs, setPrefs] = useState(readDevices);
  const [message, setMessage] = useState("");
  const [level, setLevel] = useState<number | null>(null);
  const testing = useRef<AbortController | null>(null);
  useEffect(() => {
    void audioDevices().then(setList);
    return () => testing.current?.abort();
  }, []);
  const change = async (patch: Partial<Devices>) => {
    try {
      testing.current?.abort();
      if (live) await store.changeDevice(patch);
      const next = { ...prefs, ...patch };
      saveDevices(next);
      setPrefs(next);
      setMessage(live ? "Updated this call." : "Saved for new calls on this device.");
    } catch {
      setMessage("Device unavailable. Choose system default and try again.");
    }
  };
  const test = async () => {
    testing.current?.abort();
    const controller = new AbortController();
    testing.current = controller;
    setMessage("Testing input locally for four seconds.");
    try {
      await testMic(prefs.mic, controller.signal, (v) => {
        setLevel(v);
        if (v === null) setMessage("Test finished or meter unavailable.");
      });
      setList(await audioDevices());
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Input unavailable.");
    }
  };
  return (
    <View style={{ gap: 6 }}>
      {list && (
        <>
          <SettingsSelect
            label="Microphone"
            value={prefs.mic}
            options={list.inputs}
            onValueChange={(mic) => void change({ mic })}
          />
          {list.sink ? (
            <SettingsSelect
              label="Speaker"
              value={fallback ? "" : prefs.speaker}
              options={list.outputs}
              onValueChange={(speaker) => void change({ speaker })}
            />
          ) : (
            <Label theme={theme} muted>
              Speaker selection unavailable. Using system output.
            </Label>
          )}
        </>
      )}
      {!live && (
        <>
          <SettingsSwitch
            label="Call start cue"
            value={prefs.cues}
            onValueChange={(cues) => void change({ cues })}
          />
          <SettingsSwitch
            label="Concise voice updates"
            hint="Start calls with shorter spoken updates."
            value={prefs.quiet}
            onValueChange={(quiet) => void change({ quiet })}
          />
        </>
      )}
      <View style={{ gap: 8, paddingVertical: 6 }}>
        <Row>
          {lost && (
            <Button theme={theme} label="Retry default microphone" onPress={() => void change({ mic: "" })} />
          )}
          {!live && <Button theme={theme} label="Test mic" icon="Mic" onPress={() => void test()} />}
          <Button
            theme={theme}
            label="Test playback"
            icon="Volume2"
            onPress={() =>
              void playCue(fallback ? "" : prefs.speaker).catch(() =>
                setMessage("Playback unavailable. Check your selected output."),
              )
            }
          />
        </Row>
        {level !== null && <Level name="Input" theme={theme} value={level} />}
        {!!message && (
          <Label theme={theme} muted>
            {message}
          </Label>
        )}
      </View>
    </View>
  );
}
