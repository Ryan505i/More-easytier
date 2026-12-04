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

export interface MakeLongCodeRequest {
  secret: string
  publicIp: string
  port: number
  privateIp?: string
  delaySecs: number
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
    delaySecs: request.delaySecs,
  })
}

export function readLongCode(code: string, secret: string): Promise<LongCodeFacts> {
  return invoke('read_long_code', { code, secret })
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
