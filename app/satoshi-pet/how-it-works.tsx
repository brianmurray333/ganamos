"use client"

/**
 * "How it works" on satoshipet.com: the Ganamos loop (post a job, do it, earn
 * sats, care for the pet, and round again). The whole ring of four stops is
 * revealed as it goes: it starts with step 1 alone, and each time a coin
 * travels on, the path draws itself and the next stop pops in. Earlier stops
 * stay (dimmed), and the pet's screen and the caption show the current step.
 * Round at the end, it starts again from step 1. Clicking a stop jumps to it.
 * Under reduced motion every stop shows, and it moves on only when clicked.
 */
import React, { useCallback, useEffect, useRef, useState } from "react"

const BALOO = "var(--spv-baloo), 'Baloo 2', sans-serif"
const INK = "#1F1A3D"

// Each step: read time, then the coin's trip to the next stop
const STEP_MS = 5600
const MOVE_MS = 700
const RING_R = 230
// Stops clockwise from the top
const STOPS = [
  { x: 320, y: 90 },
  { x: 550, y: 320 },
  { x: 320, y: 550 },
  { x: 90, y: 320 },
]
const RING_LEN = 2 * Math.PI * RING_R
// The path, clockwise from the top stop
const RING_PATH = `M320 ${320 - RING_R}A${RING_R} ${RING_R} 0 1 1 320 ${320 + RING_R}A${RING_R} ${RING_R} 0 1 1 320 ${320 - RING_R}`

function Station({ i, active, shown, color, tint, label, onPick, children }: {
  i: number; active: boolean; shown: boolean; color: string; tint: string; label: string
  onPick: (i: number) => void; children: React.ReactNode
}) {
  const { x, y } = STOPS[i]
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className={`hiw-st${active ? " hiw-st-on" : ""}${shown ? "" : " hiw-st-off"}`} onClick={() => onPick(i)}
        style={{ cursor: "pointer" }} role="button" aria-label={`Step ${i + 1}: ${label}`} aria-pressed={active} aria-hidden={!shown}>
        <circle r="62" fill={tint} />
        <circle r="54" fill="#fff" stroke={color} strokeWidth="6" />
        {children}
        <g transform="translate(0 88)">
          <rect x="-62" y="-20" width="124" height="40" rx="20" fill={color} />
          <circle cx="-40" cy="0" r="13" fill="#fff" />
          <text x="-40" y="6" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="18" fill={color}>{i + 1}</text>
          <text x="12" y="8" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="24" fill="#fff">{label}</text>
        </g>
      </g>
    </g>
  )
}

// What each stop means, shown under the pet while the coin is there
const STEPS: { title: string; lines: [string, string]; color: string }[] = [
  { title: "Post a job", lines: ["Parents add a chore", "and a bitcoin reward"], color: "#15803d" },
  { title: "Do it", lines: ["Kids do the chore", "and snap a photo"], color: "#7c3aed" },
  { title: "Earn sats", lines: ["Once it's approved, sats", "land right on the pet"], color: "#c26a00" },
  { title: "Care for it", lines: ["Spend coins on food", "and games"], color: "#be185d" },
]

