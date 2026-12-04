import { describe, expect, it } from 'vitest'
import { countdown, DEFAULT_DELAY_SECS, isUsable, MAX_CLOCK_DRIFT_MS, msUntil } from './long_code'

describe('long code window', () => {
  it('counts down to the instant', () => {
    expect(countdown(1_000_000 + 65_000, 1_000_000)).toBe('1:05')
  })

  it('keeps a zero-padded seconds field', () => {
    expect(countdown(1_000_000 + 5_000, 1_000_000)).toBe('0:05')
  })

  it('says a code has expired once the window is gone', () => {
    expect(countdown(1_000_000, 1_000_000 + MAX_CLOCK_DRIFT_MS + 1)).toBe('expired')
  })

  it('still shows a code whose instant has just passed, because peers accept a little lateness', () => {
    // The window opens early and closes late; a code a second gone is still honoured.
    expect(isUsable(1_000_000, 1_000_000 + 1_000)).toBe(true)
    expect(countdown(1_000_000, 1_000_000 + 1_000)).toBe('-0:01')
  })

  it('refuses a code from outside the window in either direction', () => {
    expect(isUsable(1_000_000, 1_000_000 + MAX_CLOCK_DRIFT_MS + 1)).toBe(false)
    expect(isUsable(1_000_000, 1_000_000 - MAX_CLOCK_DRIFT_MS - 1)).toBe(false)
  })

  it('treats the exact boundary as still usable', () => {
    expect(isUsable(1_000_000, 1_000_000 + MAX_CLOCK_DRIFT_MS)).toBe(true)
  })

  it('measures the remaining time in milliseconds', () => {
    expect(msUntil(1_500, 1_000)).toBe(500)
  })

  it('defaults to a delay a person can actually finish typing in', () => {
    // Long enough to send the code over a chat app, short enough to stay in window.
    expect(DEFAULT_DELAY_SECS).toBeGreaterThanOrEqual(60)
    expect(DEFAULT_DELAY_SECS * 1000).toBeLessThan(MAX_CLOCK_DRIFT_MS)
  })
})
