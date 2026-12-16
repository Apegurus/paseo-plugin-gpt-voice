export interface PlaybackGate {
  isOutputEnabled(): boolean;
  interrupt(): void;
  receiveEvent(event: Record<string, unknown>): void;
}

function readResponseId(event: Record<string, unknown>): string | null {
  if (typeof event.response_id === "string" && event.response_id.length > 0) {
    return event.response_id;
  }
  const response = event.response as { id?: unknown } | undefined;
  if (typeof response?.id === "string" && response.id.length > 0) {
    return response.id;
  }
  if (typeof event.item_id === "string" && event.item_id.length > 0) {
    return event.item_id;
  }
  return null;
}

export function createPlaybackGate(onOutputEnabledChange: (enabled: boolean) => void): PlaybackGate {
  let mutedByInterruption = false;
  let suppressUntilBoundary = false;
  let suppressedResponseId: string | null = null;
  let lastOutputResponseId: string | null = null;
  // Voice is in the middle of saying something.
  let speaking = false;

  const setEnabled = (enabled: boolean) => {
    const nextMuted = !enabled;
    if (nextMuted === mutedByInterruption) return;
    mutedByInterruption = nextMuted;
    onOutputEnabledChange(enabled);
  };

  const clearSuppression = () => {
    suppressUntilBoundary = false;
    suppressedResponseId = null;
  };

  return {
    isOutputEnabled() {
      return !mutedByInterruption;
    },
    // Silences the rest of what Voice is saying. With nothing being said,
    // the next thing it says plays.
    interrupt() {
      suppressUntilBoundary = speaking;
      suppressedResponseId = lastOutputResponseId;
      setEnabled(false);
    },
    receiveEvent(event) {
      const type = typeof event.type === "string" ? event.type : "";
      const eventResponseId = readResponseId(event);

      // The user's recognised words are no reason to mute. They arrive about
      // two seconds late, when Voice has often begun its answer, and the
      // service itself stops Voice when the user talks over it.
      if (type === "input_audio_buffer.speech_started" || type === "speech_started") {
        suppressUntilBoundary = true;
        suppressedResponseId = lastOutputResponseId;
        setEnabled(false);
        return;
      }

      if (
        type === "turn.done" ||
        type === "response.done" ||
        type === "response.cancelled" ||
        type === "response.canceled" ||
        type === "output_audio_buffer.stopped"
      ) {
        // The end of the user's own turn is not the end of what Voice was saying.
        if ((event.turn as { role?: unknown } | undefined)?.role === "user") return;
        speaking = false;
        clearSuppression();
        return;
      }

      // When the stream does not tag response IDs, speech_stopped marks the end of barge-in so
      // the next reply can unmute; when we DO have a suppressedResponseId, keep ignoring that
      // exact interrupted response ID until it finishes or a new response_id arrives.
      if (type === "input_audio_buffer.speech_stopped" || type === "speech_stopped") {
        if (suppressedResponseId === null) {
          suppressUntilBoundary = false;
        }
        return;
      }

      if (type === "response.created" || type === "session.started") {
        if (
          !suppressedResponseId ||
          !eventResponseId ||
          eventResponseId !== suppressedResponseId
        ) {
          clearSuppression();
        }
        if (type === "session.started") {
          setEnabled(true);
        }
        return;
      }

      if (
        type === "output_audio.delta" ||
        type === "output_transcript.added" ||
        type === "response.audio.delta"
      ) {
        speaking = true;
        if (suppressUntilBoundary) {
          if (
            eventResponseId !== null &&
            suppressedResponseId !== null &&
            eventResponseId !== suppressedResponseId
          ) {
            clearSuppression();
          } else {
            return;
          }
        }
        if (eventResponseId !== null) {
          lastOutputResponseId = eventResponseId;
        }
        setEnabled(true);
      }
    },
  };
}
