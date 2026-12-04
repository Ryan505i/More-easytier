/**
 * The invite: what one person sends another so the second can join the same
 * network, carried out of band over a chat app.
 *
 * Plain text, not a signed code. The network secret cannot ride inside a signed
 * long code -- that code is keyed *with* the secret, so a code carrying the
 * secret would sign itself and prove nothing. The secret therefore travels as
 * text a person copies, and the trust is the chat channel it came through.
 *
 * The shape is label lines rather than a position-dependent encoding, so a
 * friend can append a note without breaking the parse, and a human reading the
 * chat can tell what the lines mean:
 *
 *     Network name: office
 *     Network secret: hunter2
 *     This device's address: tcp://203.0.113.7:11010
 */

export interface Invite {
  networkName: string
  networkSecret: string
  /// A dialable peer URI, already carrying its scheme, or '' when the sender
  /// could not learn its public address.
  address: string
}

/// Labels written by this app. The secret one is in a form a screen reader and
/// a chat preview both keep as a single field.
export const INVITE_LABELS = {
  name: ['Network name', '网络名称'],
  secret: ['Network secret', '网络密码'],
  address: ['This device\'s address', '本机地址'],
} as const

const SECRET_REQUIRED = ['secret']

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/// Every label this app may have written, plus the aliases older builds wrote,
/// so an invite copied from a previous version still parses.
function labelPattern(labels: readonly string[]): string {
  return labels.map(escapeRegExp).join('|')
}

/**
 * A peer URI the core will accept.
 *
 * The core parses this with `url::Url`, so a bare `203.0.113.7:11010` is read as
 * the scheme `203.0.113.7` and rejected. A person pasting an address has no
 * reason to know that, so the scheme is added here rather than demanded of them.
 */
export function normalizePeerUri(raw: string): string {
  const text = raw.trim()
  if (!text)
    return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text))
    return text
  // A space-separated address and port, e.g. "203.0.113.7 11010".
  const spaced = text.match(/^(\S+)\s+(\d{1,5})$/)
  if (spaced)
    return `tcp://${spaced[1]}:${spaced[2]}`
  return `tcp://${text}`
}

/// Where a peer URI points, without its scheme, for display.
export function displayPeerAddr(uri: string): string {
  return uri.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
}

export function buildInvite(invite: Invite): string {
  const lines = [
    `${INVITE_LABELS.name[0]}: ${invite.networkName.trim()}`,
    `${INVITE_LABELS.secret[0]}: ${invite.networkSecret}`,
  ]
  const address = invite.address.trim()
  if (address)
    lines.push(`${INVITE_LABELS.address[0]}: ${address}`)
  return lines.join('\n')
}

/**
 * Read an invite pasted from a chat, or `undefined` when the text does not hold
 * the two things a network cannot be joined without.
 *
 * Tolerant on purpose: the labels may be in either language, the order may have
 * been changed by the sender, extra lines may be present, and a bare address may
 * be missing its scheme. An address the sender could not learn is not an error
 * -- the two ends then meet the way they did before, by one side pasting the
 * other's address.
 */
export function parseInvite(text: string): Invite | undefined {
  const read = (labels: readonly string[]): string => {
    const pattern = new RegExp(`^\\s*(?:${labelPattern(labels)})\\s*[:：]\\s*(.*)$`, 'i')
    for (const line of text.split(/\r?\n/)) {
      const found = line.match(pattern)
      if (found && found[1].trim())
        return found[1].trim()
    }
    return ''
  }

  const networkName = read(INVITE_LABELS.name)
  const networkSecret = read(INVITE_LABELS.secret)
  const address = normalizePeerUri(read(INVITE_LABELS.address))

  if (!networkName || !networkSecret)
    return undefined

  return { networkName, networkSecret, address }
}

/// Whether the pasted text holds what a join needs, for enabling a button.
export function looksLikeInvite(text: string): boolean {
  const parsed = parseInvite(text)
  return parsed !== undefined && SECRET_REQUIRED.every(() => parsed.networkSecret.length > 0)
}
