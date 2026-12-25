import { createMiddlewareClient } from "@supabase/auth-helpers-nextjs"
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { isRelativePath } from "@/lib/safe-redirect"
import { normalizeReferralUsername } from "@/lib/referral-username"
import { PREVIEW_TOKEN_HEADER } from "@/lib/post-share-link"
import { RETURNS_POLICY_HREF, STORE_POLICY_PATHS } from "@/lib/store-policies"

export async function middleware(req: NextRequest) {
  const res = NextResponse.next()
  const host = req.headers.get("host") || ""
  const path = req.nextUrl.pathname

  // SECURITY: Block malicious path patterns (webshell/backdoor scanners)
  // These are common attack patterns that should never be valid requests
  const suspiciousPatterns = [
    /\.php$/i,                    // PHP files - we're Next.js, not PHP
    /\.asp$/i,                    // ASP files
    /\.aspx$/i,                   // ASPX files
    /\.cgi$/i,                    // CGI scripts
    /\/wp-admin/i,                // WordPress admin
    /\/wp-content/i,              // WordPress content
    /\/wp-includes/i,             // WordPress includes
    /\/xmlrpc\.php/i,             // WordPress XML-RPC
    /\/\.env/i,                   // Environment files
    /\/\.git/i,                   // Git directories
    /\/\.well-known\/.*\.php/i,   // PHP in well-known
    /\/admin\/.*\.php/i,          // PHP in admin paths
    /\/cgi-bin/i,                 // CGI bin directory
    /\/phpmyadmin/i,              // phpMyAdmin
    /\/pma\//i,                   // phpMyAdmin shorthand
    /\/mysql/i,                   // MySQL admin panels
    /\/config\.(php|bak|old)/i,   // Config file probing
    /\/backup/i,                  // Backup directory probing
  ]

  const isSuspicious = suspiciousPatterns.some(pattern => pattern.test(path))
  if (isSuspicious) {
    // Return 404 immediately - don't give attackers any information
    // Log for monitoring (but keep it minimal to avoid log spam)
    console.log(`[MW-SECURITY] Blocked suspicious request: ${path}`)
    return new NextResponse(null, { status: 404 })
  }

  // DEBUG: Log what host we're seeing (to diagnose www redirect)
  console.log(`[MW] host="${host}" path="${path}" url="${req.url}"`)

  // CORS: Allow docs.ganamos.earth to call API routes on www.ganamos.earth
  const origin = req.headers.get("origin")
  const isDocsOrigin = origin === "https://docs.ganamos.earth" || origin === "http://docs.ganamos.earth:3457"
  if (isDocsOrigin && path.startsWith("/api/")) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": origin!,
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Expose-Headers": "WWW-Authenticate",
      "Access-Control-Max-Age": "86400",
    }

    if (req.method === "OPTIONS") {
      return new NextResponse(null, { status: 204, headers: corsHeaders })
    }

    const response = NextResponse.next()
    Object.entries(corsHeaders).forEach(([key, value]) => {
      response.headers.set(key, value)
    })
    return response
  }

  // CRITICAL: Redirect non-www to www for ganamos.earth
  // This ensures cookies (set on www.ganamos.earth) are always sent
  // Without this, users get logged out when accessing ganamos.earth (no www)
  if (host === "ganamos.earth") {
    const url = req.nextUrl.clone()
    url.host = "www.ganamos.earth"
    console.log(`[MW] Redirecting non-www to www: ${req.url} -> ${url.toString()}`)
    return NextResponse.redirect(url, 301) // 301 = permanent redirect (good for SEO)
  }

  // Handle docs.ganamos.earth subdomain — rewrite to /docs routes
  const isDocsDomain = host === "docs.ganamos.earth" || host === "docs.ganamos.earth:3457"

  if (isDocsDomain) {
    if (path === "/" || path === "") {
      return NextResponse.rewrite(new URL("/docs", req.url))
    }
    // Static assets and well-known files pass through
    if (path.startsWith("/openapi.json") || path.startsWith("/.well-known") || path.startsWith("/_next")) {
      return res
    }
    // If path already starts with /docs, use as-is (avoids /docs/docs/demo double-prefix)
    if (path.startsWith("/docs")) {
      return NextResponse.rewrite(new URL(path, req.url))
    }
    // Otherwise prepend /docs (e.g. /demo → /docs/demo)
    return NextResponse.rewrite(new URL(`/docs${path}`, req.url))
  }

  // The returns policy is a section of the shipping page (no separate refunds
  // page); keep old /refunds links working on every domain
  if (path === "/refunds") {
    return NextResponse.redirect(new URL(RETURNS_POLICY_HREF, req.url))
  }

  // Handle Satoshi Pet domains - rewrite to /satoshi-pet routes
  const isSatoshiPetDomain = 
    host.includes("satoshipet.com") || 
    host.includes("satoshi.pet")

  if (isSatoshiPetDomain) {
    // The page's own data calls (same origin): leaderboard scores and the BTC
    // price. Anything else on this domain still goes to the landing page.
    if (path === "/api/leaderboard" || path === "/api/bitcoin-price" || path === "/api/referrals/leaderboard") {
      return res
    }
    // If at root, rewrite to /satoshi-pet
    if (path === "/" || path === "") {
      return NextResponse.rewrite(new URL("/satoshi-pet", req.url))
    }
    // The leaderboard page
    if (path === "/leaderboard") {
      return NextResponse.rewrite(new URL("/satoshi-pet/leaderboard", req.url))
    }
    // Policy pages (shipping and returns, contact, privacy, terms), served on the
    // store's own domain with the store layout (lib/store-policies.ts)
    if (STORE_POLICY_PATHS.includes(path)) {
      return NextResponse.rewrite(new URL(`/satoshi-pet${path}`, req.url))
    }
    // The setup guide (linked from order emails and the order page)
    if (path === "/setup") {
      return NextResponse.rewrite(new URL("/satoshi-pet/setup", req.url))
    }
    // If at /order/*, rewrite to /satoshi-pet/order/* (keep the query: it carries the ?t= access token)
    if (path.startsWith("/order/")) {
      return NextResponse.rewrite(new URL(`/satoshi-pet${path}${req.nextUrl.search}`, req.url))
    }
    // Already on /satoshi-pet paths, continue normally
    if (path.startsWith("/satoshi-pet")) {
      return res
    }
    // A friend's referral link: satoshipet.com/<username> (reserved names
    // above and in lib/referral-username.ts are never usernames). The page
    // sends anything that isn't a valid referrer to the homepage.
    const referral = /^\/[^/]+\/?$/.test(path) ? normalizeReferralUsername(path.replace(/^\/|\/$/g, "")) : null
    if (referral) {
      return NextResponse.rewrite(new URL(`/satoshi-pet/r/${referral}`, req.url))
    }
    // For any other path on satoshi pet domain, redirect to root
    return NextResponse.redirect(new URL("/", req.url))
  }

  // The Satoshi Pet leaderboard links to /leaderboard (its satoshipet.com URL);
  // on other hosts (Vercel previews, ganamos.earth) the page lives under /satoshi-pet
  if (path === "/leaderboard") {
    return NextResponse.redirect(new URL("/satoshi-pet/leaderboard", req.url))
  }

  // Handle /pet and the retired /pet-store page on main domain: redirect to satoshipet.com
  if ((path === "/pet" || path === "/pet-store") && !isSatoshiPetDomain) {
    return NextResponse.redirect(new URL("https://satoshipet.com"))
  }

  // Protected routes require authentication
  // Note: /post/new is NOT protected - it supports anonymous posting with Lightning payment
  // Note: / (home) and /map allow anonymous access - users see sign-up prompts for restricted features
  const protectedRoutes = ["/wallet", "/profile"]
  const isProtectedRoute = protectedRoutes.some((route) => path.startsWith(route))

  // Auth routes for redirecting authenticated users
  const authRoutes = ["/auth/login", "/auth/register"]
  const isExactAuthRoute = authRoutes.includes(path)

  // Only do auth checks for routes that need it
  if (isProtectedRoute || isExactAuthRoute) {
    const supabase = createMiddlewareClient({ req, res })

    // Get session - wrap in try-catch to handle stale/invalid refresh tokens gracefully
    let session = null
    try {
      const { data } = await supabase.auth.getSession()
      session = data.session
    } catch (error: unknown) {
      // This happens when user has stale cookies with an invalid refresh token
      // (e.g., token expired, revoked, or user logged out elsewhere)
      // Just treat as no session - user will be redirected to login
      if (error && typeof error === 'object' && 'code' in error && error.code === 'refresh_token_not_found') {
        console.log('[MW] Stale refresh token detected, treating as logged out')
      } else {
        console.error('[MW] Auth error:', error)
      }
    }

    // DEBUG: Log auth check details for protected routes (especially /profile)
    if (path === '/profile' || path.startsWith('/profile')) {
      console.log('[MW-DEBUG] Profile route auth check', {
        path,
        hasSession: !!session,
        userId: session?.user?.id,
        userEmail: session?.user?.email,
        isPrefetch: req.headers.get('purpose') === 'prefetch' || req.headers.get('x-middleware-prefetch') === '1',
        timestamp: new Date().toISOString(),
      })
    }

    // SECURITY: Check if user account is suspended
    // Skip this check for the suspended page itself and API routes
    if (session && isProtectedRoute && path !== '/auth/suspended') {
      const { data: profile } = await supabase
        .from('profiles')
        .select('status')
        .eq('id', session.user.id)
        .single()

      if (profile?.status === 'suspended') {
        console.log('[MW-SECURITY] Suspended user blocked:', {
          userId: session.user.id,
          email: session.user.email,
          attemptedPath: path,
          timestamp: new Date().toISOString(),
        })
        // Sign out the user and redirect to suspended page
        await supabase.auth.signOut()
        return NextResponse.redirect(new URL('/auth/suspended', req.url))
      }
    }

    if (isProtectedRoute && !session) {
      // DEBUG: Log when redirecting to login
      console.log('[MW-DEBUG] No session, redirecting to login', {
        path,
        isPrefetch: req.headers.get('purpose') === 'prefetch' || req.headers.get('x-middleware-prefetch') === '1',
      })
      // Redirect to login with return URL
      const redirectUrl = new URL("/auth/login", req.url)
      // Keep the query: a deep link like /profile?sheet=pet-setup&code=…
      // must still open its sheet after sign-in (it used to land on a bare
      // /profile). Sign-in only follows allow-listed paths (safeRedirectPath).
      redirectUrl.searchParams.set("redirect", `${path}${req.nextUrl.search}`)
      return NextResponse.redirect(redirectUrl)
    }

    if (isExactAuthRoute && session) {
      // Redirect authenticated users away from auth pages
      const redirectTo = req.nextUrl.searchParams.get("redirect")
      // Same-origin paths only: never bounce a signed-in visitor to another site
      if (isRelativePath(redirectTo) && !authRoutes.includes(redirectTo)) {
        return NextResponse.redirect(new URL(redirectTo, req.url))
      }
      return NextResponse.redirect(new URL("/", req.url))
    }
  }

  // A private post's share link (/post/<id>?p=<token>, lib/post-share-link.ts):
  // hand the token to the post layout's metadata, which can't read the query.
  // The layout verifies it; a client-sent header is always replaced or dropped.
  if (path.startsWith("/post/")) {
    const headers = new Headers(req.headers)
    headers.delete(PREVIEW_TOKEN_HEADER)
    const token = req.nextUrl.searchParams.get("p")
    if (token && /^[A-Za-z0-9_-]{22}$/.test(token)) headers.set(PREVIEW_TOKEN_HEADER, token)
    return NextResponse.next({ request: { headers } })
  }

  return res
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder assets
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2)$).*)",
  ],
}
