/**
 * The coin economy on satoshipet.com (under the "How it works" cards): the
 * two big promises, a few supporting points, then the numbers. Prices and
 * rates come from lib/pet-economy.ts (what the pets are sent) and the shop
 * catalog, so the page stays in step with the pets.
 */
import type { CSSProperties, ReactNode } from "react"
import { ECONOMY_CALIBRATION, PET_ECONOMY } from "@/lib/pet-economy"
import { STARTER_ITEMS, WEEKLY_ITEMS } from "@/lib/pet-shop/catalog"
import { FOODS, type Sprite } from "./pet-sprites"
import { GameIcon } from "./leaderboard-icons"
import { shownGames } from "./games"

const n = (v: number) => Math.round(v).toLocaleString("en-US")
const usd = (v: number) => `$${Math.round(v)}`

/** A firmware sprite as crisp SVG pixels, cropped to what's drawn (decorative) */
function SpriteIcon({ sprite, size }: { sprite: Sprite; size: number }) {
  const rowBytes = Math.ceil(sprite.w / 8)
  const lit = (x: number, y: number) => (parseInt(sprite.hex.substr((y * rowBytes + (x >> 3)) * 2, 2), 16) >> (x & 7)) & 1
  let d = ""
  let [x0, y0, x1, y1] = [sprite.w, sprite.h, 0, 0]
  for (let y = 0; y < sprite.h; y++) {
    for (let x = 0; x < sprite.w; ) {
      if (!lit(x, y)) { x++; continue }
      const start = x
      while (x < sprite.w && lit(x, y)) x++
      d += `M${start} ${y}h${x - start}v1h-${x - start}z`
      x0 = Math.min(x0, start); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1)
    }
  }
  const side = Math.max(x1 - x0, y1 - y0) + 2
  const vb = `${(x0 + x1 - side) / 2} ${(y0 + y1 - side) / 2} ${side} ${side}`
  return (
    <svg width={size} height={size} viewBox={vb} shapeRendering="crispEdges" aria-hidden="true" focusable="false" style={{flex: "none"}}>
      <path d={d} fill="currentColor" />
    </svg>
  )
}

const BALOO = "var(--spv-baloo), 'Baloo 2', sans-serif"
const CARD: CSSProperties = {background: "#fff", borderRadius: "28px", padding: "22px 22px 20px", display: "flex", flexDirection: "column", gap: "12px", minWidth: "0"}
const ROW: CSSProperties = {display: "grid", gridTemplateColumns: "auto 1fr auto", alignItems: "center", gap: "12px", padding: "9px 0", borderTop: "2px solid #F1ECE2"}
const PILL: CSSProperties = {fontWeight: "800", fontSize: "15px", whiteSpace: "nowrap", textAlign: "right"}
const TILE: CSSProperties = {width: "44px", height: "44px", borderRadius: "14px", background: "#1F1A3D", color: "#FFE2BD", display: "grid", placeItems: "center"}

function Card({ tint, ink, label, title, children }: { tint: string; ink: string; label: string; title: string; children: ReactNode }) {
  return (
    <div style={{...CARD, boxShadow: `inset 0 0 0 3px ${tint}`}}>
      <div>
        <span style={{fontWeight: "800", color: ink, fontSize: "15px"}}>{label}</span>
        <h4 style={{fontFamily: BALOO, fontSize: "26px", lineHeight: "1.1", margin: "2px 0 0"}}>{title}</h4>
      </div>
      {children}
    </div>
  )
}

function Row({ icon, name, note, value }: { icon?: ReactNode; name: string; note?: string; value: ReactNode }) {
  return (
    <div style={icon ? ROW : {...ROW, gridTemplateColumns: "1fr auto"}}>
      {icon}
      <span style={{minWidth: "0"}}>
        <span style={{fontWeight: "800", display: "block"}}>{name}</span>
        {note && <span style={{fontSize: "14px", color: "#6B6680"}}>{note}</span>}
      </span>
      <span style={PILL}>{value}</span>
    </div>
  )
}

