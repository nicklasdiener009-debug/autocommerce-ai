/**
 * Store scope of the control centre (contract 2.3, 12): the sales channel id
 * until `store_profile` is on main. The choice is a convenience kept in the
 * browser; the backend still filters every query by the scope it receives.
 */
export const SCOPE_STORAGE_KEY = "ac.control-centre.store_id"

const ID = /^[A-Za-z0-9_-]{1,128}$/

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function readStoredScope(
  storage: StorageLike | undefined
): string | null {
  try {
    const v = storage?.getItem(SCOPE_STORAGE_KEY) ?? null
    return v && ID.test(v) ? v : null
  } catch {
    return null
  }
}

export function writeStoredScope(
  storage: StorageLike | undefined,
  v: string | null
): void {
  try {
    if (v && ID.test(v)) storage?.setItem(SCOPE_STORAGE_KEY, v)
    else storage?.removeItem(SCOPE_STORAGE_KEY)
  } catch {
    // storage unavailable (private mode): the scope lives for this page only
  }
}
