/**
 * Launch candidates (AG-007-23): products of the catalogue that can still be
 * launched in one store, so the admin launch screen lists a product before it
 * has a validation run. Read only; the rules of validation and publication
 * stay where they are. A candidate is a supplier link with a Medusa product
 * that research has evaluated (state 4 or later) and that is not live in the
 * store now.
 */

export const CANDIDATE_MIN_STATE = 4
/** Links read per round, and rounds per request: a request stays bounded. */
const CHUNK = 50
const MAX_ROUNDS = 6

export type CandidatePorts = {
  /** Links with a product, ordered by id. */
  listLinks(page: {
    skip: number
    take: number
  }): Promise<{ id: string; product_id: string | null }[]>
  states(link_ids: string[]): Promise<Map<string, number>>
  /** Of these links, the ones the store publishes now: one store-scoped read. */
  liveLinks(link_ids: string[], store_id: string): Promise<Set<string>>
}

export type Candidate = {
  link_id: string
  product_id: string
  lifecycle_state: number
}

export type CandidatePage = {
  candidates: Candidate[]
  /** Position to continue from, or null when the catalogue is read to its end. */
  next_offset: number | null
}

export async function listCandidates(
  ports: CandidatePorts,
  store_id: string,
  page: { limit: number; offset: number }
): Promise<CandidatePage> {
  const out: Candidate[] = []
  let offset = page.offset
  for (let round = 0; round < MAX_ROUNDS && out.length < page.limit; round++) {
    const links = await ports.listLinks({ skip: offset, take: CHUNK })
    if (links.length === 0) return { candidates: out, next_offset: null }
    const states = await ports.states(
      links.filter((l) => l.product_id).map((l) => l.id)
    )
    const evaluated = (l: { id: string; product_id: string | null }) =>
      !!l.product_id && (states.get(l.id) ?? 0) >= CANDIDATE_MIN_STATE
    const ids = links.filter(evaluated).map((l) => l.id)
    // One store-scoped read per chunk, never one per link.
    const live = ids.length
      ? await ports.liveLinks(ids, store_id)
      : new Set<string>()
    let used = 0
    for (const l of links) {
      if (out.length >= page.limit) break
      used++
      const s = states.get(l.id)
      if (!l.product_id || s === undefined || !evaluated(l) || live.has(l.id))
        continue
      out.push({ link_id: l.id, product_id: l.product_id, lifecycle_state: s })
    }
    // A full page can stop inside the chunk: continue right after the last link read.
    offset += used
    if (used === links.length && links.length < CHUNK)
      return { candidates: out, next_offset: null }
  }
  return { candidates: out, next_offset: offset }
}
