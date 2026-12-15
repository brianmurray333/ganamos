/* eslint-disable @next/next/no-img-element -- satori renders plain <img> */
import { ImageResponse } from "next/og"
import type { PostPreview } from "@/lib/post-preview"

/**
 * The 1200x630 link-preview card for a post (used by /api/og/post/[id]).
 * `post` null means a private or unknown post: the generic Ganamos card.
 */
const W = 1200
const H = 630
const INK = "#0b0f1a"
const ORANGE = "#f7931a"
// Text on the left, the photo edge to edge on the right
const LEFT_W = 620
const PW = W - LEFT_W
const PH = H
const GAP = 6
const PW_HALF = (PW - GAP) / 2

const fonts = Promise.all([
  fetch(new URL("./og-fonts/inter-700.woff", import.meta.url)).then((r) => r.arrayBuffer()),
  fetch(new URL("./og-fonts/inter-800.woff", import.meta.url)).then((r) => r.arrayBuffer()),
  fetch(new URL("./og-fonts/pacifico-400.woff", import.meta.url)).then((r) => r.arrayBuffer()),
])

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const OK_TYPE = /^image\/(jpeg|png)$/i

/**
 * A post photo as a data URL, or null (then the card falls back). Only our own
 * storage bucket or inline JPEG/PNG data, size- and time-limited, so a bad or
 * slow photo can't break or stall the preview.
 */
export async function loadImage(src: string | null): Promise<string | null> {
  if (!src) return null
  if (src.startsWith("data:")) {
    const m = /^data:(image\/[a-z]+);base64,/i.exec(src)
    return m && OK_TYPE.test(m[1]) && src.length <= MAX_IMAGE_BYTES * 1.4 ? src : null
  }
  try {
    const u = new URL(src)
    const storage = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host : null
    if (u.protocol !== "https:" || !storage || u.host !== storage || !u.pathname.startsWith("/storage/v1/object/public/")) return null
    const r = await fetch(u, { signal: AbortSignal.timeout(3000) })
    const type = (r.headers.get("content-type") || "").split(";")[0].trim()
    if (!r.ok || !OK_TYPE.test(type) || Number(r.headers.get("content-length") || 0) > MAX_IMAGE_BYTES) return null
    const buf = new Uint8Array(await r.arrayBuffer())
    if (buf.byteLength > MAX_IMAGE_BYTES) return null
    let bin = ""
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
    return `data:${type};base64,${btoa(bin)}`
  } catch {
    return null
  }
}

function Pin() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </svg>
  )
}

function Photo({ src, w, h, label, tone }: { src: string; w: number; h: number; label?: string; tone?: "before" | "after" }) {
  return (
    <div style={{ display: "flex", position: "relative", width: w, height: h, overflow: "hidden" }}>
      <img src={src} alt="" width={w} height={h} style={{ width: w, height: h, objectFit: "cover" }} />
      {label && (
        <div
          style={{
            position: "absolute", left: 16, top: 16, display: "flex", padding: "6px 14px", borderRadius: 999,
            fontSize: 20, fontWeight: 800, letterSpacing: 1, color: "#fff",
            background: tone === "after" ? "#16a34a" : "rgba(2,6,23,0.75)",
          }}
        >
          {label}
        </div>
      )}
    </div>
  )
}

