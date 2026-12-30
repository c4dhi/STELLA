/**
 * Holds one action until the agent can hear.
 *
 * An agent on SDK 0.12.1 or older stops listening for good when the
 * participant's microphone is already published while it joins (PR 1200). So
 * the first publish waits for the agent's first data message, which it only
 * sends once it is fully connected. An agent that joins but stays quiet counts
 * as ready after a short delay, so the microphone is never held forever.
 */
export const AGENT_READY_FALLBACK_MS = 5_000

export function createAgentReadyGate(fallbackMs = AGENT_READY_FALLBACK_MS) {
  let ready = false
  let held: (() => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const markReady = () => {
    clearTimer()
    if (ready) return
    ready = true
    const run = held
    held = null
    run?.()
  }

  return {
    /** The agent sent something: it is connected and listening. */
    agentSpokeUp: markReady,
    /**
     * The agent is in the room, but may still be connecting. `aheadMs`: how
     * long before this participant it joined (after a page reload it has long
     * been ready).
     */
    agentJoined(aheadMs = 0) {
      if (ready || timer) return
      if (aheadMs >= fallbackMs) markReady()
      else timer = setTimeout(markReady, fallbackMs)
    },
    /** The agent left; the next one has to get ready first. */
    agentLeft() {
      clearTimer()
      ready = false
    },
    /** Run now if the agent is ready, else once it is. Replaces a held action. */
    whenReady(action: () => void) {
      if (ready) action()
      else held = action
    },
    /** Drop the held action. True if there was one. */
    cancelHeld(): boolean {
      const had = held !== null
      held = null
      return had
    },
    close() {
      clearTimer()
      held = null
    },
  }
}
