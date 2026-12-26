/**
 * The parent-facing parts of the satoshipet.com landing page: savings vs.
 * coins (right after the hero), the four-step chore demo, and "For parents".
 *
 * Every answer here should match how Ganamos works. Facts this repo can't
 * confirm are marked TODO(owner) in the copy itself, so they're never guessed.
 */
import type { CSSProperties, MouseEvent, ReactNode } from "react"

const BALOO = "var(--spv-baloo), 'Baloo 2', sans-serif"
const H2: CSSProperties = {fontFamily: BALOO, fontWeight: "800", fontSize: "48px", lineHeight: "1.05", margin: "6px 0 0", textWrap: "balance"}

/** Real bitcoin savings vs. the pet's game coins: one short block under the hero */
export function SavingsVsCoins() {
  return (
    <section id="savings" style={{background: "#FFFFFF", borderRadius: "56px 56px 0 0", marginTop: "32px", padding: "64px 24px 24px"}}>
      <div style={{maxWidth: "1000px", margin: "0 auto"}}>
        <div style={{textAlign: "center", maxWidth: "760px", margin: "0 auto 28px"}}>
          <span style={{fontWeight: "800", color: "#c26a00"}}>Savings and coins</span>
          <h2 className="spv-h2" style={H2}>Real bitcoin savings. Separate game coins.</h2>
        </div>
        <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))", gap: "18px"}}>
          <div data-savings="sats" style={{background: "#FFF4E5", borderRadius: "32px", padding: "24px 26px", display: "flex", gap: "16px", alignItems: "flex-start"}}>
            <img src="/satoshi-pet/v2/coin.png" alt="" width={52} height={52} style={{width: "52px", height: "52px", flex: "none"}} />
            <div>
              <h3 style={{fontFamily: BALOO, fontSize: "28px", lineHeight: "1.1", margin: "0 0 6px"}}>Sats are their savings</h3>
              <p style={{margin: "0", fontSize: "17px", lineHeight: "1.55"}}>Kids earn real bitcoin (sats) for chores. It goes into their account in the Ganamos app, which you control. Only you can withdraw it.</p>
            </div>
          </div>
          <div data-savings="coins" style={{background: "#EDE6FF", borderRadius: "32px", padding: "24px 26px", display: "flex", gap: "16px", alignItems: "flex-start"}}>
            <span aria-hidden="true" style={{width: "52px", height: "52px", borderRadius: "50%", background: "#8b5cf6", border: "4px solid #1F1A3D", display: "grid", placeItems: "center", flex: "none"}}>
              <img src="/satoshi-pet/v2/paw.svg" alt="" width={26} height={26} style={{width: "26px", height: "26px"}} />
            </span>
            <div>
              <h3 style={{fontFamily: BALOO, fontSize: "28px", lineHeight: "1.1", margin: "0 0 6px"}}>Coins are for the pet</h3>
              <p style={{margin: "0", fontSize: "17px", lineHeight: "1.55"}}>Every sat they earn also gives the pet a coin. Coins buy food, games and hats. They can&apos;t be bought or turned into sats, and spending them never touches the savings.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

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
    body: "Pick a chore and a reward in sats in the Ganamos app.",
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
    body: "The pet shows the new job. They do the chore, then mark it done on the pet.",
    tint: "#EDE6FF",
    ink: "#6d28d9",
    art: <PetFace fill="#8b5cf6" ink="#E4D9FF" first={<>{text(66, 22, "New job!")}{text(90, 12, "Tidy your room", "var(--spv-nunito), sans-serif")}</>} then={text(80, 28, "Done!")} />,
  },
  {
    who: "Parent",
    title: "Earn sats",
    body: "You check it and approve. The sats go into their savings.",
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
    body: "The chore also gave the pet coins. They spend coins on food, not sats.",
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
    <section id="demo" style={{background: "#FFFFFF", padding: "48px 24px 72px"}}>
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
                  <span style={{fontWeight: "800", fontSize: "14px", color: s.ink, background: "#fff", borderRadius: "999px", padding: "2px 10px"}}>{s.who}</span>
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
    a: <>TODO(owner): the recommended age range. Kids don&apos;t need a phone or email of their own: you make their account and run it from yours.</>,
  },
  {
    q: "Can the whole family use it?",
    a: <>Yes. Add each kid under Family in the Ganamos app with just a username and an avatar. A co-parent joins with your family&apos;s invite link and, once approved, gets the same access to every kid. Each kid pairs their own pet.</>,
  },
  {
    q: "Who holds the bitcoin?",
    a: <>Ganamos does, in your kid&apos;s account in the Ganamos app. You control that account from yours: you see the balance and can withdraw to your own Lightning wallet. Kids&apos; accounts have no login of their own, so they can&apos;t withdraw.</>,
  },
  {
    q: "What can I control?",
    a: <>You post the chores and set the rewards. Nothing is paid until you approve the job (or send it back). Only you can withdraw or send their sats. When they want more chores, the pet can email you to ask. Multiplayer games can be played for 10 to 500 sats a game. TODO(owner): there&apos;s no setting yet to turn sats games off.</>,
  },
  {
    q: "What do you know about my kid?",
    a: <>Very little. A kid&apos;s account is a username and an avatar, with no email or phone number. A paired pet sends us its device ID, its name and type, coin spending and game scores, and leaderboards show the pet&apos;s name and score. We don&apos;t sell or rent your information. See our <a href="/privacy" style={LINK}>Privacy Policy</a>.</>,
  },
  {
    q: "What if the pet is lost or breaks?",
    a: <>The sats, coins and hats live in your kid&apos;s Ganamos account, not on the pet, so they&apos;re safe. Pair a new pet to the same account and it takes over. If a new pet arrives damaged or doesn&apos;t work, see Can I get a refund? below.</>,
  },
  {
    q: "Are there ongoing costs?",
    a: <>No subscription, and the Ganamos app is free. The only ongoing cost is the chore rewards you choose to pay, and those go into your kid&apos;s savings. About 3 chores a week keeps the pet fed and happy.</>,
  },
]

/** "For parents": short answers to what parents ask first */
export function ForParents({ onOrder, orderWord }: { onOrder: (e: MouseEvent) => void; orderWord: string }) {
  return (
    <section id="parents" style={{background: "#FFF7E8", padding: "72px 24px"}}>
      <div style={{maxWidth: "1100px", margin: "0 auto"}}>
        <div style={{textAlign: "center", maxWidth: "760px", margin: "0 auto 32px"}}>
          <span style={{fontWeight: "800", color: "#6d28d9"}}>For parents</span>
          <h2 className="spv-h2" style={H2}>What parents ask first</h2>
        </div>
        <dl style={{margin: "0", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: "16px"}}>
          {PARENT_QUESTIONS.map((p) => (
            <div key={p.q} data-parent-q="" style={{background: "#fff", borderRadius: "28px", padding: "22px 24px"}}>
              <dt style={{fontFamily: BALOO, fontWeight: "800", fontSize: "23px", lineHeight: "1.15"}}>{p.q}</dt>
              <dd style={{margin: "8px 0 0", fontSize: "16px", lineHeight: "1.55"}}>{p.a}</dd>
            </div>
          ))}
        </dl>
        <p style={{margin: "28px 0 0", textAlign: "center", fontSize: "16px", color: "#6B6680"}}>
          More questions? See the <a href="#faq" style={LINK}>FAQ</a>, or <a href="#order" onClick={onOrder} style={LINK}>{orderWord.toLowerCase()} one now</a>.
        </p>
      </div>
    </section>
  )
}

