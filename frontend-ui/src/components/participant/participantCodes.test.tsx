import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import SessionCompletedOverlay from './SessionCompletedOverlay'
import SessionTimeoutOverlay from './SessionTimeoutOverlay'
import SupportModal from './SupportModal'
import ConnectionErrorScreen from './ConnectionErrorScreen'

describe('participant codes', () => {
  it('shows the completion code when the session completes', () => {
    const html = renderToStaticMarkup(<SessionCompletedOverlay isVisible code="user-12345" />)
    expect(html).toContain('Your Interview Code')
    expect(html.replace(/<[^>]+>/g, '')).toContain('Please do NOT enter this code on Prolific.')
    expect(html).toContain('user-12345')
  })

  it('shows the time limit its own code', () => {
    const html = renderToStaticMarkup(<SessionTimeoutOverlay isVisible code="t-user-12345" />)
    expect(html).toContain('Your Time Limit Code')
    expect(html).toContain('t-user-12345')
    expect(html.replace(/<[^>]+>/g, '')).toContain('Please do NOT enter this code on Prolific.')
  })

  it('shows the failure code in Help &amp; Support', () => {
    const html = renderToStaticMarkup(<SupportModal isOpen onClose={() => {}} failureCode="f-user-12345" />)
    expect(html).toContain('Your Failure Code')
    expect(html).toContain('f-user-12345')
    expect(html.replace(/<[^>]+>/g, '')).toContain('Please do NOT enter this code on Prolific.')
  })

  it('shows a connection error its own code', () => {
    const html = renderToStaticMarkup(<ConnectionErrorScreen message="Disconnected from session" code="c-user-12345" />)
    expect(html).toContain('Your Connection Error Code')
    expect(html).toContain('c-user-12345')
    expect(html.replace(/<[^>]+>/g, '')).toContain('Please do NOT enter this code on Prolific.')
  })

  it('gives the connection error screen its own dark background, so its white text is readable', () => {
    const html = renderToStaticMarkup(<ConnectionErrorScreen message="Disconnected from session" code="c-user-12345" />)
    expect(html).toMatch(/class="fixed inset-0[^"]*\bbg-black\b/)
  })

  it('shows no code when the project has them off', () => {
    const screens = [
      renderToStaticMarkup(<SessionCompletedOverlay isVisible />),
      renderToStaticMarkup(<SessionTimeoutOverlay isVisible />),
      renderToStaticMarkup(<SupportModal isOpen onClose={() => {}} />),
      renderToStaticMarkup(<ConnectionErrorScreen message="Disconnected from session" />),
    ]
    for (const html of screens) {
      expect(html).not.toContain('Code')
      expect(html).not.toContain('survey')
      expect(html).not.toContain('Prolific')
    }
    expect(screens[0]).toContain('You can close this window now.')
  })
})