export function HowItWorksEconomy() {
  const e = PET_ECONOMY
  const c = ECONOMY_CALIBRATION
  const daysToEmpty = Math.round(100 / e.hungerDecayPer24h)
  const fillCost = (e.foodCosts[2] / e.foodFullness[2]) * 100
  const careJobs = 3
  const shopPrices = [...STARTER_ITEMS, ...WEEKLY_ITEMS].map((i) => i.price).filter((p) => p > 0)
  const shopMin = Math.min(...shopPrices)
  const shopMax = Math.max(...shopPrices)
  const games = shownGames()
  const foodNames = ["Snack", "Meal", "Feast"]

  const points: [string, string][] = [
    ["Real bitcoin, saved", "Kids do chores and earn real bitcoin (sats). The sats are saved, and spending coins never touches them."],
    ["One sat, one coin", "Every sat earned from chores and family transfers (not deposits) also gives the pet a coin. Coins can't be bought."],
    [`Hungry and bored in ${daysToEmpty} days`, "Coins buy food and games. The pet pauses overnight, so kids don't wake up to a sad pet."],
    [
      `About ${usd(c.jobUsd * careJobs)} a week`,
      `That's about ${careJobs} chores at the $${c.jobUsd} default, and it keeps the pet happy and fed. ` +
        `${c.jobsPerWeek === 5 ? "Five" : c.jobsPerWeek} a week (~${usd(c.jobUsd * c.jobsPerWeek)}/week, ~${usd((c.jobUsd * c.jobsPerWeek * 30) / 7)}/month) leaves extra coins for the new shop item each week, and treats.`,
    ],
  ]

  return (
    <div className="spv-hiw" style={{marginTop: "64px"}}>
      <div style={{textAlign: "center", maxWidth: "820px", margin: "0 auto 32px"}}>
        <span style={{fontWeight: "800", color: "#c26a00"}}>Sats and coins</span>
        <h3 className="spv-hiw-big" style={{fontFamily: BALOO, fontWeight: "800", fontSize: "38px", lineHeight: "1.12", margin: "6px 0 0", textWrap: "balance"}}>
          Every sat you earn gives your pet a coin, and you keep the sats.
        </h3>
        <h3 className="spv-hiw-big" style={{fontFamily: BALOO, fontWeight: "800", fontSize: "38px", lineHeight: "1.12", margin: "10px 0 0", color: "#c26a00", textWrap: "balance"}}>
          Three chores a week keeps your pet happy and fed.
        </h3>
      </div>

      <ul style={{listStyle: "none", margin: "0 0 40px", padding: "0", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "16px"}}>
        {points.map(([title, text], i) => (
          <li key={title} style={{background: "#FFF7E8", borderRadius: "28px", padding: "20px 22px", display: "flex", flexDirection: "column", gap: "6px"}}>
            <span style={{display: "inline-grid", placeItems: "center", width: "34px", height: "34px", borderRadius: "50%", background: ["#16a34a", "#f7931a", "#8b5cf6", "#1F1A3D"][i], color: "#fff", fontWeight: "800"}}>{i + 1}</span>
            <strong style={{fontSize: "18px", marginTop: "6px"}}>{title}</strong>
            <span style={{fontSize: "16px", lineHeight: "1.5"}}>{text}</span>
          </li>
        ))}
      </ul>

      <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "18px"}}>
        <Card tint="#FFE9CC" ink="#a35400" label="Care" title="Food">
          <div>
            {foodNames.map((name, i) => (
              <Row
                key={name}
                icon={<span style={TILE}>{FOODS[i] && <SpriteIcon sprite={FOODS[i].sprite} size={34} />}</span>}
                name={name}
                note={`+${e.foodFullness[i]} fullness`}
                value={`${n(e.foodCosts[i])} coins`}
              />
            ))}
          </div>
          <p style={{margin: "0", fontSize: "14px", color: "#6B6680"}}>Each kind of pet has its own food. A dog&apos;s: {FOODS.map((f) => f.name.toLowerCase()).join(", ").replace(/, ([^,]*)$/, " and $1")}.</p>
        </Card>

        <Card tint="#EDE6FF" ink="#6d28d9" label="Play" title="Games">
          <div>
            <Row name="Solo game" note={`+${e.gameHappiness} happiness`} value={`${n(e.gameCost)} coins`} />
            <Row name="New best score" note="+20 more happiness" value="Bonus" />
            <Row name="Multiplayer" note="Play with friends" value="Free" />
            <Row name="Every paid chore" note={`+${e.jobHappiness} happiness`} value="Free" />
          </div>
          <div style={{display: "flex", flexWrap: "wrap", gap: "8px"}} aria-label="Games on the pet">
            {games.map((g) => (
              <span key={g.id} style={{display: "inline-flex", alignItems: "center", gap: "6px", background: "#1F1A3D", color: "#E4D9FF", borderRadius: "999px", padding: "4px 12px 4px 6px", fontSize: "13px", fontWeight: "800"}}>
                <GameIcon game={g.id} size={20} />{g.name}
              </span>
            ))}
          </div>
        </Card>

        <Card tint="#DCF5E5" ink="#15803d" label="Meters" title="Fullness and happiness">
          <div>
            <Row name="Full to empty" note="Each meter, pausing overnight" value={`${daysToEmpty} days`} />
            <Row name="Empty to full" note="Either meter" value={`${n(fillCost)} coins`} />
            <Row name="Per point" note="Food and games alike" value={`${n(fillCost / 100)} coins`} />
          </div>
        </Card>

        <Card tint="#FFF0B3" ink="#8a6a00" label="Shop" title="Hats and accessories">
          <div>
            <Row name="Each item" note="Paid in pet coins" value={`From ${n(shopMin)} coins`} />
            <Row name="Up to" note="The fanciest pieces" value={`${n(shopMax)} coins`} />
            <Row name="Something new" note="A new item every week" value="Weekly" />
          </div>
        </Card>
      </div>

      <p style={{margin: "24px auto 0", maxWidth: "760px", textAlign: "center", fontSize: "14px", lineHeight: "1.5", color: "#6B6680"}}>
        Coin prices stay put. Dollar amounts assume the ${c.jobUsd} default chore reward, which is paid in sats, so we review prices as bitcoin&apos;s price moves.
      </p>
    </div>
  )
}
