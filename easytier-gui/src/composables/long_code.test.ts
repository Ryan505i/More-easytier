import { describe, expect, it } from 'vitest'
import {
  countdown,
  DEFAULT_DELAY_SECS,
  isUsable,
  localInputToEpochMs,
  localInputValue,
  MAX_CLOCK_DRIFT_MS,
  msUntil,
} from './long_code'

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

describe('absolute time', () => {
  it('reads a local clock time as the reader\'s own zone', () => {
    const parsed = localInputToEpochMs('2026-12-05T21:30')

    // datetime-local carries no zone, so the browser fills it from local time.
    expect(parsed).toBe(new Date('2026-12-05T21:30:00').getTime())
  })

  it('refuses text that is not a time', () => {
    expect(localInputToEpochMs('not a time')).toBeUndefined()
    expect(localInputToEpochMs('   ')).toBeUndefined()
  })

  it('accepts a time well ahead, because that is why an absolute time exists', () => {
    // A countdown only works if the code is copied fast. A clock time is
    // precisely for arranging a meeting later, so a far-off instant is valid:
    // refusing it here would defeat the option.
    expect(localInputToEpochMs('2027-12-05T20:00')).toBeDefined()
  })

  it('formats a moment for the picker in the same shape it parses', () => {
    const epoch = new Date('2026-12-05T21:30:00').getTime()

    expect(localInputValue(epoch)).toBe('2026-12-05T21:30')
    expect(localInputToEpochMs(localInputValue(epoch))).toBe(epoch)
  })

  it('zero-pads the month, day, hour and minute', () => {
    const epoch = new Date('2026-01-02T03:04:00').getTime()

    expect(localInputValue(epoch)).toBe('2026-01-02T03:04')
  })
})
