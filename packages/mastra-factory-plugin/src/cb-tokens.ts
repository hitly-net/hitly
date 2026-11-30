import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Per-approval resume-callback bearer tokens (cbAuthToken).
 *
 * The plugin generates a random bearer at approval-create time and sends it
 * to HITLy, which echoes it back on every resume callback. Verification
 * compares a SHA-256 hash of the presented bearer against the stored hash,
 * so durable storage never holds a usable credential — only something an
 * attacker who reads the row still cannot replay.
 */
export function hashCbToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Constant-time comparison of a presented bearer against a stored SHA-256 hex hash. */
export function cbTokenMatches(token: string, tokenHash: string | null | undefined): boolean {
  if (!token || !tokenHash) return false
  const a = Buffer.from(hashCbToken(token), 'hex')
  const b = Buffer.from(tokenHash, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Durable lookup of per-approval callback-bearer hashes, keyed by HITLy
 * approval id. Implementations store ONLY the SHA-256 hash produced by
 * {@link hashCbToken}; the plaintext token exists solely in the create
 * request. Storage failures must degrade to memory-only, never throw into
 * the tool pipeline or a resume callback.
 */
export interface CbTokenStore {
  /** Record the hash for an approval. `orgId` enables durable persistence where the host requires it. */
  remember(approvalId: string, tokenHash: string, orgId?: string): Promise<void>
  /** The stored SHA-256 hex hash for an approval, or null if unknown. */
  lookupHash(approvalId: string): Promise<string | null>
  /** Drop an approval's token once its item is closed (cancel, settle, reconcile). */
  forget(approvalId: string): Promise<void>
}

export const DEFAULT_CB_TOKEN_MAX = 2000

/**
 * Process-local token memory — the default store, and the fallback whenever
 * Factory storage is unavailable. Correct within one process; the Factory
 * host wires a durable store (see `factory-seams.ts`) so a resume callback —
 * including HITLy's Retry Resume of a `failed_resume` approval — still
 * authenticates after a restart (hitly-net/hitly#224).
 */
export function createMemoryCbTokenStore(max: number = DEFAULT_CB_TOKEN_MAX): CbTokenStore {
  const hashes = new Map<string, string>()
  return {
    async remember(approvalId, tokenHash) {
      hashes.delete(approvalId)
      hashes.set(approvalId, tokenHash)
      while (hashes.size > max) {
        const oldest = hashes.keys().next()
        if (oldest.done) break
        hashes.delete(oldest.value)
      }
    },
    async lookupHash(approvalId) {
      const hash = hashes.get(approvalId)
      if (hash) {
        // Refresh recency on read so an actively-decided approval is never
        // evicted while the Map is at capacity.
        hashes.delete(approvalId)
        hashes.set(approvalId, hash)
      }
      return hash ?? null
    },
    async forget(approvalId) {
      hashes.delete(approvalId)
    },
  }
}
