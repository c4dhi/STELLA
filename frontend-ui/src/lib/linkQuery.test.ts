import { describe, expect, it } from 'vitest'
import { linkQuery } from './linkQuery'

describe('linkQuery (#1187)', () => {
  it('reads a Prolific link, first value of each name', () => {
    expect(linkQuery('?PROLIFIC_PID=5f1a&STUDY_ID=st&SESSION_ID=se&STUDY_ID=other')).toEqual({
      PROLIFIC_PID: '5f1a', STUDY_ID: 'st', SESSION_ID: 'se',
    })
    expect(linkQuery('')).toEqual({})
  })
})
