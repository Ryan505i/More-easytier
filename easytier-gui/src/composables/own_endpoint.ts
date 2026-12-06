import type { Api, NetworkTypes } from 'easytier-frontend-lib'

/**
 * What this device looks like to a peer, read from a running network rather than
 * asked of the user.
 *
 * Every field here already exists inside the core: the STUN probe has the public
 * address, and the listeners know which port a peer should dial. Asking a person
 * to copy them by hand invites a typo that costs a whole punch window, and the
 * values are not even visible from the guided card.
 *
 * Nothing here is cached: a code is made once and used once, so a stale address
 * from an earlier network would be worse than no address at all.
 */

export interface OwnEndpoint {
  /// The running network these facts describe, needed to send packets later.
  instanceId: string
  /// Public IPv4 as the STUN probe saw it, or '' when it has not answered yet.
  publicIp: string
  /// The port a peer should send to.
  port: number
  /// The LAN address, when this device has one a peer might share.
  privateIp: string
}

/// Whether a probe result is complete enough to publish a code from.
///
/// A code whose public address is unknown cannot be punched at, so a caller that
/// sees `false` should say the probe has not answered rather than write a code
/// nobody can use.
export function describesThisDevice(endpoint: OwnEndpoint | undefined): endpoint is OwnEndpoint {
  if (!endpoint || endpoint.port <= 0)
    return false
  // `0.0.0.0` is what an unanswered probe serializes as; counting it as an
  // address would write a code that cannot be punched at.
  return isUsablePublicIp(endpoint.publicIp)
}

/// Whether a dotted address could be reached from outside.
///
/// Loopback, the unspecified address and the private ranges describe places a
/// peer cannot dial, so a code naming one is worse than no code.
export function isUsablePublicIp(text: string): boolean {
  if (!text)
    return false
  const parts = text.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255))
    return false

  const [a, b] = parts
  if (a === 0 || a === 127)
    return false
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
    return false
  if (a === 169 && b === 254)
    return false
  if (a >= 224)
    return false
  return true
}

/// The port a peer should dial: the first listener that named one.
///
/// Listener entries arrive either as plain strings or as objects with a `url`,
/// depending on the serialization the core produced, so both are read here.
export function listenerPort(node: unknown): number | undefined {
  const listeners = (node as { listeners?: unknown })?.listeners
  if (!Array.isArray(listeners))
    return undefined

  for (const listener of listeners) {
    const url = typeof listener === 'string'
      ? listener
      : (listener as { url?: unknown })?.url
    if (typeof url !== 'string')
      continue
    const port = Number(url.split(':').pop())
    if (Number.isInteger(port) && port > 0 && port < 65536)
      return port
  }
  return undefined
}

/// The first LAN IPv4 this device reports, if any.
///
/// A LAN address only helps a peer on the same network, so this is a bonus rather
/// than a requirement: a phone on mobile data has none, and a code without one is
/// still complete.
export function firstPrivateIpv4(node: unknown): string {
  const ipv4s = (node as { ips?: { interface_ipv4s?: unknown } })?.ips?.interface_ipv4s
  if (!Array.isArray(ipv4s))
    return ''

  for (const entry of ipv4s) {
    const text = ipv4Text(entry)
    const [a, b] = text.split('.').map(Number)
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
      return text
  }
  return ''
}

function ipv4Text(entry: unknown): string {
  // Entries are either a dotted string or a struct with a numeric `addr`.
  if (typeof entry === 'string')
    return entry
  const addr = (entry as { addr?: unknown })?.addr
  if (typeof addr !== 'number')
    return ''
  return [addr >>> 24, (addr >>> 16) & 255, (addr >>> 8) & 255, addr & 255].join('.')
}

/// Read the facts for one instance, or `undefined` when it is not answering.
export async function probeOwnEndpoint(
  api: Api.RemoteClient,
  instanceId: string,
): Promise<OwnEndpoint | undefined> {
  const info: NetworkTypes.NetworkInstanceRunningInfo | undefined
    = await api.get_network_info(instanceId)
  const node = info?.my_node_info
  if (!node)
    return undefined

  const publicIp = ipv4Text((node as { ips?: { public_ipv4?: unknown } })?.ips?.public_ipv4)

  return {
    instanceId,
    publicIp,
    port: listenerPort(node) ?? 11010,
    privateIp: firstPrivateIpv4(node),
  }
}

/// Probe every running instance and return the first that can publish a code.
///
/// Ordered by what the user most likely means: the instance they just made, then
/// whatever else is up. Probing all of them matters because the very first one may
/// still be waiting on its STUN answer while another is ready.
export async function probeBestEndpoint(
  api: Api.RemoteClient,
  preferredInstanceId?: string,
): Promise<OwnEndpoint | undefined> {
  const ids: string[] = []
  if (preferredInstanceId)
    ids.push(preferredInstanceId)

  try {
    const listed = await api.list_network_instance_ids()
    for (const id of listed.running_inst_ids ?? []) {
      const text = String(id)
      if (!ids.includes(text))
        ids.push(text)
    }
  }
  catch {
    // Listing is a convenience: without it a preferred id is still worth probing.
  }

  // A partial result still names the instance and port, which a punch needs; it
  // is only worth returning when nothing better appears, so it is held aside
  // rather than returned early.
  let incomplete: OwnEndpoint | undefined
  for (const id of ids) {
    try {
      const probed = await probeOwnEndpoint(api, id)
      if (!probed)
        continue
      if (describesThisDevice(probed))
        return probed
      incomplete ??= probed
    }
    catch {
      // An instance being torn down answers nothing; try the next one.
    }
  }
  return incomplete
}
