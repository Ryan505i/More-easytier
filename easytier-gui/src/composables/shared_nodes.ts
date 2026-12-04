/**
 * Shared nodes: the meeting point two nodes need before they can find each other.
 *
 * A network name and secret are a credential, not an address. Two nodes holding
 * the same pair still know nothing about where the other is, so with no shared
 * node each keeps its network to itself. One reachable node both sides dial is
 * enough: each reports the address it sees, and the two then punch directly.
 *
 * The defaults below are community-run and were each confirmed by starting two
 * separate instances that dialled nothing but that node and checking they ended
 * up in one another's peer table. They are somebody else's hosts: they can see
 * connection metadata, may rate-limit, and can disappear. So the list is *editable*
 * -- the defaults are a starting point the user can replace with their own
 * always-on machine.
 */

/**
 * What a shared node will do once the two sides have found each other.
 *
 * Discovery and carriage are separate favours. Every shared node helps the two
 * sides learn each other's address; not every one will then forward their
 * packets. The difference only shows up when a direct path cannot be punched --
 * both ends behind carrier NAT, say -- and it shows up badly: a node that only
 * helps them meet still reports the peer as present, so the link looks up while
 * nothing gets through.
 */
export type RelayKind =
  /// Forwards traffic at full speed.
  | 'relay'
  /// Forwards, but caps throughput. Fine for a status check, poor for files.
  | 'relay_limited'
  /// Introduces the two sides and then steps aside. Works only when they can
  /// reach each other directly.
  | 'no_relay'

export interface SharedNode {
  /// A peer URI the core can dial, e.g. `tcp://host:11010`.
  url: string
  /// Operator and remark, shown so a choice is an informed one.
  label: string
  /// What it will do for traffic, not just for introductions.
  relay: RelayKind
  /// Confirmed by the two-instance test described above.
  verified: boolean
}

/// Whether a node can carry traffic when the two ends cannot punch through.
export function carriesTraffic(kind: RelayKind): boolean {
  return kind !== 'no_relay'
}

/// Order for dialling: a node that both introduces and carries first, a
/// throughput-capped one next, and an introductions-only one last. When direct
/// punching fails, the last kind is the one that leaves the link looking up but
/// dead, so it is tried only after the others.
const RELAY_ORDER: readonly RelayKind[] = ['relay', 'relay_limited', 'no_relay']

/// Order is by measured reliability in testing; tcp first because a UDP shared
/// node depends on the path in a way TCP does not.
export const DEFAULT_SHARED_NODES: readonly SharedNode[] = [
  { url: 'tcp://et1.fuis.top:11010', label: '饭小米 · 火山云', relay: 'relay', verified: true },
  { url: 'tcp://et-cn-02.kivotos.online:11010', label: '电獭 · 杭州阿里云（限速）', relay: 'relay_limited', verified: true },
  { url: 'tcp://easytier.weiai.org.cn:11010', label: '为爱 · 厦门电信', relay: 'relay', verified: true },
  { url: 'tcp://225284.xyz:11010', label: '海波 · 上海电信', relay: 'relay', verified: true },
  { url: 'tcp://183.230.36.171:11010', label: 'Just the Two of Us · 重庆移动', relay: 'relay', verified: true },
  { url: 'tcp://et.sumnight.top:11010', label: '夏夜 · 上海 BGP（限速）', relay: 'relay_limited', verified: true },
  { url: 'wss://et.chinokou.cn', label: 'ChinoKou · edgeone', relay: 'relay', verified: true },
  { url: 'https://et-public.lctn.top/', label: '凉城听暖 · 云南联通（限速）', relay: 'relay_limited', verified: true },
  { url: 'tcp://net.vpspersonxu.xyz:11010', label: 'Ustinian · 杭州阿里云（禁中转）', relay: 'no_relay', verified: true },
  { url: 'wss://et.w0m.top', label: '杭州阿里云 · 阿里云 ESA（禁中转）', relay: 'no_relay', verified: true },
]

const STORAGE_KEY = 'shared_nodes'

const VALID_RELAY_KINDS: readonly RelayKind[] = ['relay', 'relay_limited', 'no_relay']

/// A node read from storage, with anything unrecognised resolved into the most
/// cautious reading: a node whose promise is unknown is treated as one that
/// carries nothing, since promising too little only costs a slower path.
function readRelayKind(value: unknown): RelayKind {
  return VALID_RELAY_KINDS.includes(value as RelayKind) ? (value as RelayKind) : 'no_relay'
}

/// Everything a person may have chosen, defaults included, so the picker can
/// show an edited list without losing the ones it started with.
export function loadSharedNodes(): SharedNode[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw)
      return [...DEFAULT_SHARED_NODES]
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed))
      return [...DEFAULT_SHARED_NODES]
    const nodes = parsed
      .filter((node): node is SharedNode =>
        !!node && typeof node === 'object'
        && typeof (node as SharedNode).url === 'string'
        && (node as SharedNode).url.trim().length > 0)
      .map(node => ({
        url: node.url.trim(),
        label: node.label ?? '',
        relay: readRelayKind(node.relay),
        verified: node.verified === true,
      }))
    // An empty stored list is a choice, not a missing one: the user removed
    // every shared node, so nothing is offered rather than the defaults back.
    return nodes
  }
  catch {
    return [...DEFAULT_SHARED_NODES]
  }
}

export function saveSharedNodes(nodes: SharedNode[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(nodes))
}

/// The preference for joining a network with a shared node at all. Off means the
/// network stays local until an address is filled in by hand.
const ENABLED_KEY = 'shared_nodes_enabled'

export function loadSharedNodesEnabled(): boolean {
  return localStorage.getItem(ENABLED_KEY) !== '0'
}

export function saveSharedNodesEnabled(enabled: boolean) {
  localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0')
}

/// Which shared nodes a config should dial, best first, capped so one unreachable
/// host does not hold up the rest indefinitely.
///
/// Ordering is by what each will do for traffic, not by the order they were
/// listed: a node that also forwards is worth more than one that only introduces,
/// because an introductions-only node leaves the link looking up while carrying
/// nothing as soon as a direct path cannot be punched.
export function pickSharedNodes(nodes: SharedNode[], limit = 3): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const ordered = [...nodes].sort(
    (left, right) => RELAY_ORDER.indexOf(left.relay) - RELAY_ORDER.indexOf(right.relay),
  )
  for (const node of ordered) {
    const url = node.url.trim()
    if (!url || seen.has(url))
      continue
    seen.add(url)
    out.push(url)
    if (out.length >= limit)
      break
  }
  return out
}

/// Whether the chosen nodes include at least one that can carry traffic, which
/// the card warns about when they cannot: discovery alone is not a connection.
export function dialsACarrier(nodes: SharedNode[]): boolean {
  return nodes.some(node => carriesTraffic(node.relay))
}
