/**
 * Where to send someone after they sign in or sign up.
 *
 * `?redirect=` comes from the URL, so anyone can put anything in it. We only
 * follow same-origin relative paths that are on this list; everything else
 * goes home. (No "https://…", "//host" or "/\host" tricks: those leave the app.)
 */
const ALLOWED_REDIRECT_PATHS = ["/wallet", "/profile", "/connect-pet", "/post/", "/pet/"]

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
