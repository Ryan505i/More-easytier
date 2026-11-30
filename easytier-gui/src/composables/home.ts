/** The only fact that decides whether a punch is worth trying. */
export type NatKind = 'open' | 'cone' | 'symmetric' | 'unknown'

export function natKindName(natType: string | number | undefined | null): NatKind {
  const text = (natType ?? '').toString().trim().toLowerCase()
  if (!text || text === 'unknown')
    return 'unknown'
  if (text === 'open internet' || text === 'no pat')
    return 'open'
  if (text.includes('symmetric'))
    return 'symmetric'
  return 'cone'
}
