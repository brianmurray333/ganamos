/* eslint-disable @next/next/no-img-element -- satori renders plain <img> */
import { ImageResponse } from "next/og"
import type { PostPreview } from "@/lib/post-preview"

/**
 * The 1200x630 link-preview card for a post (used by /api/og/post/[id]).
 * `post` null means a private or unknown post: the generic Ganamos card.
 */
const W = 1200
const H = 630
const INK = "#020617"
const GREEN = "#22c55e"
const LEFT_W = 620
// The photo panel on the right
const PW = W - LEFT_W - 56
const PH = H - 112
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
  const coin = `${origin}/satoshi-pet/v2/coin.png`

  const status = !post ? null : post.fixed ? { text: "Fixed", bg: "#14532d", fg: "#86efac" } : post.underReview ? { text: "Fix under review", bg: "#422006", fg: "#fcd34d" } : { text: "Open job", bg: "#052e16", fg: GREEN }
  const title = post?.title ?? "Fix your community. Earn Bitcoin."
  const titleSize = title.length > 38 ? 52 : title.length > 24 ? 60 : 68


  const image = new ImageResponse(
    (
      <div style={{ width: W, height: H, display: "flex", background: INK, color: "#fff", fontFamily: "Inter" }}>
        {/* Left: brand, status, title, reward, place */}
        <div style={{ display: "flex", flexDirection: "column", width: LEFT_W, padding: "52px 40px 52px 56px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <img src={icon} alt="" width={56} height={56} style={{ borderRadius: 14 }} />
            <div style={{ display: "flex", fontFamily: "Pacifico", fontSize: 38, marginTop: -6 }}>Ganamos</div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", flex: 1, justifyContent: "center", gap: 22 }}>
            {status && (
              <div style={{ display: "flex" }}>
                <div style={{ display: "flex", padding: "8px 18px", borderRadius: 999, background: status.bg, color: status.fg, fontSize: 24, fontWeight: 800 }}>
                  {status.text}
                </div>
              </div>
            )}
            <div style={{ display: "flex", fontSize: titleSize, fontWeight: 800, lineHeight: 1.05, letterSpacing: -1.5, lineClamp: 3 }}>
              {post ? title : (
                <div style={{ display: "flex", flexDirection: "column" }}>
                  <span>Fix your community.</span>
                  <span style={{ color: GREEN }}>Earn Bitcoin.</span>
                </div>
              )}
            </div>
            {post ? (
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <img src={coin} alt="" width={52} height={52} />
                <div style={{ display: "flex", flexDirection: "column" }}>
                  <div style={{ display: "flex", fontSize: 20, fontWeight: 700, color: "#94a3b8" }}>{post.fixed ? "Earned" : "Reward"}</div>
                  <div style={{ display: "flex", fontSize: 46, fontWeight: 800, color: "#fbbf24", lineHeight: 1 }}>
                    {post.reward.toLocaleString("en-US")} sats
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", fontSize: 28, fontWeight: 700, color: "#cbd5e1", lineHeight: 1.35 }}>
                Post a job with a reward in sats. Whoever fixes it gets paid.
              </div>
            )}
          </div>

          {post?.place ? (
            <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 26, fontWeight: 700, color: "#cbd5e1" }}>
              <Pin />
              {post.place}
            </div>
          ) : (
            <div style={{ display: "flex", fontSize: 24, fontWeight: 700, color: "#64748b" }}>ganamos.earth</div>
          )}
        </div>

        {/* Right: the post's photo(s), or the bounty map */}
        <div style={{ display: "flex", padding: "56px 56px 56px 0" }}>
          <div style={{ display: "flex", width: PW, height: PH, borderRadius: 32, overflow: "hidden", background: "#0f172a", gap: before && after ? GAP : 0 }}>
            {before && after ? (
              <>
                <Photo src={before} w={PW_HALF} h={PH} label="BEFORE" tone="before" />
                <Photo src={after} w={PW_HALF} h={PH} label="AFTER" tone="after" />
              </>
            ) : before || after ? (
              <Photo src={(before || after)!} w={PW} h={PH} />
            ) : (
              <div style={{ display: "flex", position: "relative", width: PW, height: PH }}>
                <img src={`${origin}/og-map.jpg`} alt="" width={1800} height={945} style={{ position: "absolute", left: -560, top: -170, width: 1800, height: 945 }} />
              </div>
            )}
          </div>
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
