import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { setupRpc, voiceStopRpc } from "../shared/contracts";
import { Button, Label, Row, type Theme } from "./controls";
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
        accessibilityValue={value === null ? { text: "Unavailable" } : { min: 0, max: 100, now: value }}
        style={{ height: 6, borderRadius: 4, overflow: "hidden", backgroundColor: theme.colors.surface2 }}
      >
        <View
          style={{
            width: ((value ?? 0) + "%") as `${number}%`,
            height: 6,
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
export function LiveAudio({
  theme,
  started,
  muted,
  children,
}: {
  children: ReactNode;
  theme: Theme;
  started: string;
  muted: boolean;
}) {
  const audio = useMedia();
  const stop = useRpc(voiceStopRpc);
  const [devices, setDevices] = useState(false);
  if (!audio)
    return (
      <Label theme={theme} muted>
        Connecting audio…
      </Label>
    );
  const label = audio.reconnectUntil
    ? "Reconnecting · " + Math.max(0, Math.ceil((audio.reconnectUntil - Date.now()) / 1000)) + "s"
    : audio.state !== "connected"
      ? "Connecting"
      : audio.blocked
        ? "Playback blocked"
        : (audio.output ?? 0) > 1
          ? "Speaking"
          : audio.thinking
            ? "Thinking"
            : muted
              ? "Muted"
              : "Listening";
  return (
    <View style={{ gap: 8 }}>
      <Row>
        <View
          style={{
            width: 9,
            height: 9,
            borderRadius: 6,
            backgroundColor:
              audio.state === "connected" ? theme.colors.statusSuccess : theme.colors.statusWarning,
          }}
        />
        <Label theme={theme} bold>
          {label} · {elapsed(started)}
        </Label>
        <Label theme={theme} muted>
          {audio.state}
        </Label>
      </Row>
      <Row>
        <Level name="Mic" theme={theme} value={audio.input} />
        <Level name="Output" theme={theme} value={audio.output} />
      </Row>
      {audio.outputFallback && (
        <Label theme={theme} warn>
          Saved speaker unavailable. Using system output.
        </Label>
      )}
      {audio.deviceLost && (
        <Label theme={theme} warn>
          Microphone removed. Choose another device, then unmute.
        </Label>
      )}
      <Row>
        {audio.reconnectUntil && (
          <Button
            theme={theme}
            label="Cancel recovery"
            onPress={() => void store.stopActive(stop, { syncContext: false })}
          />
        )}
        {audio.blocked && (
          <Button theme={theme} primary label="Resume audio" onPress={() => store.resumeAudio()} />
        )}
        <Button theme={theme} label="Devices" selected={devices} onPress={() => setDevices(!devices)} />
        {children}
      </Row>
      {(devices || audio.deviceLost) && (
        <DevicePanel theme={theme} live lost={audio.deviceLost} fallback={audio.outputFallback} />
      )}
    </View>
  );
}
export function Setup({ theme }: { theme: Theme }) {
  const check = useRpc(setupRpc);
  const [results, setResults] = useState<string[]>([]);
  const run = async () => {
    try {
      const [local, host] = await Promise.all([inspectBrowser(), check({})]);
      setResults([
        local,
        host.codex ? "Codex CLI found." : "Add Codex to the daemon PATH.",
        host.paseo ? "Paseo CLI found." : "Add Paseo CLI to the daemon PATH.",
        host.login === "present"
          ? "Sign-in found. Voice access untested."
          : host.login === "expired"
            ? "Expired login. Reauthenticate with Codex."
            : "Sign in to ChatGPT through Codex on this host.",
      ]);
    } catch {
      setResults(["Setup check unavailable. Confirm the daemon is connected."]);
    }
  };
  return (
    <View style={{ gap: 9, padding: 12 }}>
      <Label theme={theme}>Checks local capabilities without opening a call.</Label>
      <Button theme={theme} label="Check setup" onPress={() => void run()} />
      {results.map((msg) => (
        <Label theme={theme} key={msg}>
          {msg}
        </Label>
      ))}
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
            label="Quiet compact panel"
            hint="Start with the call summary and fewer updates."
            value={prefs.quiet}
            onValueChange={(quiet) => void change({ quiet })}
          />
        </>
      )}
      <View style={{ gap: 8, padding: 10 }}>
        <Row>
          {lost && (
            <Button theme={theme} label="Retry default microphone" onPress={() => void change({ mic: "" })} />
          )}
          {!live && <Button theme={theme} label="Test mic" onPress={() => void test()} />}
          <Button
            theme={theme}
            label="Test playback"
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
