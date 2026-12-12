import { Platform } from "react-native";
import { createPlaybackGate } from "./playback-gate";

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
  addTrack(track: BrowserAudioTrack, stream: BrowserMediaStream): void;
  createDataChannel(name: string): BrowserDataChannel;
  createOffer(): Promise<BrowserDescription>;
  setLocalDescription(desc: BrowserDescription): Promise<void>;
  setRemoteDescription(desc: BrowserDescription): Promise<void>;
  addEventListener(name: string, cb: () => void): void;
  removeEventListener(name: string, cb: () => void): void;
  close(): void;
}

interface BrowserAudioElement {
  autoplay: boolean;
  muted: boolean;
  srcObject: BrowserMediaStream | null;
  play(): Promise<void>;
  pause(): void;
}

interface BrowserVoiceEnv {
  navigator?: {
    mediaDevices?: {
      getUserMedia(constraints: unknown): Promise<BrowserMediaStream>;
    };
  };
  RTCPeerConnection?: new () => BrowserPeerConnection;
  MediaStream?: new (tracks: BrowserAudioTrack[]) => BrowserMediaStream;
  Audio?: new () => BrowserAudioElement;
}

export interface WebVoicePeer {
  readonly offerSdp: string;
  acceptAnswer(answerSdp: string): Promise<void>;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  interruptSpeech(): void;
  close(): void;
}

function getBrowserEnv(): BrowserVoiceEnv {
  return globalThis as unknown as BrowserVoiceEnv;
}

export function isWebVoiceSupported(): boolean {
  if (Platform.OS !== "web") return false;
  const env = getBrowserEnv();
  return Boolean(
    env.navigator?.mediaDevices?.getUserMedia &&
      env.RTCPeerConnection &&
      env.Audio &&
      env.MediaStream,
  );
}

export async function createWebVoicePeer(options: {
  signal: AbortSignal;
  onFailure(message: string): void;
}): Promise<WebVoicePeer> {
  if (!isWebVoiceSupported()) {
    throw new Error(
      "Direct WebRTC voice is only available in Paseo desktop/browser. Native iOS/Android requires a Paseo host media bridge.",
    );
  }

  const { signal, onFailure } = options;
  const env = getBrowserEnv();
  const peer = new env.RTCPeerConnection!();
  const audio = new env.Audio!();
  audio.autoplay = true;
  const channel = peer.createDataChannel("oai-events");
  const remoteTracks = new Set<BrowserAudioTrack>();

  const gate = createPlaybackGate((enabled) => {
    audio.muted = !enabled;
    for (const track of remoteTracks) {
      track.enabled = enabled;
    }
  });

  let stream: BrowserMediaStream | undefined;
  let muted = false;
  let closed = false;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    if (disconnectTimer) clearTimeout(disconnectTimer);
    for (const track of stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    remoteTracks.clear();
    peer.ontrack = null;
    peer.onconnectionstatechange = null;
    channel.onmessage = null;
    channel.onclose = null;
    try {
      if (channel.readyState === "open") {
        channel.send(JSON.stringify({ type: "session.close" }));
      }
    } catch {}
    channel.close();
    peer.close();
    audio.pause();
    audio.srcObject = null;
  };

  const fail = (message: string) => {
    if (closed) return;
    close();
    onFailure(message);
  };

  signal.addEventListener("abort", close, { once: true });

  channel.onmessage = (event) => {
    if (closed || typeof event.data !== "string") return;
    try {
      const parsed = JSON.parse(event.data);
      if (parsed && typeof parsed === "object") {
        gate.receiveEvent(parsed as Record<string, unknown>);
      }
    } catch {}
  };

  peer.ontrack = (event) => {
    if (closed) return;
    if (event.track) {
      remoteTracks.add(event.track);
      event.track.enabled = gate.isOutputEnabled();
    }
    audio.srcObject = event.streams[0] ?? new env.MediaStream!([event.track]);
    void audio
      .play()
      .catch(() => fail("Audio playback was blocked by the browser. End the call and start voice again."));
  };

  peer.onconnectionstatechange = () => {
    if (disconnectTimer) clearTimeout(disconnectTimer);
    if (peer.connectionState === "failed") {
      fail("WebRTC voice connection failed.");
    } else if (peer.connectionState === "disconnected") {
      disconnectTimer = setTimeout(() => fail("WebRTC voice connection lost."), 8000);
    }
  };

  try {
    if (signal.aborted) throw new Error("Voice start canceled.");
    stream = await env.navigator!.mediaDevices!.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    if (signal.aborted || closed) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error("Voice start canceled.");
    }
    for (const track of stream.getAudioTracks()) {
      track.onended = () => fail("Microphone track ended unexpectedly.");
      peer.addTrack(track, stream);
    }
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await new Promise<void>((resolve, reject) => {
      if (peer.iceGatheringState === "complete") {
        resolve();
        return;
      }
      const timeout = setTimeout(done, 4000);
      function done() {
        clearTimeout(timeout);
        peer.removeEventListener("icegatheringstatechange", onState);
        signal.removeEventListener("abort", onAbort);
        resolve();
      }
      function onState() {
        if (peer.iceGatheringState === "complete") done();
      }
      function onAbort() {
        clearTimeout(timeout);
        peer.removeEventListener("icegatheringstatechange", onState);
        reject(new Error("Voice start canceled."));
      }
      peer.addEventListener("icegatheringstatechange", onState);
      signal.addEventListener("abort", onAbort, { once: true });
    });

    const offerSdp = peer.localDescription?.sdp ?? "";
    if (!offerSdp.startsWith("v=0")) {
      throw new Error("Failed to build a valid WebRTC SDP offer.");
    }

    return {
      offerSdp,
      async acceptAnswer(answerSdp) {
        if (closed) throw new Error("Voice peer was closed before accepting answer.");
        await peer.setRemoteDescription({ type: "answer", sdp: answerSdp });
      },
      setMuted(nextMuted) {
        muted = nextMuted;
        for (const track of stream?.getAudioTracks() ?? []) {
          track.enabled = !nextMuted;
        }
      },
      isMuted() {
        return muted;
      },
      interruptSpeech() {
        gate.interrupt();
        try {
          if (!closed && channel.readyState === "open") {
            channel.send(JSON.stringify({ type: "response.cancel" }));
          }
        } catch {}
      },
      close,
    };
  } catch (err) {
    close();
    throw err;
  }
}
export async function copyText(text:string){
 const clipboard=(globalThis as unknown as {navigator?:{clipboard?:{writeText(text:string):Promise<void>}}}).navigator?.clipboard;
 if(!clipboard)throw new Error("Clipboard unavailable");
 await clipboard.writeText(text);
}
