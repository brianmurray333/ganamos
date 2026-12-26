/**
 * The parent-facing parts of the satoshipet.com landing page: the four-step chore demo (right after the hero), and "For parents".
 *
 * Every answer here should match how Ganamos works. Facts this repo can't
 * confirm are marked TODO(owner) in the copy itself, so they're never guessed.
 */
import type { CSSProperties, ReactNode } from "react"
import { ECONOMY_CALIBRATION, PET_ECONOMY } from "@/lib/pet-economy"

const BALOO = "var(--spv-baloo), 'Baloo 2', sans-serif"
const H2: CSSProperties = {fontFamily: BALOO, fontWeight: "800", fontSize: "48px", lineHeight: "1.05", margin: "6px 0 0", textWrap: "balance"}

/** The pet's face, showing one thing and then the next (the page's existing pet art) */
function PetFace({ fill, ink, first, then }: { fill: string; ink: string; first: ReactNode; then: ReactNode }) {
  return (
    <svg width="168" height="108" viewBox="0 0 220 140" aria-hidden="true">
      <rect x="6" y="6" width="208" height="128" rx="42" fill={fill} stroke="#1F1A3D" strokeWidth="5" />
      <rect x="38" y="28" width="124" height="84" rx="12" fill="#1F1A3D" />
      <g className="sp-ab" fill={ink}>{first}</g>
      <g className="sp-ba" fill={ink}>{then}</g>
      <circle cx="188" cy="48" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" />
      <circle cx="188" cy="96" r="5" fill="#1F1A3D" />
    </svg>
  )
}

const text = (y: number, size: number, body: string, font = BALOO) => (
  <text x="100" y={y} textAnchor="middle" style={{fontFamily: font}} fontWeight="800" fontSize={size}>{body}</text>
)

