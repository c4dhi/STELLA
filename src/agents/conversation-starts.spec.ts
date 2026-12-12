import { conversationStartsFrom, conversationStartsProblem } from './conversation-starts.js'

describe('STELLA_CONVERSATION_STARTS (#277)', () => {
  it('reads agent or participant, and anything else as the default', () => {
    expect(conversationStartsFrom({ STELLA_CONVERSATION_STARTS: 'agent' })).toBe('agent')
    expect(conversationStartsFrom({ STELLA_CONVERSATION_STARTS: ' agent ' })).toBe('agent')
    expect(conversationStartsFrom({ STELLA_CONVERSATION_STARTS: 'participant' })).toBe('participant')
    expect(conversationStartsFrom({})).toBe('participant')
    expect(conversationStartsFrom(null)).toBe('participant')
    expect(conversationStartsFrom({ STELLA_CONVERSATION_STARTS: 'AGENT' })).toBe('participant')
  })

  it('names a value the deploy refuses', () => {
    expect(conversationStartsProblem({})).toBeNull()
    expect(conversationStartsProblem({ STELLA_CONVERSATION_STARTS: 'agent' })).toBeNull()
    expect(conversationStartsProblem({ STELLA_CONVERSATION_STARTS: 'bot' })).toContain('must be "agent" or "participant"')
  })
})
