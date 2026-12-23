import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_READY_FALLBACK_MS, createAgentReadyGate } from './agentReadyGate'

describe('agent ready gate', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('holds the action until the agent has sent something', () => {
    const gate = createAgentReadyGate()
    const publish = vi.fn()
    gate.whenReady(publish)
    gate.agentJoined()
    expect(publish).not.toHaveBeenCalled()
    gate.agentSpokeUp()
    gate.agentSpokeUp()
    vi.advanceTimersByTime(AGENT_READY_FALLBACK_MS * 2)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('runs at once when the agent is already ready', () => {
    const gate = createAgentReadyGate()
    gate.agentSpokeUp()
    const publish = vi.fn()
    gate.whenReady(publish)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('does not hold forever for an agent that stays quiet', () => {
    const gate = createAgentReadyGate()
    const publish = vi.fn()
    gate.whenReady(publish)
    gate.agentJoined()
    vi.advanceTimersByTime(AGENT_READY_FALLBACK_MS)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('takes an agent that joined long before this participant as ready', () => {
    const gate = createAgentReadyGate()
    const publish = vi.fn()
    gate.agentJoined(AGENT_READY_FALLBACK_MS)
    gate.whenReady(publish)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('drops a held action when the participant mutes first', () => {
    const gate = createAgentReadyGate()
    const publish = vi.fn()
    gate.whenReady(publish)
    expect(gate.cancelHeld()).toBe(true)
    expect(gate.cancelHeld()).toBe(false)
    gate.agentSpokeUp()
    expect(publish).not.toHaveBeenCalled()
  })

  it('waits again for the next agent after one leaves', () => {
    const gate = createAgentReadyGate()
    gate.agentSpokeUp()
    gate.agentLeft()
    const publish = vi.fn()
    gate.whenReady(publish)
    expect(publish).not.toHaveBeenCalled()
    gate.agentSpokeUp()
    expect(publish).toHaveBeenCalledTimes(1)
  })
})
