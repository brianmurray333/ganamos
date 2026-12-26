import type React from "react"
import type { Metadata, Viewport } from "next"
import { Inter, Pacifico } from "next/font/google"
import "./globals.css"
import { ConditionalThemeProvider } from "@/components/conditional-theme-provider"
import { Toaster } from "@/components/ui/toast"
import { BottomNav } from "@/components/bottom-nav"
import { DesktopHeader } from "@/components/desktop-header"
import { MainContent } from "@/components/main-content"
import { ViewingAsBanner } from "@/components/viewing-as-banner"
import { AuthProvider } from "@/components/auth-provider"
import { JobAskNotices } from "@/components/job-ask-notices"
import { JoinRequestNotices } from "@/components/join-request-notices"
import { SendSatsSheetHost } from "@/components/send-sats-sheet"
import { ReceiveSatsSheetHost } from "@/components/receive-sats-sheet"
import { DonationModalProvider } from "@/components/donation-modal-provider"
import { DashboardCacheProvider } from "@/components/dashboard-cache-provider"
import { PendingReviewsProvider } from "@/components/pending-reviews"
import { GlobalLoadingOverlay } from "@/components/global-loading-overlay"
import { ImageFadeIn } from "@/components/image-fade-in"
import { LaunchSplash, LAUNCH_SPLASH_CSS, LAUNCH_SPLASH_SCRIPT } from "@/components/launch-splash"

const inter = Inter({ subsets: ["latin"] })
// Self-hosted (was a render-blocking Google Fonts stylesheet that delayed the
// first paint on PWA launch). Used via var(--font-pacifico).
const pacifico = Pacifico({ weight: "400", subsets: ["latin"], display: "swap", variable: "--font-pacifico" })

// iPhone portrait screens [CSS width, CSS height, pixel ratio] with a splash in /public/splash
const SPLASH_SCREENS: Array<[number, number, number]> = [
  [440, 956, 3], [420, 912, 3], [402, 874, 3], [430, 932, 3], [393, 852, 3], [428, 926, 3],
  [390, 844, 3], [414, 896, 3], [375, 812, 3], [414, 896, 2], [375, 667, 2],
]

export const metadata: Metadata = {
  title: "Ganamos! Bitcoin-Powered Job Marketplace",
  description: "Humans or agents post tasks with Bitcoin rewards complete them to earn sats. Autonomous bounty platform using Lightning Network micropayments and L402 protocol. No account required.",
  // Link previews for the site (pages like /post, /map and /satoshi-pet set their own)
  metadataBase: new URL("https://www.ganamos.earth"),
  openGraph: {
    title: "Ganamos! Fix your community. Earn Bitcoin.",
    description: "Post a job with a reward in sats. Whoever fixes it gets paid, instantly over Lightning.",
    url: "https://www.ganamos.earth",
    siteName: "Ganamos!",
    type: "website",
    images: [{ url: "/og-ganamos.jpg", width: 1200, height: 630, alt: "A map of the Bay Area with Bitcoin reward pins, one marked Cleaned up! +2,000 sats, next to the headline Fix your community. Earn Bitcoin." }],
    // An 8 s loop of the map; iMessage, Discord and Telegram play it, others show the image.
    // Absolute: Next resolves og:image against metadataBase but not og:video
    videos: [{ url: "https://www.ganamos.earth/og-ganamos.mp4", type: "video/mp4", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Ganamos! Fix your community. Earn Bitcoin.",
    description: "Post a job with a reward in sats. Whoever fixes it gets paid.",
    images: ["/og-ganamos.jpg"],
  },
  keywords: ["AI agent marketplace", "bounty platform", "Bitcoin jobs", "Lightning Network", "L402 protocol", "autonomous agent", "task economy", "earn Bitcoin"],
  // Via metadata (not hand-written <link>s) so a section layout like
  // /satoshi-pet can replace them with its own icons
  icons: {
    icon: [{ url: "/favicon.png", type: "image/png", sizes: "48x48" }],
    apple: "/icon-512x512.png",
  },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#020617" },
  ],
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className={pacifico.variable} suppressHydrationWarning>
      <head>
        <style dangerouslySetInnerHTML={{ __html: LAUNCH_SPLASH_CSS }} />
        <script dangerouslySetInnerHTML={{ __html: LAUNCH_SPLASH_SCRIPT }} />
        <link rel="preload" href="/splash/launch-icon.png" as="image" />
        {/* iOS launch splash: shown instead of a black screen while the app loads */}
        {SPLASH_SCREENS.map(([w, h, dpr]) => (
          <link
            key={`${w}x${h}@${dpr}`}
            rel="apple-touch-startup-image"
            href={`/splash/launch-${w * dpr}x${h * dpr}.png`}
            media={`(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)`}
          />
        ))}
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        {/* Theme color for iOS status bar - changes based on color scheme */}
        <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#020617" media="(prefers-color-scheme: dark)" />
        {/* Dev/test recorder: preview deployments only, never production */}
        {process.env.VERCEL_ENV === "preview" && (
          <script src="https://hive.sphinx.chat/js/staktrak.js" async></script>
        )}
        {/* Blocking script to prevent theme FOUC (Flash of Unstyled Content) */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var isDocs = window.location.hostname === 'docs.ganamos.earth';
                  var theme = localStorage.getItem('theme');
                  var dark = isDocs || theme === 'dark' || !theme ||
                    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
                  if (dark) {
                    document.documentElement.classList.add('dark');
                  } else {
                    document.documentElement.classList.remove('dark');
                  }
                } catch (e) {}
              })();
            `,
          }}
        />
      </head>
      <body className={inter.className}>
        <LaunchSplash />
        <AuthProvider>
          <GlobalLoadingOverlay />
          <ImageFadeIn />
          <DashboardCacheProvider>
            <DonationModalProvider>
              <ConditionalThemeProvider
                attribute="class"
                defaultTheme="dark"
                enableSystem
                disableTransitionOnChange
              >
                <PendingReviewsProvider>
                  <DesktopHeader />
                  <ViewingAsBanner />
                  <MainContent>
                    {children}
                  </MainContent>
                  <BottomNav />
                  {/* Send sats opens as a sheet from anywhere (openSendSats) */}
                  <SendSatsSheetHost />
                  <ReceiveSatsSheetHost />
                </PendingReviewsProvider>
                <Toaster />
                {/* "<Kid> wants more jobs" toasts for parents, on any page */}
                <JobAskNotices />
                {/* "<Name> wants to join <group>" toasts for group admins */}
                <JoinRequestNotices />
              </ConditionalThemeProvider>
            </DonationModalProvider>
          </DashboardCacheProvider>
        </AuthProvider>
      </body>
    </html>
  )
}
