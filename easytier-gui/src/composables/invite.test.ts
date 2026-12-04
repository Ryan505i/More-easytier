import { describe, expect, it } from 'vitest'
import { buildInvite, looksLikeInvite, normalizePeerUri, parseInvite } from './invite'

describe('normalizePeerUri', () => {
  it('adds the scheme a bare address is missing', () => {
    // The core parses this with url::Url, which reads "203.0.113.7" as a scheme.
    expect(normalizePeerUri('203.0.113.7:11010')).toBe('tcp://203.0.113.7:11010')
    expect(normalizePeerUri('203.0.113.7 11010')).toBe('tcp://203.0.113.7:11010')
  })

  it('leaves an address that already names its scheme alone', () => {
    expect(normalizePeerUri('udp://203.0.113.7:11010')).toBe('udp://203.0.113.7:11010')
    expect(normalizePeerUri('tcp://example.com:11010')).toBe('tcp://example.com:11010')
  })

  it('treats an empty address as absent rather than inventing one', () => {
    expect(normalizePeerUri('   ')).toBe('')
  })
})

describe('invite roundtrip', () => {
  it('reads back everything it wrote', () => {
    const invite = { networkName: 'office', networkSecret: 'hunter2', address: 'tcp://203.0.113.7:11010' }

    expect(parseInvite(buildInvite(invite))).toEqual(invite)
  })

  it('carries no address when the sender could not learn one', () => {
    const invite = { networkName: 'office', networkSecret: 'hunter2', address: '' }

    expect(parseInvite(buildInvite(invite))).toEqual(invite)
  })

  it('refuses text that does not hold both a name and a secret', () => {
    expect(parseInvite('Network name: office')).toBeUndefined()
    expect(parseInvite('hello there')).toBeUndefined()
    expect(parseInvite('')).toBeUndefined()
  })
})

describe('tolerance for a hand-edited invite', () => {
  it('accepts the labels in either language', () => {
    const parsed = parseInvite('网络名称: 办公室\n网络密码: hunter2\n本机地址: 203.0.113.7:11010')

    expect(parsed).toEqual({ networkName: '办公室', networkSecret: 'hunter2', address: 'tcp://203.0.113.7:11010' })
  })

  it('keeps parsing when the sender added a note of their own', () => {
    const parsed = parseInvite([
      'hey, join this:',
      'Network name: office',
      'Network secret: hunter2',
      'shot at 9am',
    ].join('\n'))

    expect(parsed).toEqual({ networkName: 'office', networkSecret: 'hunter2', address: '' })
  })

  it('does not mistake a renamed network for a missing one', () => {
    expect(parseInvite('Network name: office\nNetwork secret: ')).toBeUndefined()
  })
})

describe('looksLikeInvite', () => {
  it('agrees with parseInvite about what can be joined', () => {
    const good = buildInvite({ networkName: 'office', networkSecret: 'hunter2', address: '' })

    expect(looksLikeInvite(good)).toBe(true)
    expect(looksLikeInvite('Network name: office')).toBe(false)
  })
})
