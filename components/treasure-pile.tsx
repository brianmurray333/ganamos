/**
 * A pile of bitcoin coins along the bottom of an open post: the reward as
 * treasure. U-shaped (heaped at both sides, low in the middle), with a few
 * soft twinkles. Decoration only: hidden from screen readers, never takes
 * taps, and the twinkles stop for people who ask for reduced motion.
 */

const PILE_H = 185 // px: tall enough for the heaps at the edges
const BASE_W = 390 // the pile is laid out for a phone width, then spread by %

type Coin = { left: number; bottom: number; size: number; rot: number; z: number }

// Deterministic layout (same pile every render, server and client alike)
function layoutCoins(): { coins: Coin[]; sparks: { left: number; bottom: number; delay: number }[] } {
  let seed = 11
  const rnd = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  // Pile height along the width: tallest at the edges, lowest in the middle
  const height = (cx: number) => {
    const t = (cx - BASE_W / 2) / 210
    return 34 + 128 * t * t
  }
  const coins: Coin[] = []
  let col = 0
  for (let cx = -14; cx <= BASE_W + 14; cx += 32, col++) {
    const top = height(cx)
    let row = 0
    // Rows from the floor up; alternate columns sit half a row higher so
    // the coins overlap without gaps
    for (let cy = -12 + (col % 2) * 15; cy < top; cy += 30, row++) {
      const size = Math.round(42 + rnd() * 4)
      coins.push({
        left: ((cx + (rnd() - 0.5) * 4) / BASE_W) * 100,
        bottom: Math.round(cy - size / 2 + (rnd() - 0.5) * 4),
        size,
        rot: Math.round((rnd() - 0.5) * 24),
        z: 60 - row,
      })
    }
  }
  const sparkAt = (x: number, delay: number) => ({ left: (x / BASE_W) * 100, bottom: Math.round(height(x) + 2), delay })
  const sparks = [sparkAt(30, 0), sparkAt(352, 0.6), sparkAt(104, 1.3), sparkAt(282, 1.9), sparkAt(195, 2.5), sparkAt(240, 3.1)]
  return { coins, sparks }
}

const { coins: COINS, sparks: SPARKS } = layoutCoins()

const CSS = `
.treasure-coin{position:absolute;box-sizing:border-box;border-radius:9999px;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800;line-height:1;transform:translateX(-50%);background:radial-gradient(circle at 34% 28%,#ffbd5c,#f7931a 55%,#d9730d);border:2px solid #ffc66e;box-shadow:0 2px 0 #9a3f0a,0 6px 14px rgba(0,0,0,.35)}
.treasure-spark{position:absolute;width:16px;height:16px;margin-left:-8px;opacity:0;animation:treasure-twinkle 3.6s ease-in-out infinite}
@keyframes treasure-twinkle{0%,66%,100%{opacity:0;transform:scale(.3) rotate(0deg)}78%{opacity:1;transform:scale(1) rotate(25deg)}88%{opacity:.4;transform:scale(.6) rotate(40deg)}}
@media (prefers-reduced-motion:reduce){.treasure-spark{animation:none;opacity:.5}}
`

export function TreasurePile({ className = "" }: { className?: string }) {
  return (
    // isolate: the coins' z-indexes (up to 80) stack only among themselves, so
    // sheets and dialogs (z-50) open over the pile, not under it
    <div aria-hidden="true" className={`pointer-events-none relative isolate select-none overflow-hidden ${className}`} style={{ height: PILE_H }}>
      <style>{CSS}</style>
      {/* Soft gold glow behind each heap */}
      <div className="absolute -bottom-40 -left-40 h-[360px] w-[360px] rounded-full bg-[radial-gradient(closest-side,rgba(247,147,26,.2),rgba(247,147,26,0))]" />
      <div className="absolute -bottom-40 -right-40 h-[360px] w-[360px] rounded-full bg-[radial-gradient(closest-side,rgba(247,147,26,.2),rgba(247,147,26,0))]" />
      {COINS.map((c, i) => (
        <div
          key={i}
          className="treasure-coin"
          style={{
            left: `${c.left}%`,
            bottom: c.bottom,
            width: c.size,
            height: c.size,
            fontSize: Math.round(c.size * 0.5),
            zIndex: c.z,
            transform: `translateX(-50%) rotate(${c.rot}deg)`,
          }}
        >
          ₿
        </div>
      ))}
      {SPARKS.map((s, i) => (
        <svg key={i} className="treasure-spark" viewBox="0 0 16 16" style={{ left: `${s.left}%`, bottom: s.bottom, zIndex: 80, animationDelay: `${s.delay}s` }}>
          <path d="M8 0 L9.4 6.6 L16 8 L9.4 9.4 L8 16 L6.6 9.4 L0 8 L6.6 6.6 Z" fill="#fff7e0" />
        </svg>
      ))}
    </div>
  )
}
