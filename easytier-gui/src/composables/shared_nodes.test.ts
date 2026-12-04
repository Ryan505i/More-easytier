import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  carriesTraffic,
  DEFAULT_SHARED_NODES,
  dialsACarrier,
  loadSharedNodes,
  loadSharedNodesEnabled,
  pickSharedNodes,
  saveSharedNodes,
  saveSharedNodesEnabled,
} from './shared_nodes'

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
})

describe('shared node defaults', () => {
  it('offers a starting list when nothing was chosen', () => {
    expect(loadSharedNodes()).toEqual([...DEFAULT_SHARED_NODES])
  })

  it('starts enabled, because a network without one cannot be reached', () => {
    expect(loadSharedNodesEnabled()).toBe(true)
  })

  it('keeps every shipped default dialable', () => {
    for (const node of DEFAULT_SHARED_NODES)
      expect(node.url).toMatch(/^(tcp|udp|ws|wss|https?):\/\//)
  })

  it('ships at least one node that can carry traffic', () => {
    // An introductions-only list would leave a CGNAT-to-CGNAT pair looking
    // connected while nothing gets through.
    expect(dialsACarrier([...DEFAULT_SHARED_NODES])).toBe(true)
  })
})

describe('the three relay kinds', () => {
  it('separates discovery from carriage', () => {
    expect(carriesTraffic('relay')).toBe(true)
    expect(carriesTraffic('relay_limited')).toBe(true)
    // The one that matters: it introduces the two sides, then steps aside.
    expect(carriesTraffic('no_relay')).toBe(false)
  })

  it('dials a forwarding node before an introductions-only one', () => {
    const picked = pickSharedNodes([
      { url: 'tcp://intros-only:11010', label: '', relay: 'no_relay', verified: true },
      { url: 'tcp://capped:11010', label: '', relay: 'relay_limited', verified: true },
      { url: 'tcp://full:11010', label: '', relay: 'relay', verified: true },
    ])

    expect(picked).toEqual(['tcp://full:11010', 'tcp://capped:11010', 'tcp://intros-only:11010'])
  })

  it('reports a list of only introductions-only nodes as carrying nothing', () => {
    const onlyIntro = [{ url: 'tcp://x:11010', label: '', relay: 'no_relay' as const, verified: true }]

    expect(dialsACarrier(onlyIntro)).toBe(false)
  })
})

describe('an edited list', () => {
  it('is what gets offered next time', () => {
    const own = [{ url: 'tcp://my.server:11010', label: 'mine', relay: 'relay' as const, verified: false }]
    saveSharedNodes(own)

    expect(loadSharedNodes()).toEqual(own)
  })

  it('survives a list with an empty entry in it', () => {
    storage.set('shared_nodes', JSON.stringify([
      { url: 'tcp://good:11010', label: 'good', relay: 'relay', verified: true },
      { url: '   ', label: 'blank', relay: 'relay', verified: false },
    ]))

    expect(loadSharedNodes()).toEqual([
      { url: 'tcp://good:11010', label: 'good', relay: 'relay', verified: true },
    ])
  })

  it('treats removing every node as a choice, not as a missing list', () => {
    // Handing the defaults back here would silently re-enable what was turned off.
    saveSharedNodes([])

    expect(loadSharedNodes()).toEqual([])
  })

  it('falls back to the defaults on a corrupted list', () => {
    storage.set('shared_nodes', 'not json')

    expect(loadSharedNodes()).toEqual([...DEFAULT_SHARED_NODES])
  })

  it('reads an entry saved before relay kinds existed as carrying nothing', () => {
    // Promising too little only costs a slower path; promising too much makes a
    // dead link look alive.
    storage.set('shared_nodes', JSON.stringify([{ url: 'tcp://old:11010', label: 'old', verified: true }]))

    expect(loadSharedNodes()).toEqual([
      { url: 'tcp://old:11010', label: 'old', relay: 'no_relay', verified: true },
    ])
  })
})

describe('the enabled flag', () => {
  it('remembers being turned off', () => {
    saveSharedNodesEnabled(false)

    expect(loadSharedNodesEnabled()).toBe(false)
  })

  it('remembers being turned back on', () => {
    saveSharedNodesEnabled(false)
    saveSharedNodesEnabled(true)

    expect(loadSharedNodesEnabled()).toBe(true)
  })
})

describe('pickSharedNodes', () => {
  it('caps how many are dialled at once', () => {
    expect(pickSharedNodes([...DEFAULT_SHARED_NODES])).toHaveLength(3)
  })

  it('drops duplicates so one host is not dialled twice', () => {
    const picked = pickSharedNodes([
      { url: 'tcp://a:11010', label: '', relay: 'relay' as const, verified: true },
      { url: 'tcp://a:11010', label: '', relay: 'relay' as const, verified: true },
      { url: 'tcp://b:11010', label: '', relay: 'relay' as const, verified: true },
    ])

    expect(picked).toEqual(['tcp://a:11010', 'tcp://b:11010'])
  })

  it('offers nothing when everything was removed', () => {
    expect(pickSharedNodes([])).toEqual([])
  })
})