const LESSONS: { title: string; line: string; color: string; tint: string; icon: React.ReactNode }[] = [
  {
    title: "Work pays",
    line: "Coins only come from jobs.",
    color: "#15803d",
    tint: "#DCF5E5",
    icon: (
      <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
        <rect x="10" y="8" width="36" height="42" rx="8" fill="#fff" stroke="#15803d" strokeWidth="4" />
        <rect x="20" y="4" width="16" height="9" rx="4" fill="#15803d" />
        <path className="hiw-tick" d="M19 31l7 7 12-14" fill="none" stroke="#16a34a" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    title: "Save or spend",
    line: "Feed it now, or save up.",
    color: "#a35400",
    tint: "#FFE9CC",
    icon: (
      <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
        <path d="M8 26h40v18a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6z" fill="#fff" stroke="#a35400" strokeWidth="4" strokeLinejoin="round" />
        <path d="M22 26v-2a6 6 0 0 1 12 0v2" fill="none" stroke="#a35400" strokeWidth="4" />
        <g className="hiw-drop"><circle cx="28" cy="10" r="7" fill="#f7931a" stroke={INK} strokeWidth="2.5" /></g>
      </svg>
    ),
  },
  {
    title: "Care counts",
    line: "A pet that needs them.",
    color: "#be185d",
    tint: "#FFE1EC",
    icon: (
      <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
        <path className="hiw-beat" d="M28 47S8 35 8 21a10 10 0 0 1 20-3 10 10 0 0 1 20 3c0 14-20 26-20 26z" fill="#FF7AA8" stroke="#be185d" strokeWidth="4" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    title: "Real bitcoin",
    line: "Real sats, in their own wallet.",
    color: "#6d28d9",
    tint: "#EDE6FF",
    icon: (
      <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
        <g className="hiw-spin">
          <circle cx="28" cy="28" r="22" fill="#f7931a" stroke={INK} strokeWidth="4" />
          <text x="28" y="38" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="28" fill="#fff">₿</text>
        </g>
      </svg>
    ),
  },
]

export function HowItWorks({ ganamosHref }: { ganamosHref: string }) {
  return (
    <section id="how" style={{ background: "#FFFFFF", borderRadius: "56px 56px 0 0", marginTop: "32px", padding: "72px 24px 24px" }}>
      <div style={{ maxWidth: "1200px", margin: "0 auto", textAlign: "center" }}>
        <span style={{ display: "inline-block", background: "#FFE9CC", color: "#a35400", fontWeight: "800", borderRadius: "999px", padding: "6px 16px", marginBottom: "14px" }}>How it works</span>
        <h2 className="spv-h2 hiw-h2" style={{ fontFamily: BALOO, fontWeight: "800", fontSize: "48px", lineHeight: "1.05", margin: "0 auto 14px" }}>
          <span style={{ whiteSpace: "nowrap" }}>Real chores. Real bitcoin.</span><br />
          <span style={{ whiteSpace: "nowrap", color: "#f7931a" }}>A pet that needs them.</span>
        </h2>
        <p className="hiw-intro" style={{ fontSize: "clamp(12px, 3.6vw, 19px)", lineHeight: "1.5", margin: "0 auto", whiteSpace: "nowrap", color: "#4A4566" }}>
          Parents post chores on <strong>Ganamos</strong>. Kids earn bitcoin.
        </p>

        <Loop />

        <div className="hiw-lessons" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "16px", marginTop: "28px", textAlign: "left" }}>
          {LESSONS.map((l) => (
            <div key={l.title} style={{ background: l.tint, borderRadius: "28px", padding: "18px 20px", display: "flex", alignItems: "center", gap: "14px" }}>
              <span style={{ flex: "none", width: "64px", height: "64px", borderRadius: "20px", background: "#fff", display: "grid", placeItems: "center" }}>{l.icon}</span>
              <span>
                <span style={{ display: "block", fontFamily: BALOO, fontWeight: "800", fontSize: "23px", lineHeight: "1.1", color: l.color }}>{l.title}</span>
                <span style={{ display: "block", fontSize: "16px", lineHeight: "1.4", marginTop: "2px" }}>{l.line}</span>
              </span>
            </div>
          ))}
        </div>

        <div className="hiw-band" style={{ marginTop: "22px", background: INK, color: "#fff", borderRadius: "36px", padding: "26px", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: "14px 18px" }}>
          <span className="hiw-bubble" style={{ background: "#fff", color: INK, borderRadius: "22px 22px 22px 6px", padding: "10px 16px", fontWeight: "800" }}>
            Parents: “Rake the leaves, 5,000 sats”
          </span>
          <span className="hiw-bubble" style={{ background: "#16a34a", color: "#fff", borderRadius: "22px 22px 6px 22px", padding: "10px 16px", fontWeight: "800", animationDelay: "1.2s" }}>
            Kids: “Done!”
          </span>
          <span style={{ fontFamily: BALOO, fontWeight: "800", fontSize: "26px", flexBasis: "100%", lineHeight: "1.15" }}>
            Fun to post. Fun to finish.
          </span>
          <a href={ganamosHref} style={{ background: "#f7931a", color: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "18px", padding: "13px 26px", borderRadius: "999px" }}>
            Meet Ganamos →
          </a>
        </div>
      </div>
    </section>
  )
}

