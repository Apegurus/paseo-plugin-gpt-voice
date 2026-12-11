export interface PlaybackGate {
  isOutputEnabled(): boolean;
  interrupt(): void;
  receiveEvent(event: Record<string, unknown>): void;
}

export function createPlaybackGate(onOutputEnabledChange: (enabled: boolean) => void): PlaybackGate {
  let mutedByInterruption = false;

  const setEnabled = (enabled: boolean) => {
    const nextMuted = !enabled;
    if (nextMuted === mutedByInterruption) return;
    mutedByInterruption = nextMuted;
    onOutputEnabledChange(enabled);
  };

  return {
    isOutputEnabled() {
      return !mutedByInterruption;
    },
    interrupt() {
      setEnabled(false);
    },
    receiveEvent(event) {
      const type = typeof event.type === "string" ? event.type : "";
      if (
        type === "input_audio_buffer.speech_started" ||
        type === "speech_started" ||
        type === "input_transcript.added"
      ) {
        setEnabled(false);
        return;
      }
      if (
        type === "output_audio.delta" ||
        type === "output_transcript.added" ||
        type === "response.audio.delta" ||
        type === "session.started"
      ) {
        setEnabled(true);
      }
    },
  };
}
