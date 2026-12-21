import { Metadata, Viewport } from "next"
import localFont from "next/font/local"

// Landing page fonts, exposed as CSS variables (landing.tsx / landing.css).
// Bundled (./fonts) rather than fetched from Google Fonts at build time: that
// download failed intermittently and broke builds.
const baloo = localFont({
  src: "./fonts/baloo2-latin-var.woff2",
  weight: "600 800",
  display: "swap",
  variable: "--spv-baloo",
})
const nunito = localFont({
  src: "./fonts/nunito-latin-var.woff2",
  weight: "400 800",
  display: "swap",
  variable: "--spv-nunito",
})
const arcade = localFont({
  src: "./fonts/press-start-2p-latin.woff2",
  weight: "400",
  display: "swap",
  variable: "--spv-arcade",
})

export const metadata: Metadata = {
  // Resolves the Open Graph image (opengraph-image.jpg, a still of the
  // animated hero) and the looping video to absolute URLs
  metadataBase: new URL("https://satoshipet.com"),
  title: "Satoshi Pet - Make Bitcoin Physical & Fun",
  description: "A cute hardware companion that reacts to your Bitcoin activity. Perfect for making Bitcoin tangible for the whole family.",
  keywords: ["bitcoin", "hardware", "education", "kids", "satoshi", "pet", "lightning"],
  authors: [{ name: "Ganamos" }],
  // PNG first: iOS (Safari and Chrome) can't use SVG icons
  icons: {
    icon: [
      // ?v=3: a bigger paw (v=2 replaced the old cat icon at the same paths)
      { url: "/satoshi-pet/icon-48.png?v=3", type: "image/png", sizes: "48x48" },
      { url: "/satoshi-pet-favicon.svg?v=3", type: "image/svg+xml" },
    ],
    shortcut: "/satoshi-pet/favicon.ico?v=3",
    apple: "/satoshi-pet/apple-touch-icon.png?v=3",
  },
  openGraph: {
    title: "Satoshi Pet - Make Bitcoin Physical & Fun",
    description: "A cute hardware companion that reacts to your Bitcoin activity. Perfect for making Bitcoin tangible for the whole family.",
    url: "https://satoshipet.com",
    siteName: "Satoshi Pet",
    type: "website",
    // A 12 s loop of the animated hero; iMessage, Discord and Telegram play it, others show the image
    // Absolute: Next resolves og:image against metadataBase but not og:video
    videos: [{ url: "https://satoshipet.com/satoshi-pet/og-loop-v2.mp4", type: "video/mp4", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Satoshi Pet - Make Bitcoin Physical & Fun",
    description: "A cute hardware companion that reacts to your Bitcoin activity.",
  },
  robots: {
    index: true,
    follow: true,
  },
}

export const viewport: Viewport = {
  themeColor: "#8b5cf6", // Purple to match the pet branding
}

export default function SatoshiPetLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // satoshipet.com has its own header. The Ganamos header and bottom nav hide
  // themselves on /satoshi-pet paths, but on satoshipet.com the browser path is
  // "/" (middleware rewrite), so they would render; hide them here instead. As a
  // stylesheet in this layout it applies in the server render too (no flash).
  return (
    <div className={`${baloo.variable} ${nunito.variable} ${arcade.variable}`} style={{ display: "contents" }}>
      <style>{`[data-app-chrome]{display:none!important}main[data-app-main]{padding-top:0!important;background:transparent!important}`}</style>
      {children}
    </div>
  )
}

