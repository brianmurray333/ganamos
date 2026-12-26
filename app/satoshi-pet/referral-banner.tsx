/**
 * The referral banner on satoshipet.com/<username>: "Holo foil" (design B4).
 * A shimmering rainbow foil ticket with a sweep of light and confetti on a
 * dark band. The stub shows the friend's pet (wearing its shop item) on a
 * little pet screen, blinking now and then; on desktop an orange seal says
 * how much is off. All motion is CSS and stops with prefers-reduced-motion.
 *
 * Everything shown comes from PublicReferral (lib/referral-types.ts): the
 * friend's first name and their pet. No ids, emails or balances.
 */
import type { PetArt } from "@/lib/pet-shop/pet-art"
import { formatUsdCents } from "@/lib/pet-order-constants"

export interface ReferralBannerProps {
  friendName: string
  petName: string | null
  petType: string | null
  wearing: string | null
  /** The friend discount, in US cents */
  discountUsdCents: number
  /** The friend discount in round sats at the live rate (the regular bitcoin price less the friend one); null while unknown */
  discountSats?: number | null
  /** The pet drawn like the device (server-made); null when the friend has no pet yet */
  petArt?: PetArt | null
}

const CONFETTI_COLORS = ["#8b5cf6", "#16a34a", "#ff5c8a", "#3bd9ff", "#ffe23b", "#f7931a"]
// Fixed positions and timings (same on server and browser)
const CONFETTI = Array.from({ length: 34 }, (_, i) => {
  const d = 2.6 + (i % 5) * 0.55
  return {
    left: `${(i * 37 + 11) % 100}%`,
    background: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
    animationDuration: `${d}s`,
    animationDelay: `${(-((i * 0.71) % d)).toFixed(2)}s`,
    round: i % 3 === 0,
  }
})

const CSS = `
.spr{position:relative;overflow:hidden;padding:22px 24px 12px;background:#1F1A3D;color:#1F1A3D;font-family:var(--spv-nunito),Nunito,system-ui,sans-serif}
.spr-conf{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.spr-conf i{position:absolute;top:-14px;width:9px;height:14px;border-radius:2px;opacity:.9;animation:spr-fall linear infinite}
.spr-conf i.r{width:10px;height:10px;border-radius:50%}
@keyframes spr-fall{0%{transform:translateY(0) rotate(0)}100%{transform:translateY(260px) rotate(540deg)}}
.spr-tk{position:relative;max-width:780px;margin:0 auto;display:flex;border:4px solid #fff;border-radius:22px;box-shadow:0 0 0 4px #1F1A3D,8px 8px 0 4px rgba(255,255,255,.18);overflow:hidden;transform:rotate(1deg);
  background:linear-gradient(115deg,#ffd6f2 0%,#c9e9ff 18%,#d9ffd6 32%,#fff4b8 46%,#ffd0b0 60%,#e6d2ff 74%,#c9e9ff 88%,#ffd6f2 100%);background-size:300% 100%;animation:spr-foil 6s linear infinite}
@keyframes spr-foil{0%{background-position:0 0}100%{background-position:300% 0}}
.spr-tk::before{content:"";position:absolute;inset:0;background:linear-gradient(105deg,transparent 35%,rgba(255,255,255,.85) 48%,transparent 60%);background-size:250% 100%;animation:spr-shine 3.4s ease-in-out infinite;pointer-events:none}
@keyframes spr-shine{0%{background-position:130% 0}60%,100%{background-position:-60% 0}}
.spr-stub{flex:none;width:170px;display:grid;place-items:center;gap:8px;padding:14px;border-right:4px dashed #1F1A3D}
.spr-oled{width:120px;height:84px;background:#000;border-radius:10px;display:grid;place-items:center;color:#fff;box-shadow:0 0 0 3px #1F1A3D}
.spr-pet{display:block;width:58px;height:auto;shape-rendering:crispEdges;overflow:visible}
.spr-pet path{fill:currentColor}
.spr-pet path{opacity:0}
.spr-pet path:first-child{opacity:1}
.spr-hop{display:grid;place-items:center;animation:spr-hop .54s ease-in-out infinite}
@keyframes spr-hop{0%,100%{transform:translateY(0)}50%{transform:translateY(-12%)}}
.spr-coin{width:44px;height:44px}
.spr-name{font-family:var(--spv-arcade),"Press Start 2P",monospace;font-weight:400;font-size:10px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spr-main{position:relative;flex:1;padding:18px 130px 18px 28px;display:flex;flex-direction:column;justify-content:center}
.spr-main small{font-weight:800;font-size:16px}
.spr-big{font:800 46px/1 var(--spv-baloo),"Baloo 2",sans-serif;margin:2px 0 4px;color:#fff;text-shadow:2px 0 0 #1F1A3D,-2px 0 0 #1F1A3D,0 2px 0 #1F1A3D,0 -2px 0 #1F1A3D,2px 2px 0 #1F1A3D,-2px -2px 0 #1F1A3D,2px -2px 0 #1F1A3D,-2px 2px 0 #1F1A3D,4px 4px 0 #1F1A3D}
.spr-main p{margin:0;font-size:18px;font-weight:800}
.spr-seal{position:absolute;right:18px;top:50%;width:84px;height:84px;margin-top:-42px;border-radius:50%;background:#f7931a;border:4px solid #1F1A3D;display:grid;place-items:center;text-align:center;color:#fff;font:800 15px/1 var(--spv-baloo),"Baloo 2",sans-serif;transform:rotate(12deg)}
.spr-seal b{display:block;font-size:28px}
@media (max-width:640px){
  .spr{padding:16px 14px 10px}
  .spr-tk{border-width:3px;border-radius:18px}
  .spr-stub{width:100px;padding:8px;border-right-width:3px}
  .spr-oled{width:82px;height:60px;border-radius:8px}
  .spr-pet{width:40px}
  .spr-coin{width:30px;height:30px}
  .spr-name{font-size:8px}
  .spr-main{padding:10px 12px}
  .spr-main small{font-size:13px}
  .spr-big{font-size:30px;text-shadow:1.5px 0 0 #1F1A3D,-1.5px 0 0 #1F1A3D,0 1.5px 0 #1F1A3D,0 -1.5px 0 #1F1A3D,1.5px 1.5px 0 #1F1A3D,-1.5px -1.5px 0 #1F1A3D,1.5px -1.5px 0 #1F1A3D,-1.5px 1.5px 0 #1F1A3D,3px 3px 0 #1F1A3D}
  .spr-main p{font-size:14px;line-height:1.3}
  .spr-seal{display:none}
}
@media (prefers-reduced-motion:reduce){.spr *,.spr *::before,.spr *::after{animation:none!important}.spr-conf{display:none}}
`