export async function renderPostCard(
  post: PostPreview | null,
  { origin, before, after }: { origin: string; before: string | null; after: string | null },
): Promise<ImageResponse> {
  const [inter700, inter800, pacifico] = await fonts
  const icon = `${origin}/icon-512x512.png`
  const btc = `${origin}/images/bitcoin-logo.png`

  const status = !post || (!post.fixed && !post.underReview) ? null
    : post.fixed ? { text: "Fixed", bg: "#14532d", fg: "#86efac" } : { text: "Fix under review", bg: "#422006", fg: "#fcd34d" }
  const title = post?.title ?? ""
  const titleSize = title.length > 60 ? 46 : title.length > 38 ? 52 : title.length > 24 ? 60 : 68

  const image = new ImageResponse(
    (
      <div style={{ width: W, height: H, display: "flex", background: INK, color: "#fff", fontFamily: "Inter" }}>
        {/* Left: brand, the job (title, reward, place), the slogan */}
        <div style={{ display: "flex", flexDirection: "column", width: LEFT_W, padding: "48px 44px 46px 56px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <img src={icon} alt="" width={56} height={56} style={{ borderRadius: 14 }} />
            <div style={{ display: "flex", fontFamily: "Pacifico", fontSize: 38, marginTop: -6 }}>Ganamos</div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", flex: 1, justifyContent: "center", gap: 26 }}>
            {post ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 26 }}>
                {status && (
                  <div style={{ display: "flex" }}>
                    <div style={{ display: "flex", padding: "6px 16px", borderRadius: 999, background: status.bg, color: status.fg, fontSize: 22, fontWeight: 800 }}>
                      {status.text}
                    </div>
                  </div>
                )}
                <div style={{ display: "flex", fontSize: titleSize, fontWeight: 800, lineHeight: 1.08, letterSpacing: -1.2, lineClamp: 3 }}>
                  {title}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 24px 8px 10px", borderRadius: 999, background: "rgba(247,147,26,0.14)", border: "2px solid rgba(247,147,26,0.55)" }}>
                    <img src={btc} alt="" width={50} height={50} />
                    <div style={{ display: "flex", fontSize: 40, fontWeight: 800, color: "#ffb648" }}>
                      {post.fixed ? "Earned " : ""}{post.reward.toLocaleString("en-US")} sats
                    </div>
                  </div>
                </div>
                {post.place && (
                  <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 24, fontWeight: 700, color: "#94a3b8", marginTop: -8 }}>
                    <Pin />
                    {post.place}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 26 }}>
                <div style={{ display: "flex", flexDirection: "column", fontSize: 72, fontWeight: 800, lineHeight: 1.05, letterSpacing: -1.5 }}>
                  <span>Fix issues.</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
                    <span>Earn</span>
                    <span style={{ color: ORANGE }}>bitcoin</span>
                    <img src={btc} alt="" width={68} height={68} />
                  </div>
                </div>
                <div style={{ display: "flex", fontSize: 28, fontWeight: 700, color: "#cbd5e1", lineHeight: 1.35 }}>
                  Post a job with a reward in sats. Whoever fixes it gets paid.
                </div>
              </div>
            )}
          </div>

          {post ? (
            <div style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 28, fontWeight: 800 }}>
              <span>Fix issues. Earn</span>
              <span style={{ color: ORANGE }}>bitcoin</span>
              <img src={btc} alt="" width={34} height={34} />
            </div>
          ) : (
            <div style={{ display: "flex", fontSize: 24, fontWeight: 700, color: "#64748b" }}>ganamos.earth</div>
          )}
        </div>

        {/* Right: the job's photo(s) edge to edge, or the bounty map */}
        <div style={{ display: "flex", width: PW, height: PH, overflow: "hidden", background: "#0f172a", gap: before && after ? GAP : 0 }}>
          {before && after ? (
            <>
              <Photo src={before} w={PW_HALF} h={PH} label="BEFORE" tone="before" />
              <Photo src={after} w={PW_HALF} h={PH} label="AFTER" tone="after" />
            </>
          ) : before || after ? (
            <Photo src={(before || after)!} w={PW} h={PH} />
          ) : (
            <div style={{ display: "flex", position: "relative", width: PW, height: PH }}>
              <img src={`${origin}/og-map.jpg`} alt="" width={1800} height={945} style={{ position: "absolute", left: -600, top: -150, width: 1800, height: 945 }} />
            </div>
          )}
        </div>
      </div>
    ),
    {
      width: W,
      height: H,
      fonts: [
        { name: "Inter", data: inter700, weight: 700, style: "normal" },
        { name: "Inter", data: inter800, weight: 800, style: "normal" },
        { name: "Pacifico", data: pacifico, weight: 400, style: "normal" },
      ],
      headers: {
        // Status and photos change as a job is fixed; crawlers re-fetch within an hour
        "Cache-Control": "public, max-age=600, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  )
  return image
}
