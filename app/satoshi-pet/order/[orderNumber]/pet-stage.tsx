import type { CSSProperties, ReactNode } from "react"
import "./order.css"

/**
 * The order page's pet stage: the landing page's devices (the big orange pet
 * with the purple and green ones beside it), the coin and the white pop-up
 * bubble. CSS-only motion (order.css), all of it off under
 * prefers-reduced-motion. Decorative: the page's heading and status text say
 * the same thing, so the stage is hidden from screen readers.
 *
 *   waiting  the pet bobs, blinks and wiggles while coins drop into it
 *   happy    the pet's happy face, hopping; `celebrate` adds a burst of
 *            confetti and coins (once, when it mounts)
 */
export type PetMood = "waiting" | "happy"

const CONFETTI_COLORS = ["#f7931a", "#8b5cf6", "#16a34a", "#ffd23f", "#ff6b9a", "#3bb6ff"]

// A fixed spread, so the server and client renders match
const CONFETTI = Array.from({ length: 22 }, (_, i) => {
  const angle = (i / 22) * Math.PI * 2 + (i % 3) * 0.2
  const dist = 92 + ((i * 37) % 60)
  return {
    x: Math.round(Math.cos(angle) * dist * 1.35),
    y: Math.round(Math.sin(angle) * dist - 30),
    r: ((i * 97) % 540) - 270,
    color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
    delay: (i % 4) * 0.06,
    round: i % 5 === 0,
  }
})
const BURST_COINS = [
  { x: -120, y: -70 },
  { x: 118, y: -84 },
  { x: -60, y: -112 },
  { x: 70, y: -120 },
  { x: 150, y: 10 },
  { x: -150, y: 18 },
]

