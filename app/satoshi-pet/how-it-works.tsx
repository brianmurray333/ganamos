/**
 * "How it works" on satoshipet.com: the Ganamos loop (post a job, do it, earn
 * sats, care for the pet, and round again), shown as a coin travelling a ring
 * of four stops around the pet, then what it teaches. Words kept to a minimum;
 * the motion is CSS and SVG (landing.css, .hiw-*), still under reduced motion.
 */

const BALOO = "var(--spv-baloo), 'Baloo 2', sans-serif"
const INK = "#1F1A3D"

// The ring: centre 320,320, radius 230. The coin starts at the top and goes
// clockwise, stopping at each station (see .hiw-* timings in landing.css).
const RING = "M320 90A230 230 0 0 1 320 550A230 230 0 0 1 320 90"

function Station({ x, y, color, tint, n, label, delay, children }: {
  x: number; y: number; color: string; tint: string; n: number; label: string; delay: string; children: React.ReactNode
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="hiw-stop" style={{ animationDelay: delay }}>
        <circle r="64" fill={tint} className="hiw-halo" style={{ animationDelay: delay }} />
        <circle r="54" fill="#fff" stroke={color} strokeWidth="6" />
        {children}
      </g>
      <g transform="translate(0 86)">
        <rect x="-62" y="-20" width="124" height="40" rx="20" fill={color} />
        <circle cx="-40" cy="0" r="13" fill="#fff" />
        <text x="-40" y="6" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="18" fill={color}>{n}</text>
        <text x="12" y="8" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="24" fill="#fff">{label}</text>
      </g>
    </g>
  )
}

