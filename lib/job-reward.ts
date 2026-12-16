/**
 * The reward a new job starts at: about $2 worth of sats, so it keeps pace
 * with the price of bitcoin. Always rounded UP to the next 500 sats (the
 * +/- step on the posting screen), so it's a round number a little over $2.
 */
export const DEFAULT_JOB_REWARD_USD = 2
export const JOB_REWARD_STEP_SATS = 500
/** Until the price has loaded (or if it can't be): about $2 at ~$40k */
export const FALLBACK_JOB_REWARD_SATS = 5000

export function defaultJobRewardSats(btcPriceUsd: number | null | undefined): number {
  if (!btcPriceUsd || !Number.isFinite(btcPriceUsd) || btcPriceUsd <= 0) return FALLBACK_JOB_REWARD_SATS
  // Whole sats first: float noise (2000.0000000000002) mustn't push an exact
  // multiple of 500 up a step
  const sats = Math.ceil((DEFAULT_JOB_REWARD_USD / btcPriceUsd) * 100_000_000 - 1e-6)
  return Math.max(JOB_REWARD_STEP_SATS, Math.ceil(sats / JOB_REWARD_STEP_SATS) * JOB_REWARD_STEP_SATS)
}
