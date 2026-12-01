import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { SupplierId, SyncDomain } from "../contract"

/**
 * Run locks (supplier-pipeline.md section 11): Medusa Locking Module (Redis
 * provider when REDIS_URL is set), one key per supplier and domain, lease
 * renewed per page by the same owner.
 */

export const SYNC_LOCK_TTL_SECONDS = 300
export const syncLockKey = (supplierId: SupplierId, domain: SyncDomain) =>
  `supplier-sync:${supplierId}:${domain}`

export class LockContentionError extends Error {
  readonly code = "sync_in_progress"
  constructor() {
    super("another run of this supplier and domain is in progress")
    this.name = "LockContentionError"
  }
}

export class LockUnavailableError extends Error {
  readonly code = "lock_unavailable"
  constructor() {
    super("the sync lock could not be taken (locking service unavailable)")
    this.name = "LockUnavailableError"
  }
}

export interface LockPort {
  /** Takes or renews the lease; throws LockContentionError or LockUnavailableError. */
  acquire(key: string, owner: string, ttlSeconds: number): Promise<void>
  release(key: string, owner: string): Promise<void>
}

/** Lock held by another owner (Redis: CONFLICT; in-memory: message). */
export function isContention(e: unknown): boolean {
  if (e instanceof MedusaError && e.type === MedusaError.Types.CONFLICT)
    return true
  return e instanceof Error && /^Failed to acquire lock/.test(e.message)
}

export function medusaLock(container: MedusaContainer): LockPort {
  const locking = container.resolve(Modules.LOCKING) as any
  return {
    async acquire(key, owner, ttl) {
      try {
        await locking.acquire(key, { ownerId: owner, expire: ttl })
      } catch (e) {
        throw isContention(e)
          ? new LockContentionError()
          : new LockUnavailableError()
      }
    },
    async release(key, owner) {
      await locking.release(key, { ownerId: owner })
    },
  }
}