// What each stop means, shown under the pet while the coin is there
const STEPS: { title: string; lines: [string, string]; color: string }[] = [
  { title: "Post a job", lines: ["Parents add a chore", "and a sats reward"], color: "#15803d" },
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
        <h2 className="spv-h2" style={{ fontFamily: BALOO, fontWeight: "800", fontSize: "48px", lineHeight: "1.05", margin: "0 auto 14px", maxWidth: "15em" }}>
          Real chores. Real sats. <span style={{ color: "#f7931a" }}>A pet that needs them.</span>
        </h2>
        <p style={{ fontSize: "19px", lineHeight: "1.5", margin: "0 auto", maxWidth: "30em", color: "#4A4566" }}>
          With Ganamos (Spanish for “we earn”), kids learn Bitcoin by using it.
        </p>

        <div className="hiw-loop" style={{ maxWidth: "620px", margin: "28px auto 0" }}>
          <svg viewBox="0 0 640 660" width="100%" role="img"
            aria-label="The Ganamos loop. 1 Post a job: parents add a chore and a sats reward. 2 Do it: kids do the chore and snap a photo. 3 Earn sats: once it is approved, sats land right on the pet. 4 Care for it: spend coins on food and games. Then round it goes again.">
            {/* the ring, its dashes running clockwise */}
            <circle cx="320" cy="320" r="230" fill="none" stroke="#FFE9C7" strokeWidth="26" />
            <path className="hiw-track" d={RING} fill="none" stroke="#f7931a" strokeWidth="5" strokeDasharray="2 18" strokeLinecap="round" />
            {/* arrowheads between stops */}
            {[45, 135, 225, 315].map((a) => (
              <g key={a} transform={`rotate(${a} 320 320) translate(320 90)`}>
                <path d="M-8-9 6 0-8 9" fill="none" stroke="#f7931a" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
              </g>
            ))}

            {/* 1 Post: a phone with a new job on it */}
            <Station x={320} y={90} color="#16a34a" tint="#DCF5E5" n={1} label="Post" delay="7.36s">
              <rect x="-20" y="-32" width="40" height="64" rx="9" fill={INK} />
              <rect x="-15" y="-24" width="30" height="44" rx="4" fill="#fff" />
              <g className="hiw-card"><rect x="-12" y="-18" width="24" height="16" rx="3" fill="#DCF5E5" /><path d="M-7-10h14" stroke="#16a34a" strokeWidth="3" strokeLinecap="round" /></g>
              <circle cx="18" cy="-26" r="11" fill="#16a34a" />
              <path d="M18-31v10M13-26h10" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
            </Station>

            {/* 2 Do: a chore checked off */}
            <Station x={550} y={320} color="#8b5cf6" tint="#EDE6FF" n={2} label="Do" delay="1.36s">
              {/* a broom */}
              <g className="hiw-sweep">
                <path d="M-4-34 -14 8" stroke="#a16207" strokeWidth="6" strokeLinecap="round" />
                <path d="M-24 4h22l4 24h-32z" fill="#FFC56B" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
                <path d="M-18 12l-2 14M-12 12v14M-6 12l2 14" stroke={INK} strokeWidth="2" strokeLinecap="round" />
              </g>
              <circle cx="20" cy="-6" r="14" fill="#8b5cf6" />
              <path d="M13-6l5 5 9-10" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
            </Station>

            {/* 3 Earn: sats land */}
            <Station x={320} y={550} color="#f7931a" tint="#FFE9CC" n={3} label="Earn" delay="3.36s">
              <circle cx="-6" cy="6" r="22" fill="#f7931a" stroke={INK} strokeWidth="4" />
              <text x="-6" y="16" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="28" fill="#fff">₿</text>
              <circle cx="14" cy="-12" r="14" fill="#FFC56B" stroke={INK} strokeWidth="3" />
            </Station>

            {/* 4 Care: feed and play */}
            <Station x={90} y={320} color="#e11d74" tint="#FFE1EC" n={4} label="Care" delay="5.36s">
              <g transform="rotate(-30)">
                <path d="M-20 2 14-6c5-1 8 2 8 7s-3 8-8 7z" fill="#FF9F2E" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
                <path d="M22 2c5-6 10-8 14-7M22 2c6 0 11 2 13 6" fill="none" stroke="#22C55E" strokeWidth="4" strokeLinecap="round" />
              </g>
              <path d="M-6-22c0-5 7-6 8-1 1-5 8-4 8 1 0 5-8 10-8 10s-8-5-8-10z" fill="#FF7AA8" />
            </Station>

            {/* the pet in the middle: its screen shows each step as the coin reaches it */}
            <g transform="translate(320 282)">
              <g className="sp-bob">
                <rect x="-118" y="-72" width="236" height="144" rx="48" fill="#f7931a" stroke={INK} strokeWidth="6" />
                <rect x="-82" y="-46" width="128" height="92" rx="14" fill={INK} />
                <circle cx="84" cy="-30" r="12" fill="#fff" stroke={INK} strokeWidth="5" />
                <circle cx="84" cy="22" r="6" fill={INK} />
                {/* 1 Post: a new job */}
                <g className="hiw-s1">
                  <text x="-18" y="-2" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="24" fill="#FFE2BD">New job!</text>
                  <text x="-18" y="24" textAnchor="middle" fontFamily={BALOO} fontWeight="700" fontSize="16" fill="#B9F5CC">5,000 sats</text>
                </g>
                {/* 2 Do: done */}
                <g className="hiw-s2" fill="none" stroke="#FFE2BD" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M-44 0l18 18 34-36" />
                </g>
                {/* 3 Earn: sats land */}
                <g className="hiw-s3">
                  <text x="-18" y="11" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="32" fill="#FFC56B">+5,000</text>
                </g>
                {/* 4 Care: fed and happy */}
                <g className="hiw-s4" stroke="#FFE2BD" strokeWidth="5" strokeLinecap="round" fill="none">
                  <path d="M-48-10q8-10 16 0" />
                  <path d="M-4-10q8-10 16 0" />
                  <path d="M-32 14q14 14 28 0" />
                </g>
              </g>
              <g className="hiw-heart" fill="#FF7AA8"><path d="M96-92c0-6 9-8 11-2 2-6 11-4 11 2 0 7-11 13-11 13s-11-6-11-13z" /></g>
            </g>
            {/* what each step means, in step with the coin */}
            {STEPS.map((st, i) => (
              <g key={st.title} className={`hiw-s${i + 1}`}>
                <text x="320" y="404" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="32" fill={st.color}>{st.title}</text>
                <text x="320" y="434" textAnchor="middle" fontFamily={BALOO} fontWeight="700" fontSize="20" fill="#4A4566">{st.lines[0]}</text>
                <text x="320" y="458" textAnchor="middle" fontFamily={BALOO} fontWeight="700" fontSize="20" fill="#4A4566">{st.lines[1]}</text>
              </g>
            ))}

            {/* the coin going round */}
            <g className="hiw-coin">
              <g>
                <circle r="17" fill="#f7931a" stroke={INK} strokeWidth="4" />
                <text y="7" textAnchor="middle" fontFamily={BALOO} fontWeight="800" fontSize="20" fill="#fff">₿</text>
                <animateMotion dur="8s" repeatCount="indefinite" path={RING} calcMode="linear"
                  keyTimes="0;0.17;0.25;0.42;0.5;0.67;0.75;0.92;1" keyPoints="0;0.25;0.25;0.5;0.5;0.75;0.75;1;1" />
              </g>
            </g>
          </svg>
        </div>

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
