import { describe, expect, it } from 'vitest'
import {
  describesThisDevice,
  firstPrivateIpv4,
  isUsablePublicIp,
  listenerPort,
  probeBestEndpoint,
} from './own_endpoint'

/// A node shaped like what the core serializes, so the readers are exercised
/// against the real nesting rather than a convenient one.
function node(ipv4: number, listeners: unknown[], interfaceIpv4s: unknown[] = []) {
  return {
    listeners,
    ips: {
      public_ipv4: { addr: ipv4 },
      interface_ipv4s: interfaceIpv4s,
    },
  }
}

describe('listenerPort', () => {
  it('reads a port from a listener object', () => {
    expect(listenerPort(node(0, [{ url: 'tcp://0.0.0.0:11010' }]))).toBe(11010)
  })

  it('reads a port from a plain string listener', () => {
    expect(listenerPort(node(0, ['udp://1.2.3.4:22022']))).toBe(22022)
  })

  it('skips entries that name no usable port', () => {
    expect(listenerPort(node(0, [{ url: 'tcp://0.0.0.0:notaport' }, { url: 'tcp://0.0.0.0:11010' }]))).toBe(11010)
    expect(listenerPort(node(0, []))).toBeUndefined()
    expect(listenerPort({})).toBeUndefined()
  })
})

describe('firstPrivateIpv4', () => {
  it('picks the LAN address out of a list with a public one in it', () => {
    const n = node(0, [], [{ addr: 3452816845 }, { addr: 3232235785 }])

    // 192.168.1.9 rather than the 205.x that comes first.
    expect(firstPrivateIpv4(n)).toBe('192.168.1.9')
  })

  it('accepts every private range', () => {
    expect(firstPrivateIpv4(node(0, [], [{ addr: 167772161 }]))).toBe('10.0.0.1')
    expect(firstPrivateIpv4(node(0, [], [{ addr: 2886729730 }]))).toBe('172.16.0.2')
    expect(firstPrivateIpv4(node(0, [], [{ addr: 3232235521 }]))).toBe('192.168.0.1')
  })

  it('has nothing to offer on mobile data', () => {
    // A public address is not a LAN one; a code without a LAN half is still whole.
    expect(firstPrivateIpv4(node(0, [], [{ addr: 2030000000 }]))).toBe('')
    expect(firstPrivateIpv4({})).toBe('')
  })
})

describe('describesThisDevice', () => {
  it('needs a public address and a port before a code can be made', () => {
    expect(describesThisDevice({ instanceId: 'x', publicIp: '1.2.3.4', port: 11010, privateIp: '' })).toBe(true)
  })

  it('rejects a probe that has not answered yet', () => {
    // Writing a code from this would produce one nobody can punch at.
    expect(describesThisDevice({ instanceId: 'x', publicIp: '', port: 11010, privateIp: '' })).toBe(false)
    expect(describesThisDevice({ instanceId: 'x', publicIp: '1.2.3.4', port: 0, privateIp: '' })).toBe(false)
    expect(describesThisDevice(undefined)).toBe(false)
  })
})

describe('probeBestEndpoint', () => {
  const fakeApi = (infos: Record<string, unknown>, running: string[]) => ({
    list_network_instance_ids: async () => ({ running_inst_ids: running, disabled_inst_ids: [] }),
    get_network_info: async (id: string) => (infos[id] ? { my_node_info: infos[id] } : undefined),
  }) as never

  it('prefers the instance the user just made', async () => {
    const api = fakeApi({
      mine: node(2030000001, [{ url: 'tcp://0.0.0.0:11010' }]),
      other: node(2030000002, [{ url: 'tcp://0.0.0.0:22022' }]),
    }, ['other', 'mine'])

    const probed = await probeBestEndpoint(api, 'mine')

    expect(probed?.instanceId).toBe('mine')
  })

  it('skips an instance whose public address has not been probed yet', async () => {
    const api = fakeApi({
      waiting: node(0, [{ url: 'tcp://0.0.0.0:11010' }]),
      ready: node(2030000002, [{ url: 'tcp://0.0.0.0:22022' }]),
    }, ['waiting', 'ready'])

    const probed = await probeBestEndpoint(api)

    // A code from `waiting` could not be punched at, so `ready` wins.
    expect(probed?.instanceId).toBe('ready')
  })

  it('keeps a partial result when nothing is fully ready', async () => {
    const api = fakeApi({
      waiting: node(0, [{ url: 'tcp://0.0.0.0:11010' }]),
    }, ['waiting'])

    const probed = await probeBestEndpoint(api)

    // The instance id and port are still worth showing: they are what a punch uses.
    expect(probed?.instanceId).toBe('waiting')
    expect(probed?.port).toBe(11010)
  })

  it('offers nothing when no instance answers', async () => {
    const api = fakeApi({}, [])

    expect(await probeBestEndpoint(api)).toBeUndefined()
  })
})

describe('isUsablePublicIp', () => {
  it('accepts a routable address', () => {
    expect(isUsablePublicIp('203.0.113.7')).toBe(true)
    expect(isUsablePublicIp('121.227.100.161')).toBe(true)
  })

  it('refuses what an unanswered probe serializes as', () => {
    // This is the value the test above caught being treated as an address.
    expect(isUsablePublicIp('0.0.0.0')).toBe(false)
    expect(isUsablePublicIp('')).toBe(false)
  })

  it('refuses addresses a peer could never dial', () => {
    expect(isUsablePublicIp('127.0.0.1')).toBe(false)
    expect(isUsablePublicIp('10.0.0.1')).toBe(false)
    expect(isUsablePublicIp('192.168.1.9')).toBe(false)
    expect(isUsablePublicIp('172.16.0.1')).toBe(false)
    expect(isUsablePublicIp('169.254.1.1')).toBe(false)
    expect(isUsablePublicIp('224.0.0.1')).toBe(false)
  })

  it('refuses text that is not four octets', () => {
    expect(isUsablePublicIp('203.0.113')).toBe(false)
    expect(isUsablePublicIp('203.0.113.7.8')).toBe(false)
    expect(isUsablePublicIp('203.0.113.999')).toBe(false)
    expect(isUsablePublicIp('not.an.ip.addr')).toBe(false)
  })
})
