/**
 * Where to send someone after they sign in or sign up.
 *
 * `?redirect=` comes from the URL, so anyone can put anything in it. We only
 * follow same-origin relative paths that are on this list; everything else
 * goes home. (No "https://…", "//host" or "/\host" tricks: those leave the app.)
 */
const ALLOWED_REDIRECT_PATHS = ["/wallet", "/profile", "/connect-pet", "/post/", "/pet/", "/groups/join/"]

/** A path on this site ("/x"), never a URL to another one. */
export function isRelativePath(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== "string") return false
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return false
  try {
    const base = "https://app.invalid"
    return new URL(raw, base).origin === base
  } catch {
    return false
  }
}

/** The redirect target if it's allowed, else `fallback`. Keeps its query (e.g. ?from=pet). */
export function safeRedirectPath(raw: string | null | undefined, fallback = "/"): string {
  if (!isRelativePath(raw)) return fallback
  const url = new URL(raw, "https://app.invalid")
  const path = url.pathname
  const allowed =
    path === "/" ||
    ALLOWED_REDIRECT_PATHS.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p || path.startsWith(`${p}/`)))
  return allowed ? `${path}${url.search}${url.hash}` : fallback
}

/**
 * `path` with `?redirect=<target>` added, so the next page knows where to send
 * the user after sign-in. Only allow-listed targets are carried; home is left off.
 */
export function withRedirect(path: string, redirect: string | null | undefined): string {
  const target = safeRedirectPath(redirect)
  if (target === "/") return path
  return `${path}${path.includes("?") ? "&" : "?"}redirect=${encodeURIComponent(target)}`
}

/** localStorage key for a redirect that has to survive leaving the site (Google sign-in) */
export const REDIRECT_STORAGE_KEY = "auth_redirect"
/** A remembered redirect older than this is ignored, so it can't hijack a much later sign-in */
export const REDIRECT_MAX_AGE_MS = 60 * 60 * 1000

/** Remember where to go after a sign-in that leaves the site and comes back to /auth/callback. */
export function rememberRedirect(redirect: string | null | undefined, now = Date.now()): void {
  const target = safeRedirectPath(redirect)
  try {
    if (target === "/") localStorage.removeItem(REDIRECT_STORAGE_KEY)
    else localStorage.setItem(REDIRECT_STORAGE_KEY, JSON.stringify({ path: target, at: now }))
  } catch {
    // Private mode or storage blocked: they land on the home page instead
  }
}

/**
 * The remembered redirect, if it's recent and still allowed; null otherwise.
 * Always clears it, so it is used at most once.
 */
export function takeRememberedRedirect(now = Date.now()): string | null {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(REDIRECT_STORAGE_KEY)
    localStorage.removeItem(REDIRECT_STORAGE_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const saved = JSON.parse(raw)
    if (typeof saved?.path !== "string" || typeof saved?.at !== "number") return null
    const age = now - saved.at
    if (age < 0 || age > REDIRECT_MAX_AGE_MS) return null
    const target = safeRedirectPath(saved.path)
    return target === "/" ? null : target
  } catch {
    // An old plain-text value (no timestamp): too old to trust
    return null
  }
}
