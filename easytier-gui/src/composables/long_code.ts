import { invoke } from '@tauri-apps/api/core'

/**
 * The long code: what two peers need in order to meet, carried by hand.
 *
 * The shared nodes the guided card dials are somebody else's machines. A code
 * is what is left when those are gone: each side reads its own address and a
 * moment, sends the text over any channel, and both send packets at the agreed
 * time. No third party is involved in either direction.
 *
 * The signature is keyed with the network secret, so the code carries *no*
 * secret itself -- anyone who can read it is already a member.
 */

export interface LongCodeFacts {
  /// The code as text, ready to paste into a chat.
  text: string
  /// Epoch milliseconds at which both sides start sending.
  punch_at_ms: number
  public_addr: string
  private_addr?: string | null
}

/// How the instant is decided: counting down from now, or naming a clock time.
///
/// A delay is only good for as long as it took to write the code down; whoever
/// spends minutes copying it arrives after the window shut. An absolute instant
/// names the same moment on both devices however late it is read, which is what
/// makes it possible to agree on a time over a chat app at all.
export type PunchWhen =
  | { kind: 'delay', seconds: number }
  | { kind: 'absolute', epochMs: number }

export interface MakeLongCodeRequest {
  secret: string
  publicIp: string
  port: number
  privateIp?: string
  when: PunchWhen
}

/// Fifteen minutes of headroom. A code is a meeting invitation, not a standing
/// one, and the window is what stops a leaked code from working forever; but a
/// pair of people arranging a time over a chat app can rarely do better than a
/// few minutes, and a code that expires while being typed is useless.
export const DEFAULT_DELAY_SECS = 90

/// Codes are refused once their instant is more than five minutes from local
/// time. Shown so the countdown can say what is left rather than just ticking.
export const MAX_CLOCK_DRIFT_MS = 5 * 60 * 1000

export function makeLongCode(request: MakeLongCodeRequest): Promise<LongCodeFacts> {
  return invoke('make_long_code', {
    secret: request.secret,
    publicIp: request.publicIp,
    port: request.port,
    privateIp: request.privateIp || null,
    delaySecs: request.when.kind === 'delay' ? request.when.seconds : null,
    atMs: request.when.kind === 'absolute' ? request.when.epochMs : null,
  })
}

/// What a local clock reading means as an instant, or `undefined` when the text
/// is not a time.
///
/// `datetime-local` hands back "2026-12-05T21:30" with no zone, meaning the
/// reader's own clock. That is the right reading: a person typing a time on
/// their phone means their wall clock, and converting to epoch here keeps the
/// absolute value independent of which side reads it.
export function localInputToEpochMs(text: string): number | undefined {
  const trimmed = text.trim()
  if (!trimmed)
    return undefined
  const parsed = new Date(trimmed)
  // The browser fills a missing zone from local time; an unparsable string
  // produces an invalid date rather than a throw.
  if (Number.isNaN(parsed.getTime()))
    return undefined
  return parsed.getTime()
}

/// A local `datetime-local` value for a moment `minutes` from now, so the picker
/// opens somewhere sensible instead of empty.
export function localInputValue(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function readLongCode(code: string, secret: string): Promise<LongCodeFacts> {
  return invoke('read_long_code', { code, secret })
}

/// Ask a STUN server where this device is reachable, with no network running.
///
/// A code has to be makeable before any network exists -- that is the whole
/// point of carrying an address by hand -- so the probe cannot depend on a
/// running instance. Returns `undefined` when no server answered.
export function probePublicAddr(): Promise<string | undefined | null> {
  return invoke<string | undefined | null>('probe_public_addr')
}

/// Punch at the address in a peer's code, on a running network instance.
///
/// Separate from reading a code: reading only reports what the code says, while
/// this sends packets. It resolves when the window closes or the two sides meet,
/// and it does not involve any shared node.
export function punchLongCode(instanceId: string, code: string, secret: string): Promise<boolean> {
  return invoke('punch_long_code', { instanceId, code, secret })
}

/// Milliseconds until a code's instant, negative once it has passed.
export function msUntil(punchAtMs: number, nowMs: number = Date.now()): number {
  return punchAtMs - nowMs
}

/// Whether a code is still inside the window in which a peer will honour it.
export function isUsable(punchAtMs: number, nowMs: number = Date.now()): boolean {
  return Math.abs(nowMs - punchAtMs) <= MAX_CLOCK_DRIFT_MS
}

/// A countdown a person can read, e.g. "1:05" or "已过期".
export function countdown(punchAtMs: number, nowMs: number = Date.now()): string {
  const remaining = msUntil(punchAtMs, nowMs)
  if (remaining <= -MAX_CLOCK_DRIFT_MS)
    return 'expired'
  const sign = remaining < 0 ? '-' : ''
  const total = Math.ceil(Math.abs(remaining) / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${sign}${minutes}:${String(seconds).padStart(2, '0')}`
}
