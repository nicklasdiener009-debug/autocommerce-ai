import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useState } from "react"
import { acRequest, acRequestOrThrow, type AcRequest, type AcResult } from "./ac-api"
import { checkCapability, probeRequest, type Wave2Area } from "./ac-capability"
import { queryKey } from "./ac-requests"
import { readStoredScope, writeStoredScope } from "./ac-scope"

/**
 * Data hooks of the control centre. Reads use the admin's query client with
 * a short stale time (governance pauses must show within seconds, 6.5).
 * Controls invalidate every `ac` query after an answer, so the page always
 * re-reads the backend instead of guessing the new state.
 */

export function useAcQuery<T>(req: AcRequest | null, opts: { refetchMs?: number } = {}) {
  return useQuery<T, Error>({
    queryKey: req ? queryKey(req) : ["ac", "disabled"],
    queryFn: () => acRequestOrThrow<T>(req as AcRequest),
    enabled: !!req,
    staleTime: 5_000,
    refetchInterval: opts.refetchMs,
    retry: false,
  })
}

export function useAcAction<T = unknown>() {
  const client = useQueryClient()
  return useMutation<AcResult<T>, Error, AcRequest>({
    mutationFn: (req) => acRequest<T>(req),
    onSettled: () => client.invalidateQueries({ queryKey: ["ac"] }),
  })
}

export function useCapability(area: Wave2Area, storeId?: string) {
  const req = probeRequest(area, storeId)
  return useQuery({
    queryKey: ["ac", "capability", ...queryKey(req)],
    queryFn: () => checkCapability(req),
    staleTime: 30_000,
    retry: false,
  })
}

/** The selected store scope, kept in this browser only. */
export function useStoreScope(): [string | null, (v: string | null) => void] {
  const [scope, setScope] = useState<string | null>(() => readStoredScope(safeStorage()))
  useEffect(() => {
    const onStorage = () => setScope(readStoredScope(safeStorage()))
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])
  const set = useCallback((v: string | null) => {
    writeStoredScope(safeStorage(), v)
    setScope(v)
  }, [])
  return [scope, set]
}

function safeStorage(): Storage | undefined {
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}
