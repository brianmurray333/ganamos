import type { Metadata } from "next"
import { headers } from "next/headers"
import { Press_Start_2P } from "next/font/google"
import { ArcadeLeaderboard } from "./arcade-leaderboard"

const arcade = Press_Start_2P({ weight: "400", subsets: ["latin"], display: "swap" })

export const metadata: Metadata = {
  title: "High Scores - Satoshi Pet",
  description: "The best Satoshi Pets in Flappy Pet, Sat Catcher and Pickleball. Play each game right in your browser.",
  alternates: { canonical: "https://satoshipet.com/leaderboard" },
  openGraph: {
    title: "High Scores - Satoshi Pet",
    description: "The best Satoshi Pets in every game. Play each one right in your browser.",
    url: "https://satoshipet.com/leaderboard",
    siteName: "Satoshi Pet",
    type: "website",
  },
}

export default function LeaderboardPage() {
  // satoshipet.com serves the landing page at "/"; elsewhere (ganamos.earth,
  // previews) it lives at /satoshi-pet
  const host = headers().get("host") ?? ""
  const homeHref = /(^|\.)(satoshipet\.com|satoshi\.pet)(:\d+)?$/.test(host) ? "/" : "/satoshi-pet"
  return <ArcadeLeaderboard fontClass={arcade.className} homeHref={homeHref} />
}
