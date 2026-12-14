"use client"

/**
 * "Payment received": sats rain down, a check pops in, the amount counts up
 * from 0, then the new balance shows. Used when a Receive invoice is paid.
 * With reduced motion: no rain, the amount shows at once.
 */

import { useEffect, useMemo, useState } from "react"
import { formatSatsValue } from "@/lib/utils"

const COUNT_DELAY_MS = 500
const COUNT_MS = 1400

function useReducedMotion() {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    setReduced(mq.matches)
    const on = () => setReduced(mq.matches)
    mq.addEventListener?.("change", on)
    return () => mq.removeEventListener?.("change", on)
  }, [])
  return reduced
}

/** Counts from 0 to `to` (ease-out), after a short delay */
function useCountUp(to: number, skip: boolean) {
  const [n, setN] = useState(skip ? to : 0)
  useEffect(() => {
    if (skip) {
      setN(to)
      return
    }
    let raf = 0
    const start = performance.now() + COUNT_DELAY_MS
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / COUNT_MS))
      setN(Math.round(to * (1 - Math.pow(1 - t, 3))))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [to, skip])
  return n
}

function Coin({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="19" fill="#f7931a" />
      <circle cx="20" cy="20" r="15" fill="none" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="2" />
      <text x="20" y="27" textAnchor="middle" fontWeight="800" fontSize="20" fill="#ffffff" fontFamily="system-ui, sans-serif">
        ₿
      </text>
    </svg>
  )
}

export function PaymentReceived({
  amount,
  newBalance,
  onDone,
}: {
  /** Sats received */
  amount: number
  /** The account's balance after the payment, once known */
  newBalance?: number | null
  onDone?: () => void
}) {
  const reduced = useReducedMotion()
  const shown = useCountUp(amount, reduced)

  // Coins: fixed positions and timings, so a re-render doesn't reshuffle them
  const drops = useMemo(
    () =>
      Array.from({ length: 22 }, (_, i) => {
        const size = 18 + ((i * 7) % 16)
        return {
          size,
          left: `calc(${(i * 37) % 100}% - ${size / 2}px)`,
          delay: `${((i % 11) * 0.12 + (i > 10 ? 0.5 : 0)).toFixed(2)}s`,
          duration: `${(1.3 + ((i * 13) % 9) / 10).toFixed(2)}s`,
          cw: i % 2 === 1,
        }
      }),
    [],
  )

  return (
    <div className="relative -mx-6 -mb-6 flex min-h-[460px] flex-col items-center overflow-hidden px-6 pb-6 pt-10 text-center">
      {!reduced && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {drops.map((d, i) => (
            <div
              key={i}
              className={`pr-coin ${d.cw ? "pr-cw" : "pr-ccw"}`}
              style={{ left: d.left, width: d.size, height: d.size, animationDelay: d.delay, animationDuration: d.duration }}
            >
              <Coin size={d.size} />
            </div>
          ))}
        </div>
      )}

      <div className="pr-pop flex h-[84px] w-[84px] items-center justify-center rounded-full bg-green-600 shadow-[0_0_0_10px_#dcfce7] dark:shadow-[0_0_0_10px_rgba(22,163,74,0.25)]">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7" />
        </svg>
      </div>

      <p className="pr-rise1 mb-1.5 mt-7 text-base font-semibold text-green-700 dark:text-green-400">Payment received</p>
      {/* Screen readers get the final amount once, not every tick */}
      <p className="sr-only" role="status">
        {formatSatsValue(amount)} added to your balance
      </p>
      <div className="pr-rise2 flex items-baseline gap-2" aria-hidden="true">
        <span className="pr-bump text-[64px] font-extrabold leading-none tracking-[-2px] tabular-nums">+{shown.toLocaleString("en-US")}</span>
        <span className="text-[22px] font-bold text-muted-foreground">sats</span>
      </div>

      {newBalance != null && (
        <div className="pr-rise3 mt-9 flex w-full items-center justify-between rounded-2xl bg-muted px-[18px] py-4 text-[15px]">
          <span className="text-muted-foreground">New balance</span>
          <span className="font-bold tabular-nums">{newBalance.toLocaleString("en-US")} sats</span>
        </div>
      )}

      {onDone && (
        <button
          type="button"
          onClick={onDone}
          className="pr-rise3 relative mt-auto h-[52px] w-full rounded-[14px] bg-green-600 text-base font-bold text-white transition-colors hover:bg-green-700"
        >
          Done
        </button>
      )}

      <style jsx>{`
        @keyframes pr-fallcw {
          0% { transform: translateY(-70px) rotate(0deg); opacity: 0; }
          8% { opacity: 1; }
          85% { opacity: 1; }
          100% { transform: translateY(560px) rotate(320deg); opacity: 0; }
        }
        @keyframes pr-fallccw {
          0% { transform: translateY(-70px) rotate(0deg); opacity: 0; }
          8% { opacity: 1; }
          85% { opacity: 1; }
          100% { transform: translateY(560px) rotate(-280deg); opacity: 0; }
        }
        @keyframes pr-pop {
          0% { transform: scale(0); }
          60% { transform: scale(1.18); }
          100% { transform: scale(1); }
        }
        @keyframes pr-rise {
          0% { opacity: 0; transform: translateY(10px); }
          100% { opacity: 1; transform: none; }
        }
        @keyframes pr-bump {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.06); }
        }
        .pr-coin {
          position: absolute;
          top: 0;
          animation-timing-function: cubic-bezier(0.4, 0.05, 0.8, 0.6);
          animation-fill-mode: both;
        }
        .pr-cw { animation-name: pr-fallcw; }
        .pr-ccw { animation-name: pr-fallccw; }
        .pr-pop { animation: pr-pop 0.5s cubic-bezier(0.2, 0.9, 0.3, 1.3) 0.15s both; }
        .pr-rise1 { animation: pr-rise 0.4s ease 0.35s both; }
        .pr-rise2 { animation: pr-rise 0.4s ease 0.5s both; }
        .pr-rise3 { animation: pr-rise 0.4s ease 2.1s both; }
        .pr-bump { display: inline-block; animation: pr-bump 0.35s ease 1.9s both; }
        @media (prefers-reduced-motion: reduce) {
          .pr-pop, .pr-rise1, .pr-rise2, .pr-rise3, .pr-bump { animation: none; }
        }
      `}</style>
    </div>
  )
}