/** Seconds per frame of the pet's happy animation (the pet plays 260 ms) */
const FRAME_S = 0.26

/** Each frame shows for its slot of the cycle (offset per frame by animation-delay) */
function frameCycleCss(n: number): string {
  const end = (100 / n).toFixed(3)
  return `@keyframes spr-cyc${n}{0%{opacity:1}${end}%{opacity:0}100%{opacity:0}}`
}

export function ReferralBanner({ friendName, petName, petType, wearing, discountUsdCents, discountSats, petArt }: ReferralBannerProps) {
  const amount = formatUsdCents(discountUsdCents)
  const offLine = discountSats ? `${discountSats.toLocaleString("en-US")} sats (≈ ${amount})` : amount
  return (
    <div
      className="spr"
      role="region"
      aria-label="Invite"
      data-referral-banner=""
      data-pet-type={petType ?? undefined}
      data-wearing={wearing ?? undefined}
    >
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="spr-conf" aria-hidden="true">
        {CONFETTI.map((c, i) => (
          <i
            key={i}
            className={c.round ? "r" : undefined}
            style={{ left: c.left, background: c.background, animationDuration: c.animationDuration, animationDelay: c.animationDelay }}
          />
        ))}
      </div>
      <div className="spr-tk">
        <div className="spr-stub">
          <div className="spr-oled">
            {petArt ? (
              <div className="spr-hop">
                {petArt.frames.length > 1 && <style dangerouslySetInnerHTML={{ __html: frameCycleCss(petArt.frames.length) }} />}
                <svg className="spr-pet" viewBox={`0 0 ${petArt.w} ${petArt.h}`} role="img" aria-label={petName ? `${petName}, ${friendName}'s pet` : `${friendName}'s pet`}>
                  {petArt.frames.map((d, i) => (
                    <path key={i} d={d} style={petArt.frames.length > 1 ? { animation: `spr-cyc${petArt.frames.length} ${(petArt.frames.length * FRAME_S).toFixed(2)}s step-end infinite`, animationDelay: `${(-i * FRAME_S).toFixed(2)}s` } : undefined} />
                  ))}
                </svg>
              </div>
            ) : (
              <img className="spr-coin" src="/satoshi-pet/v2/coin.png" alt="" width={44} height={44} />
            )}
          </div>
          <span className="spr-name">{friendName.toUpperCase()}</span>
        </div>
        <div className="spr-main">
          <small>A rare ticket from {friendName}</small>
          <h2 className="spr-big">You&apos;re invited!</h2>
          <p>{offLine} off your SatoshiPet.</p>
          <div className="spr-seal" aria-hidden="true">
            <div>
              <b>{amount}</b>off
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