const STEPS: { who: "Parent" | "Kid"; title: string; body: string; tint: string; ink: string; art: ReactNode }[] = [
  {
    who: "Parent",
    title: "Post a chore",
    body: "Choose a chore and a reward in the Ganamos app.",
    tint: "#DCF5E5",
    ink: "#15803d",
    art: (
      <div aria-hidden="true" style={{width: "150px", height: "112px", borderRadius: "22px", background: "#1F1A3D", padding: "10px", display: "flex", flexDirection: "column", gap: "6px"}}>
        <span style={{alignSelf: "center", width: "34px", height: "5px", borderRadius: "3px", background: "rgba(255,255,255,0.25)"}} />
        <span className="spv-demo-pop" style={{background: "#fff", borderRadius: "14px", padding: "8px 10px", display: "flex", flexDirection: "column", gap: "2px", textAlign: "left"}}>
          <span style={{fontSize: "11px", fontWeight: "800", color: "#15803d"}}>New chore</span>
          <span style={{fontSize: "14px", fontWeight: "800", color: "#1F1A3D", lineHeight: "1.15"}}>Tidy your room</span>
          <span style={{display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "13px", fontWeight: "800", color: "#a35400"}}>
            <img src="/satoshi-pet/v2/coin.png" alt="" width={14} height={14} style={{width: "14px", height: "14px"}} />500 sats
          </span>
        </span>
      </div>
    ),
  },
  {
    who: "Kid",
    title: "Do it",
    body: "They do it, then mark it done on the pet.",
    tint: "#EDE6FF",
    ink: "#6d28d9",
    art: <PetFace fill="#8b5cf6" ink="#E4D9FF" first={<>{text(66, 22, "New job!")}{text(90, 12, "Tidy your room", "var(--spv-nunito), sans-serif")}</>} then={text(80, 28, "Done!")} />,
  },
  {
    who: "Parent",
    title: "Earn sats",
    body: "You approve it, and the sats go to their savings.",
    tint: "#FFF4E5",
    ink: "#a35400",
    art: (
      <div style={{position: "relative"}}>
        <PetFace fill="#f7931a" ink="#FFE2BD" first={text(80, 22, "Approved")} then={text(80, 30, "+500")} />
        <img className="sp-coin" src="/satoshi-pet/v2/coin.png" alt="" width={40} height={40} style={{position: "absolute", right: "-14px", top: "-12px", width: "40px", height: "40px"}} />
      </div>
    ),
  },
  {
    who: "Kid",
    title: "Feed the pet",
    body: "The chore earned coins too. Coins buy the food, so sats stay saved.",
    tint: "#FFE9CC",
    ink: "#a35400",
    art: (
      <svg width="168" height="108" viewBox="0 0 220 140" aria-hidden="true"><defs><clipPath id="dm-clip"><rect x="104" y="20" width="110" height="100" /></clipPath></defs><rect x="6" y="6" width="208" height="128" rx="42" fill="#16a34a" stroke="#1F1A3D" strokeWidth="5" /><rect x="38" y="28" width="124" height="84" rx="12" fill="#1F1A3D" /><g className="fd-open"><circle cx="76" cy="58" r="6" fill="#B9F5CC" /><circle cx="110" cy="58" r="6" fill="#B9F5CC" /></g><g className="fd-happy" fill="none" stroke="#B9F5CC" strokeWidth="4" strokeLinecap="round"><path d="M69 61q7-9 14 0" /><path d="M103 61q7-9 14 0" /></g><ellipse className="fd-chomp" cx="93" cy="86" rx="9" ry="7" fill="#B9F5CC" /><path className="fd-smile" d="M81 82q12 13 24 0" fill="none" stroke="#B9F5CC" strokeWidth="4" strokeLinecap="round" /><g clipPath="url(#dm-clip)"><g className="fd-carrot"><path d="M100 86 140 77c6-1 9 3 9 9s-3 10-9 9z" fill="#FF9F2E" /><path d="M116 81l2 5M126 79l2 6M136 78l-1 5M122 91l2-4M132 93l1-4" stroke="#C2620A" strokeWidth="2" strokeLinecap="round" /><path d="M148 86c6-8 12-11 18-10M148 86c8-1 14 2 17 7M148 86c3-7 4-14 2-19" fill="none" stroke="#22C55E" strokeWidth="4" strokeLinecap="round" /></g></g><g className="fd-heart" fill="#FF7AA8"><path d="M142 46c0-4 6-5 7-1 1-4 7-3 7 1 0 4-7 8-7 8s-7-4-7-8z" /><path d="M128 36c0-3 4-4 5-1 1-3 5-2 5 1 0 3-5 6-5 6s-5-3-5-6z" /></g><circle cx="188" cy="48" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /><circle cx="188" cy="96" r="5" fill="#1F1A3D" /></svg>
    ),
  },
]

/**
 * "How it works" for parent and child: post a chore, the kid does it, sats
 * land, the pet gets fed. Until there's a video it's a lightly animated
 * four-step strip (still for prefers-reduced-motion). To use a real video,
 * pass `videoSrc` (and a `poster` frame): the strip's captions stay under it.
 */
