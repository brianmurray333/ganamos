import type { Metadata } from "next"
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
  return <ArcadeLeaderboard fontClass={arcade.className} />
}
