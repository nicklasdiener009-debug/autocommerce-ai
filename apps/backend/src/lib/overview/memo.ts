/**
 * Short-TTL per-key memo (L5). Only successful reads are kept; a failed read
 * is dropped so the next request retries. `now` is injectable for tests.
 */
export function ttlMemo<T>(ttlMs: number, now: () => number = Date.now) {
  const entries = new Map<string, { at: number; value: Promise<T> }>()
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      const hit = entries.get(key)
      if (hit && now() - hit.at < ttlMs) return hit.value
      const value = load()
      const entry = { at: now(), value }
      entries.set(key, entry)
      value.catch(() => {
        if (entries.get(key) === entry) entries.delete(key)
      })
      return value
    },
    clear() {
      entries.clear()
    },
  }
}