export function ChoreDemo({ videoSrc = "", poster }: { videoSrc?: string; poster?: string }) {
  return (
    <section id="demo" style={{background: "#FFFFFF", borderRadius: "56px 56px 0 0", marginTop: "32px", padding: "64px 24px 72px"}}>
      <div style={{maxWidth: "1200px", margin: "0 auto"}}>
        <div style={{textAlign: "center", maxWidth: "760px", margin: "0 auto 32px"}}>
          <span style={{fontWeight: "800", color: "#15803d"}}>How it works</span>
          <h2 className="spv-h2" style={H2}>From chore to happy pet in four steps</h2>
        </div>
        {videoSrc && (
          <video data-demo-video="" src={videoSrc} poster={poster} controls playsInline preload="metadata" style={{display: "block", width: "100%", maxWidth: "860px", margin: "0 auto 28px", borderRadius: "32px", background: "#1F1A3D", aspectRatio: "16 / 9"}} />
        )}
        <ol className={`spv-demo${videoSrc ? " spv-demo-captions" : ""}`} style={{listStyle: "none", margin: "0", padding: "0", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))", gap: "18px"}}>
          {STEPS.map((s, i) => (
            <li key={s.title} data-demo-step={i + 1} className="spv-demo-step" style={{background: s.tint, borderRadius: "32px", padding: "14px 14px 22px", display: "flex", flexDirection: "column", gap: "14px", animationDelay: `${i * 2}s`}}>
              {!videoSrc && (
                <div style={{background: "#fff", borderRadius: "24px", height: "150px", display: "grid", placeItems: "center"}}>{s.art}</div>
              )}
              <div style={{padding: "0 8px"}}>
                <div style={{display: "flex", alignItems: "center", gap: "8px"}}>
                  <span style={{display: "inline-grid", placeItems: "center", width: "30px", height: "30px", borderRadius: "50%", background: "#1F1A3D", color: "#fff", fontWeight: "800", fontSize: "15px"}}>{i + 1}</span>
                  <span style={{fontWeight: "800", fontSize: "14px", color: "#1F1A3D", background: "#fff", borderRadius: "999px", padding: "2px 10px"}}>{s.who}</span>
                </div>
                <h3 style={{fontFamily: BALOO, fontSize: "26px", lineHeight: "1.1", margin: "10px 0 4px"}}>{s.title}</h3>
                <p style={{margin: "0", fontSize: "16px", lineHeight: "1.5"}}>{s.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

const LINK: CSSProperties = {fontWeight: 800, textDecoration: "underline"}

/** Short answers for parents. TODO(owner) marks what the repo can't confirm. */
export const PARENT_QUESTIONS: { q: string; a: ReactNode }[] = [
  {
    q: "What ages is it for?",
    a: <>For kids 5 and up. No phone or email needed: you set up and run their account.</>,
  },
  {
    q: "Can the whole family use it?",
    a: <>Yes. Add each kid under Family in the Ganamos app. A co-parent can join with an invite link and gets the same access.</>,
  },
  {
    q: "Who holds the bitcoin?",
    a: <>Ganamos holds it in your kid&apos;s account, which you control from yours. You can withdraw it to your own wallet. Kids can&apos;t.</>,
  },
  {
    q: "What can I control?",
    a: <>You post the chores, set the rewards and approve each one before it pays. Only you can withdraw or send their sats.</>,
  },
  {
    q: "What do you know about my kid?",
    a: <>Very little. A kid&apos;s account is just a username and an avatar. The pet shares its name, coin spending and game scores. We don&apos;t sell your data. <a href="/privacy" style={LINK}>Privacy Policy</a></>,
  },
  {
    q: "What if the pet is lost or breaks?",
    a: <>Their sats, coins and hats live in their account, not on the pet. Pair a new pet to the account and it&apos;s all there.</>,
  },
  {
    q: "Are there ongoing costs?",
    a: <>No subscription, and the app is free. You only pay the chore rewards, and those go to your kid&apos;s savings.</>,
  },
]

const usd = (v: number) => "$" + Math.round(v)
const CARE_JOBS = 3

/** How sats, coins and the pet's needs fit together (the homepage FAQ) */
export const ECONOMY_QUESTIONS: { q: string; a: ReactNode }[] = (() => {
  const e = PET_ECONOMY
  const c = ECONOMY_CALIBRATION
  const daysToEmpty = Math.round(100 / e.hungerDecayPer24h)
  const more = c.jobsPerWeek === 5 ? "Five" : String(c.jobsPerWeek)
  return [
    {
      q: "What's the difference between sats and coins?",
      a: "Sats are real bitcoin savings. Kids earn them for chores, in an account you control, and only you can withdraw. Every sat earned also gives the pet a coin, its game money for food and games. You keep the sats: spending coins never touches them.",
    },
    {
      q: "Where do coins come from?",
      a: "One sat, one coin: every sat earned from chores and family transfers (not deposits) also gives the pet a coin. Coins can't be bought.",
    },
    {
      q: "How often does the pet need care?",
      a: "Without food and games it gets hungry and bored in about " + daysToEmpty + " days. It pauses overnight, so kids don't wake up to a sad pet.",
    },
    {
      q: "How many chores keep the pet happy?",
      a: "About " + CARE_JOBS + " chores a week (about " + usd(c.jobUsd * CARE_JOBS) + " at the " + usd(c.jobUsd) + " default) keeps it happy and fed. " + more + " a week leaves extra coins for treats and the new shop item each week.",
    },
  ]
})()
