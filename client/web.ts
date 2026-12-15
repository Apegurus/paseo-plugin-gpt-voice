import { Platform } from "react-native";
import { createPlaybackGate } from "./playback-gate";

// Keep native focus visible. On web let the browser decide which interactions
// need a ring, including keyboard navigation and user accessibility settings.
export function showFocusRing(target: unknown) {
  if (Platform.OS !== "web") return true;
  try {
    return (target as { matches(selector: string): boolean }).matches(":focus-visible");
  } catch {
    return true;
  }
}

interface BrowserAudioTrack {
  kind?: string;
  enabled: boolean;
  stop(): void;
  onended: (() => void) | null;
}

interface BrowserMediaStream {
  getTracks(): BrowserAudioTrack[];
  getAudioTracks(): BrowserAudioTrack[];
}

interface BrowserDescription {
  type: "offer" | "answer";
  sdp?: string;
}

interface BrowserDataChannel {
  readyState: string;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

interface BrowserPeerConnection {
  connectionState: string;
  iceGatheringState: string;
  localDescription: BrowserDescription | null;
  ontrack: ((event: { streams: BrowserMediaStream[]; track: BrowserAudioTrack }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  addTrack(track: BrowserAudioTrack, stream: BrowserMediaStream): Sender;
  createDataChannel(name: string): BrowserDataChannel;
  createOffer(): Promise<BrowserDescription>;
  setLocalDescription(desc: BrowserDescription): Promise<void>;
  setRemoteDescription(desc: BrowserDescription): Promise<void>;
  addEventListener(name: string, cb: () => void): void;
  removeEventListener(name: string, cb: () => void): void;
  close(): void;
}

interface BrowserAudioElement {
  paused: boolean;
  setSinkId?(device: string): Promise<void>;
  autoplay: boolean;
  muted: boolean;
  srcObject: BrowserMediaStream | null;
  play(): Promise<void>;
  pause(): void;
}

interface Sender {
  replaceTrack(track: BrowserAudioTrack): Promise<void>;
}
interface AudioIO {
  currentTime: number;
  destination: unknown;
  state: string;
  close(): Promise<void>;
  resume(): Promise<void>;
  setSinkId?(id: string): Promise<void>;
  createAnalyser(): { fftSize: number; getByteTimeDomainData(input: Uint8Array): void };
  createMediaStreamSource(stream: BrowserMediaStream): { connect(dest: unknown): void; disconnect(): void };
  createOscillator(): {
    connect(dest: unknown): void;
    frequency: { value: number };
    start(): void;
    stop(time: number): void;
    onended?: () => void;
  };
  createGain(): {
    connect(dest: unknown): void;
    gain: { value: number; exponentialRampToValueAtTime(value: number, time: number): void };
  };
}
interface Events {
  addEventListener(key: string, f: () => void): void;
  removeEventListener(key: string, f: () => void): void;
}
const browser = globalThis as unknown as {
  window: Events;
  document: Events;
  isSecureContext: boolean;
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  HTMLMediaElement: { prototype: BrowserAudioElement };
  navigator: {
    permissions?: { query(input: { name: string }): Promise<{ state: string }> };
    clipboard: { writeText(value: string): Promise<void> };
    mediaDevices: {
      getUserMedia(constraints: unknown): Promise<BrowserMediaStream>;
      enumerateDevices(): Promise<{ label: string; kind: string; deviceId: string }[]>;
    };
  };
  AudioContext: new () => AudioIO;
  Audio: new () => BrowserAudioElement;
  RTCPeerConnection: new () => BrowserPeerConnection;
  MediaStream: new (tracks: BrowserAudioTrack[]) => BrowserMediaStream;
};
export interface Devices {
  mic: string;
  speaker: string;
  cues: boolean;
  quiet: boolean;
}
export interface MediaStatus {
  input: number | null;
  output: number | null;
  state: string;
  blocked: boolean;
  reconnectUntil?: number;
  thinking: boolean;
  deviceLost: boolean;
  outputFallback?: boolean;
}
export interface WebVoicePeer {
  readonly offerSdp: string;
  acceptAnswer(sdp: string): Promise<void>;
  setMuted(muted: boolean): void;
  suspend(until: number): void;
  isMuted(): boolean;
  interruptSpeech(): void;
  resume(): Promise<void>;
  changeDevice(patch: Partial<Devices>): Promise<void>;
  close(): void;
}
const key = "gpt-voice.devices.v1";
export function readDevices(): Devices {
  let prefs: Partial<Devices> = {};
  if (Platform.OS === "web")
    try {
      prefs = JSON.parse(browser.localStorage.getItem(key) ?? "{}") ?? {};
    } catch {}
  return {
    mic: typeof prefs.mic === "string" ? prefs.mic : "",
    speaker: typeof prefs.speaker === "string" ? prefs.speaker : "",
    cues: prefs.cues === true,
    quiet: prefs.quiet === true,
  };
}
export function saveDevices(prefs: Devices) {
  if (Platform.OS === "web")
    try {
      browser.localStorage.setItem(key, JSON.stringify(prefs));
    } catch {}
}
export function isWebVoiceSupported() {
  return (
    Platform.OS === "web" &&
    browser.isSecureContext !== false &&
    !!browser.navigator?.mediaDevices?.getUserMedia &&
    typeof browser.RTCPeerConnection === "function" &&
    typeof browser.MediaStream === "function" &&
    typeof browser.Audio === "function"
  );
}
// Peak microphone level, out of 100, that counts as someone speaking, and how
// long that lasts so the gaps between words do not read as silence.
export const SPEECH_LEVEL = 10;
export const SPEECH_HOLD_MS = 600;
// Whether the person is talking. The voice service can declare a turn over
// while they keep going, and it can split one sentence in two. Speech heard
// at the microphone therefore counts on its own, whatever the service says.
export function isTalking(input: {
  muted: boolean;
  service: boolean | undefined;
  level: number | null;
  heardAt: number;
  now: number;
}) {
  if (input.muted) return false;
  if (input.service) return true;
  if (input.level === null) return input.service ?? null;
  if (input.now - input.heardAt < SPEECH_HOLD_MS) return true;
  // Some peers don't send speech events. A quiet, running analyser can
  // establish silence without a first utterance.
  return input.service === undefined ? input.level > 1 : false;
}
export async function inspectBrowser() {
  if (Platform.OS !== "web") return "Use Paseo desktop or secure web.";
  if (!browser.isSecureContext) return "Open Paseo over HTTPS or localhost.";
  if (!isWebVoiceSupported()) return "This browser lacks WebRTC or media capture.";
  const permission = await browser.navigator.permissions?.query({ name: "microphone" }).catch(() => null);
  if (permission?.state === "denied") return "Allow microphone access in browser settings.";
  const list = await browser.navigator.mediaDevices.enumerateDevices?.().catch(() => null);
  if (list && !list.some((d) => d.kind === "audioinput"))
    return "No visible microphone. Connect a device and check access.";
  return permission?.state === "granted"
    ? "Microphone allowed. Test the input to verify capture."
    : "Microphone permission untested. Use Test mic to request it.";
}
export async function audioDevices() {
  if (Platform.OS !== "web") return { inputs: [], outputs: [], sink: false };
  const list = (await browser.navigator?.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? [];
  const choices = (kind: string) => [
    { label: "System default", value: "" },
    ...list
      .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default")
      .map((d, i) => ({ label: d.label || "Device " + (i + 1), value: d.deviceId })),
  ];
  return {
    inputs: choices("audioinput"),
    outputs: choices("audiooutput"),
    sink: typeof browser.HTMLMediaElement?.prototype.setSinkId === "function",
  };
}
export async function copyText(text: string) {
  if (Platform.OS !== "web") throw Error("Copy manually.");
  await browser.navigator.clipboard.writeText(text);
}
export function onPageExit(close: () => void) {
  if (Platform.OS !== "web" || typeof browser.window === "undefined") return () => {};
  browser.window.addEventListener("pagehide", close);
  return () => browser.window.removeEventListener("pagehide", close);
}
export function onConnectionChange(suspend: () => void, resume: () => void) {
  if (Platform.OS !== "web" || typeof browser.window === "undefined") return () => {};
  browser.window.addEventListener("offline", suspend);
  browser.window.addEventListener("online", resume);
  browser.document.addEventListener("freeze", suspend);
  browser.document.addEventListener("resume", resume);
  return () => {
    browser.window.removeEventListener("offline", suspend);
    browser.window.removeEventListener("online", resume);
    browser.document.removeEventListener("freeze", suspend);
    browser.document.removeEventListener("resume", resume);
  };
}
async function capture(mic: string) {
  try {
    return await browser.navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        ...(mic ? { deviceId: { exact: mic } } : {}),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    const code = err instanceof Error ? err.name : "";
    if (code === "NotAllowedError") throw new Error("Allow microphone access in your browser and retry.");
    if (code === "NotFoundError" || code === "OverconstrainedError")
      throw new Error("Microphone missing. Choose another device or system default.");
    throw new Error("Microphone unavailable. Check whether another application is using it.");
  }
}
const release = (stream?: BrowserMediaStream) =>
  stream?.getTracks().forEach((t) => {
    t.onended = null;
    t.stop();
  });
function meter(stream: BrowserMediaStream) {
  if (typeof browser.AudioContext !== "function") return;
  let ctx: AudioIO | undefined;
  try {
    ctx = new browser.AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const node = ctx.createMediaStreamSource(stream);
    node.connect(analyser);
    const values = new Uint8Array(analyser.fftSize);
    const source = ctx;
    return {
      level() {
        if (source.state !== "running") return null;
        analyser.getByteTimeDomainData(values);
        let peak = 0;
        for (const sample of values) peak = Math.max(peak, Math.abs(sample - 128));
        return Math.round((100 * peak) / 128);
      },
      resume() {
        void source.resume().catch(() => {});
      },
      close() {
        node.disconnect();
        void source.close().catch(() => {});
      },
    };
  } catch {
    void ctx?.close().catch(() => {});
    return;
  }
}

export async function testMic(mic: string, signal: AbortSignal, level: (value: number | null) => void) {
  if (!isWebVoiceSupported()) throw Error("Test on desktop or web.");
  const audio = await capture(mic);
  if (signal.aborted) {
    release(audio);
    return;
  }
  const input = meter(audio);
  input?.resume();
  const timer = setInterval(() => level(input?.level() ?? null), 120);
  const stop = () => {
    clearInterval(timer);
    clearTimeout(max);
    input?.close();
    release(audio);
    signal.removeEventListener("abort", stop);
    level(null);
  };
  const max = setTimeout(stop, 4000);
  signal.addEventListener("abort", stop, { once: true });
}

export async function playCue(speaker = readDevices().speaker) {
  if (Platform.OS !== "web") return;
  const ctx = new browser.AudioContext();
  try {
    if (speaker) {
      if (!ctx.setSinkId) throw new Error("This browser cannot test the selected speaker.");
      await ctx.setSinkId(speaker);
    }
    await ctx.resume();
    const tone = ctx.createOscillator(),
      gain = ctx.createGain();
    tone.connect(gain);
    gain.connect(ctx.destination);
    tone.frequency.value = 590;
    gain.gain.value = 0.07;
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
    tone.start();
    tone.stop(ctx.currentTime + 0.25);
    await new Promise<void>((resolve) => {
      tone.onended = () => resolve();
    });
  } finally {
    await ctx.close();
  }
}

export async function createWebVoicePeer(options: {
  signal: AbortSignal;
  onFailure(message: string): void;
  initialMuted?: boolean;
  onMedia?(status: MediaStatus): void;
  onSpeech?(speaking: boolean | null): void;
}): Promise<WebVoicePeer> {
  if (!isWebVoiceSupported())
    throw new Error("Use Paseo desktop or an HTTPS browser with WebRTC and microphone support.");
  const { signal, onFailure } = options;
  const prefs = readDevices();
  const peer = new browser.RTCPeerConnection(),
    audio = new browser.Audio();
  audio.autoplay = true;
  const channel = peer.createDataChannel("oai-events");
  let stream: BrowserMediaStream | undefined, remote: BrowserMediaStream | undefined;
  let input: ReturnType<typeof meter>, output: ReturnType<typeof meter>, sender: Sender | undefined;
  let closed = false,
    muted = !!options.initialMuted,
    blocked = false,
    playbackReady = false,
    lost = false,
    outputFallback = false,
    thinking = false;
  let suspended = 0,
    disconnected = 0,
    changing = false;
  let inputSpeech: boolean | undefined,
    measuredInput: number | null = null,
    outputSpeech: boolean | null = null,
    heardAt = 0,
    combined: boolean | null | undefined;
  function reportSpeech() {
    if (closed || disconnected || suspended || peer.connectionState !== "connected") {
      combined = undefined;
      return;
    }
    const talking = isTalking({
      muted,
      service: inputSpeech,
      level: measuredInput,
      heardAt,
      now: Date.now(),
    });
    // Unknown levels permit requested replies but never proactive prompts.
    // Thinking can mean the service is waiting for our reply, not playback.
    const active =
      !remote || !playbackReady || blocked || outputSpeech || talking
        ? true
        : outputSpeech === null || talking === null
          ? null
          : false;
    if (active === combined) return;
    combined = active;
    options.onSpeech?.(active);
  }
  const gate = createPlaybackGate((enabled) => {
    audio.muted = !enabled;
    remote?.getAudioTracks().forEach((t) => {
      t.enabled = enabled;
    });
  });
  const enable = () =>
    stream?.getAudioTracks().forEach((t) => {
      t.enabled = !muted && !lost && !disconnected && !suspended && !closed;
    });
  const status = () => {
    if (closed) return;
    if (disconnected && Date.now() >= disconnected) {
      fail("Call interrupted. Start a replacement call when ready.");
      return;
    }
    const playing = blocked || audio.muted || audio.paused ? 0 : (output?.level() ?? null);
    measuredInput = muted || lost || disconnected || suspended ? 0 : (input?.level() ?? null);
    if (measuredInput !== null && measuredInput > SPEECH_LEVEL) heardAt = Date.now();
    outputSpeech = playing === null ? null : playing > 1;
    reportSpeech();
    options.onMedia?.({
      input: measuredInput,
      output: playing,
      state: peer.connectionState || "unavailable",
      blocked,
      deviceLost: lost,
      outputFallback,
      thinking,
      reconnectUntil: suspended || disconnected || undefined,
    });
  };
  const timer = setInterval(status, 150);
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    clearInterval(timer);
    release(stream);
    release(remote);
    input?.close();
    output?.close();
    channel.onclose = channel.onmessage = null;
    peer.ontrack = peer.onconnectionstatechange = null;
    channel.close();
    peer.close();
    audio.pause();
    audio.srcObject = null;
  }
  function fail(message: string) {
    if (closed) return;
    close();
    onFailure(message);
  }
  const resume = async () => {
    if (closed) return;
    input?.resume();
    output?.resume();
    try {
      await audio.play();
      blocked = false;
      playbackReady = true;
    } catch {
      playbackReady = false;
      blocked = true;
    }
    status();
  };
  channel.onclose = () => fail("The voice connection closed.");
  channel.onmessage = ({ data }) => {
    if (closed || typeof data !== "string") return;
    try {
      const msg = JSON.parse(data);
      gate.receiveEvent(msg);
      if (["input_audio_buffer.speech_started", "speech_started"].includes(msg.type)) {
        inputSpeech = true;
        reportSpeech();
      }
      if (["input_audio_buffer.speech_stopped", "speech_stopped"].includes(msg.type)) {
        inputSpeech = false;
        reportSpeech();
      }
      if (msg.type === "response.created") thinking = true;
      if (
        [
          "output_audio.delta",
          "response.audio.delta",
          "response.done",
          "response.cancelled",
          "turn.done",
        ].includes(msg.type)
      )
        thinking = false;
    } catch {}
  };
  peer.ontrack = (event) => {
    if (closed) return;
    playbackReady = false;
    remote = event.streams[0] ?? new browser.MediaStream([event.track]);
    event.track.enabled = gate.isOutputEnabled();
    audio.srcObject = remote;
    output?.close();
    output = meter(remote);
    void resume();
  };
  peer.onconnectionstatechange = () => {
    if (closed) return;
    const state = peer.connectionState;
    if (state === "disconnected" && !disconnected) disconnected = Date.now() + 10000;
    if (disconnected) inputSpeech = undefined;
    if (state === "connected" && Date.now() < disconnected) disconnected = 0;
    if (state === "failed" || state === "closed") {
      fail("Connection lost. Review and start a replacement call.");
      return;
    }
    enable();
    status();
  };
  const changeDevice = async (patch: Partial<Devices>) => {
    if (changing || closed) throw new Error("Audio is busy. Try again.");
    changing = true;
    try {
      if (patch.speaker !== undefined) {
        if (typeof audio.setSinkId !== "function") throw new Error("Speaker selection unavailable.");
        await audio.setSinkId(patch.speaker);
        outputFallback = false;
      }
      if (patch.mic !== undefined) {
        const next = await capture(patch.mic);
        try {
          if (closed) throw new Error("Call ended.");
          const track = next.getAudioTracks()[0];
          track.enabled = false;
          if (sender) await sender.replaceTrack(track);
          else sender = peer.addTrack(track, next);
          if (closed) throw new Error("Call ended.");
          release(stream);
          input?.close();
          stream = next;
          inputSpeech = undefined;
          input = meter(next);
          track.onended = () => {
            if (!closed) {
              muted = true;
              inputSpeech = undefined;
              lost = true;
              enable();
              status();
            }
          };
          lost = false;
          enable();
        } catch (e) {
          release(next);
          throw e;
        }
      }
      status();
    } finally {
      changing = false;
    }
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    if (signal.aborted) throw new Error("Voice start canceled.");
    if (prefs.speaker) {
      try {
        await changeDevice({ speaker: prefs.speaker });
      } catch {
        if (closed) throw new Error("Voice start canceled.");
        outputFallback = true;
      }
    }
    await changeDevice({ mic: prefs.mic });
    if (prefs.cues) void playCue(outputFallback ? "" : prefs.speaker).catch(() => {});
    await peer.setLocalDescription(await peer.createOffer());
    await new Promise<void>((resolve, reject) => {
      if (closed) return reject(new Error("Start cancelled."));
      if (peer.iceGatheringState === "complete") return resolve();
      const timeout = setTimeout(done, 4000);
      function done() {
        clearTimeout(timeout);
        peer.removeEventListener("icegatheringstatechange", onState);
        signal.removeEventListener("abort", done);
        if (closed) reject(new Error("Start cancelled."));
        else resolve();
      }
      function onState() {
        if (peer.iceGatheringState === "complete") done();
      }
      peer.addEventListener("icegatheringstatechange", onState);
      signal.addEventListener("abort", done, { once: true });
    });
    const offerSdp = peer.localDescription?.sdp ?? "";
    if (!offerSdp.startsWith("v=0")) throw new Error("Could not negotiate audio.");
    return {
      offerSdp,
      close,
      resume,
      changeDevice,
      suspend(until) {
        suspended = until;
        inputSpeech = undefined;
        enable();
        status();
      },
      async acceptAnswer(sdp) {
        if (closed) throw new Error("Call ended.");
        await peer.setRemoteDescription({ type: "answer", sdp });
      },
      setMuted(next) {
        muted = lost || next;
        if (muted) inputSpeech = undefined;
        enable();
        status();
      },
      isMuted: () => muted,
      interruptSpeech() {
        gate.interrupt();
        thinking = false;
        if (channel.readyState === "open")
          try {
            channel.send(JSON.stringify({ type: "response.cancel" }));
          } catch {}
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