export function PetStage({
  mood,
  note,
  noteIcon = "coin",
  celebrate = false,
  compact = false,
}: {
  mood: PetMood
  /** Text for the white pop-up bubble above the pet */
  note: ReactNode
  noteIcon?: "coin" | "heart" | "box"
  celebrate?: boolean
  compact?: boolean
}) {
  const happy = mood === "happy"
  return (
    <div
      className={`so-stage ${compact ? "so-compact" : ""} ${happy ? "so-happy" : "so-waiting"}`}
      aria-hidden="true"
      data-testid="pet-stage"
      data-mood={mood}
    >
      <div className="so-blob" />

      <div className="so-side so-side-a">
        <svg viewBox="0 0 150 104">
          <rect x="4" y="4" width="142" height="96" rx="32" fill="#8b5cf6" stroke="#1F1A3D" strokeWidth="5" />
          <rect x="28" y="22" width="76" height="56" rx="10" fill="#1F1A3D" />
          {happy ? (
            <g fill="none" stroke="#E4D9FF" strokeWidth="4" strokeLinecap="round">
              <path d="M48 48q6-8 12 0M72 48q6-8 12 0" />
              <path d="M56 58q10 10 20 0" />
            </g>
          ) : (
            <>
              <g className="so-eye"><circle cx="54" cy="46" r="5" fill="#E4D9FF" /><circle cx="78" cy="46" r="5" fill="#E4D9FF" /></g>
              <path d="M58 60q8 6 16 0" stroke="#E4D9FF" strokeWidth="4" fill="none" strokeLinecap="round" />
            </>
          )}
          <circle cx="124" cy="30" r="8" fill="#fff" stroke="#1F1A3D" strokeWidth="4" />
        </svg>
      </div>
      <div className="so-side so-side-b">
        <svg viewBox="0 0 140 98">
          <rect x="4" y="4" width="132" height="90" rx="30" fill="#16a34a" stroke="#1F1A3D" strokeWidth="5" />
          <rect x="26" y="20" width="72" height="52" rx="10" fill="#1F1A3D" />
          {happy ? (
            <g fill="none" stroke="#B9F5CC" strokeWidth="4" strokeLinecap="round">
              <path d="M44 44q6-8 12 0M68 44q6-8 12 0" />
              <path d="M52 54q10 10 20 0" />
            </g>
          ) : (
            <>
              <g className="so-eye" style={{ animationDelay: "1.2s" }}><circle cx="50" cy="42" r="5" fill="#B9F5CC" /><circle cx="74" cy="42" r="5" fill="#B9F5CC" /></g>
              <path d="M54 56q8 6 16 0" stroke="#B9F5CC" strokeWidth="4" fill="none" strokeLinecap="round" />
            </>
          )}
          <circle cx="116" cy="28" r="8" fill="#fff" stroke="#1F1A3D" strokeWidth="4" />
        </svg>
      </div>

      {!happy && (
        <>
          <img className="so-coin" src="/satoshi-pet/v2/coin.png" alt="" />
          <img className="so-coin" src="/satoshi-pet/v2/coin.png" alt="" style={{ animationDelay: "0.8s", translate: "-8px 0" }} />
          <img className="so-coin" src="/satoshi-pet/v2/coin.png" alt="" style={{ animationDelay: "1.6s", translate: "8px 0" }} />
        </>
      )}

      <div className="so-main">
        <div>
          <svg viewBox="0 0 330 250">
            <circle cx="282" cy="30" r="22" fill="none" stroke="#1F1A3D" strokeWidth="7" />
            <path d="M270 50l-12 22" stroke="#1F1A3D" strokeWidth="7" strokeLinecap="round" />
            <rect x="10" y="66" width="290" height="176" rx="58" fill="#f7931a" stroke="#1F1A3D" strokeWidth="6" />
            <rect x="56" y="98" width="160" height="112" rx="18" fill="#1F1A3D" />
            {happy ? (
              <g>
                <path d="M98 154q14-20 28 0M146 154q14-20 28 0" stroke="#FFE2BD" strokeWidth="8" fill="none" strokeLinecap="round" />
                <path d="M112 168q24 30 48 0z" fill="#FFE2BD" stroke="#FFE2BD" strokeWidth="6" strokeLinejoin="round" />
                <ellipse cx="88" cy="176" rx="11" ry="7" fill="#ff8fa3" opacity="0.75" />
                <ellipse cx="184" cy="176" rx="11" ry="7" fill="#ff8fa3" opacity="0.75" />
              </g>
            ) : (
              <g>
                <g className="so-eye"><circle cx="112" cy="146" r="8" fill="#FFE2BD" /><circle cx="160" cy="146" r="8" fill="#FFE2BD" /></g>
                <ellipse className="so-mouth" cx="136" cy="178" rx="11" ry="9" fill="#FFE2BD" />
              </g>
            )}
            <circle cx="258" cy="122" r="14" fill="#fff" stroke="#1F1A3D" strokeWidth="5" />
            <circle cx="258" cy="186" r="7" fill="#1F1A3D" />
          </svg>
        </div>
      </div>

      {happy && celebrate && (
        <div className="so-burst">
          {CONFETTI.map((c, i) => (
            <i
              key={i}
              style={{
                background: c.color,
                borderRadius: c.round ? "50%" : undefined,
                animationDelay: `${c.delay}s`,
                "--x": `${c.x}px`,
                "--y": `${c.y}px`,
                "--r": `${c.r}deg`,
              } as CSSProperties}
            />
          ))}
          {BURST_COINS.map((c, i) => (
            <img
              key={i}
              src="/satoshi-pet/v2/coin.png"
              alt=""
              style={{ animationDelay: `${0.05 + i * 0.05}s`, "--x": `${c.x}px`, "--y": `${c.y}px`, "--r": `${i % 2 ? 200 : -200}deg` } as CSSProperties}
            />
          ))}
        </div>
      )}

      <div className="so-note">
        {noteIcon === "coin" ? (
          <img src="/satoshi-pet/v2/coin.png" alt="" width={26} height={26} />
        ) : noteIcon === "heart" ? (
          <span className="so-note-icon" style={{ background: "#FFE4E6" }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="#e11d48"><path d="M12 21s-7.5-4.6-9.5-9.2C1.1 8.5 3.2 5 6.6 5c2 0 3.6 1.1 4.4 2.6h2C13.8 6.1 15.4 5 17.4 5c3.4 0 5.5 3.5 4.1 6.8C19.5 16.4 12 21 12 21z" /></svg>
          </span>
        ) : (
          <span className="so-note-icon" style={{ background: "#EDE6FF" }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#7c3aed" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" /></svg>
          </span>
        )}
        {note}
      </div>
    </div>
  )
}

/** A small spinning coin, for "Waiting for payment" lines (still under reduced motion) */
export function CoinSpinner({ size = 18 }: { size?: number }) {
  return (
    <img
      className="so-coin-spin"
      src="/satoshi-pet/v2/coin.png"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      style={{ width: size, height: size }}
    />
  )
}