function Loop() {
  const [step, setStep] = useState(0)
  const stepRef = useRef(0)
  const startRef = useRef(0)
  const [reduced, setReduced] = useState(false)
  const track = useRef<SVGPathElement | null>(null)
  const coin = useRef<SVGGElement | null>(null)
  const box = useRef<HTMLDivElement | null>(null)

  const go = useCallback((i: number) => {
    stepRef.current = i
    startRef.current = performance.now()
    setStep(i)
  }, [])

  useEffect(() => {
    let reduce = false
    try { reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches } catch {}
    if (reduce) { setReduced(true); return }
    let raf = 0
    let visible = false
    let seen = false
    let last = performance.now()
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      // Off screen: hold the countdown where it is
      if (!visible) { startRef.current += now - last; last = now; return }
      last = now
      let el = now - startRef.current
      if (el >= STEP_MS) {
        const next = (stepRef.current + 1) % STOPS.length
        stepRef.current = next
        startRef.current = now
        setStep(next)
        el = 0
      }
      const i = stepRef.current
      const read = STEP_MS - MOVE_MS
      const t = el < read ? 0 : (el - read) / MOVE_MS
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      // the path drawn so far: up to this stop, then on behind the coin
      if (track.current) track.current.setAttribute("stroke-dashoffset", String(RING_LEN * (1 - (i + ease) / STOPS.length)))
      const c = coin.current
      if (c) {
        if (el < read) { c.style.opacity = "0"; return }
        const ang = ((-90 + 90 * i + 90 * ease) * Math.PI) / 180
        c.style.opacity = "1"
        c.setAttribute("transform", `translate(${320 + RING_R * Math.cos(ang)} ${320 + RING_R * Math.sin(ang)})`)
      }
    }
    // Start on step 1 when the loop scrolls into view, and pause while it's off screen
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting
      if (visible && !seen) { seen = true; startRef.current = performance.now() }
    }, { threshold: 0.4 })
    if (box.current) io.observe(box.current)
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); io.disconnect() }
  }, [])

  const st = STEPS[step]
  return (
    <div ref={box} className="hiw-loop" style={{ maxWidth: "620px", margin: "28px auto 0" }}>
      <svg viewBox="0 0 640 670" width="100%" role="group"
        aria-label="The Ganamos loop. 1 Post a job: parents add a chore and a bitcoin reward. 2 Do it: kids do the chore and snap a photo. 3 Earn sats: once it is approved, sats land right on the pet. 4 Care for it: spend coins on food and games. Then round it goes again.">
        {/* the path, drawn as the coin travels it (a dashed line in a soft band) */}
        <mask id="hiw-drawn">
          <path ref={track} d={RING_PATH} fill="none" stroke="#fff" strokeWidth="40"
            strokeDasharray={RING_LEN} strokeDashoffset={reduced ? 0 : RING_LEN} />
        </mask>
        <g mask="url(#hiw-drawn)">
          <circle cx="320" cy="320" r={RING_R} fill="none" stroke="#FFE9C7" strokeWidth="26" />
          <circle cx="320" cy="320" r={RING_R} fill="none" stroke="#f7931a" strokeWidth="5" strokeDasharray="2 18" strokeLinecap="round" />
          {[45, 135, 225, 315].map((a) => (
            <g key={a} transform={`rotate(${a} 320 320) translate(320 90)`}>
              <path d="M-8-9 6 0-8 9" fill="none" stroke="#f7931a" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          ))}
        </g>

        {/* the coin, only seen travelling between stops (the stops draw over it) */}
        <g ref={coin} style={{ opacity: 0 }}>
          <circle r="17" fill="#f7931a" stroke={INK} strokeWidth="4" />
          <text y="7" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="20" fill="#fff">₿</text>
        </g>

        <Station i={0} active={step === 0} shown={reduced || 0 <= step} color="#16a34a" tint="#DCF5E5" label="Post" onPick={go}>
          <rect x="-20" y="-32" width="40" height="64" rx="9" fill={INK} />
          <rect x="-15" y="-24" width="30" height="44" rx="4" fill="#fff" />
          <g className="hiw-card"><rect x="-12" y="-18" width="24" height="16" rx="3" fill="#DCF5E5" /><path d="M-7-10h14" stroke="#16a34a" strokeWidth="3" strokeLinecap="round" /></g>
          <circle cx="18" cy="-26" r="11" fill="#16a34a" />
          <path d="M18-31v10M13-26h10" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
        </Station>
        <Station i={1} active={step === 1} shown={reduced || 1 <= step} color="#8b5cf6" tint="#EDE6FF" label="Do" onPick={go}>
          <g className="hiw-sweep">
            <path d="M-4-34 -14 8" stroke="#a16207" strokeWidth="6" strokeLinecap="round" />
            <path d="M-24 4h22l4 24h-32z" fill="#FFC56B" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
            <path d="M-18 12l-2 14M-12 12v14M-6 12l2 14" stroke={INK} strokeWidth="2" strokeLinecap="round" />
          </g>
          <circle cx="20" cy="-6" r="14" fill="#8b5cf6" />
          <path d="M13-6l5 5 9-10" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        </Station>
        <Station i={2} active={step === 2} shown={reduced || 2 <= step} color="#f7931a" tint="#FFE9CC" label="Earn" onPick={go}>
          <circle cx="-6" cy="6" r="22" fill="#f7931a" stroke={INK} strokeWidth="4" />
          <text x="-6" y="16" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="28" fill="#fff">₿</text>
          <circle cx="14" cy="-12" r="14" fill="#FFC56B" stroke={INK} strokeWidth="3" />
        </Station>
        <Station i={3} active={step === 3} shown={reduced || 3 <= step} color="#e11d74" tint="#FFE1EC" label="Care" onPick={go}>
          <g transform="rotate(-30)">
            <path d="M-20 2 14-6c5-1 8 2 8 7s-3 8-8 7z" fill="#FF9F2E" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
            <path d="M22 2c5-6 10-8 14-7M22 2c6 0 11 2 13 6" fill="none" stroke="#22C55E" strokeWidth="4" strokeLinecap="round" />
          </g>
          <path className="hiw-beat" d="M-6-22c0-5 7-6 8-1 1-5 8-4 8 1 0 5-8 10-8 10s-8-5-8-10z" fill="#FF7AA8" />
        </Station>

        {/* the pet in the middle, showing the step on its screen */}
        <g transform="translate(320 302)">
          <g className="sp-bob">
            <rect x="-118" y="-72" width="236" height="144" rx="48" fill="#f7931a" stroke={INK} strokeWidth="6" />
            <rect x="-82" y="-46" width="128" height="92" rx="14" fill={INK} />
            <circle cx="84" cy="-30" r="12" fill="#fff" stroke={INK} strokeWidth="5" />
            <circle cx="84" cy="22" r="6" fill={INK} />
            <g className="hiw-fade" style={{ opacity: step === 0 ? 1 : 0 }}>
              <text x="-18" y="-2" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="24" fill="#FFE2BD">New job!</text>
              <text x="-18" y="24" textAnchor="middle" fontFamily={BALOO} fontWeight="700" fontSize="16" fill="#B9F5CC">+ bitcoin reward</text>
            </g>
            <g className="hiw-fade" style={{ opacity: step === 1 ? 1 : 0 }} fill="none" stroke="#FFE2BD" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M-44 0l18 18 34-36" />
            </g>
            <g className="hiw-fade" style={{ opacity: step === 2 ? 1 : 0 }}>
              <text x="-18" y="11" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="32" fill="#FFC56B">+5,000</text>
            </g>
            <g className="hiw-fade" style={{ opacity: step === 3 ? 1 : 0 }} stroke="#FFE2BD" strokeWidth="5" strokeLinecap="round" fill="none">
              <path d="M-48-10q8-10 16 0" />
              <path d="M-4-10q8-10 16 0" />
              <path d="M-32 14q14 14 28 0" />
            </g>
          </g>
          <g className="hiw-fade" style={{ opacity: step === 3 ? 1 : 0 }} fill="#FF7AA8">
            <path className="hiw-beat" d="M96-92c0-6 9-8 11-2 2-6 11-4 11 2 0 7-11 13-11 13s-11-6-11-13z" />
          </g>
        </g>

        {/* what the step means */}
        <g key={step} className="hiw-caption" aria-live="polite">
          <text x="320" y="420" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="34" fill={st.color}>{st.title}</text>
          <text x="320" y="450" textAnchor="middle" fontFamily={BALOO} fontWeight="700" fontSize="21" fill="#4A4566">{st.lines[0]}</text>
          <text x="320" y="474" textAnchor="middle" fontFamily={BALOO} fontWeight="700" fontSize="21" fill="#4A4566">{st.lines[1]}</text>
        </g>
      </svg>
    </div>
  )
}
