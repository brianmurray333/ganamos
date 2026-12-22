/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach } from "vitest"
import {
  isRelativePath,
  safeRedirectPath,
  withRedirect,
  rememberRedirect,
  takeRememberedRedirect,
  REDIRECT_STORAGE_KEY,
  REDIRECT_MAX_AGE_MS,
} from "@/lib/safe-redirect"

describe("safeRedirectPath", () => {
  it("follows allowed in-app paths, keeping their query", () => {
    expect(safeRedirectPath("/connect-pet")).toBe("/connect-pet")
    expect(safeRedirectPath("/pet/AB12CD")).toBe("/pet/AB12CD")
    expect(safeRedirectPath("/connect-pet?from=pet")).toBe("/connect-pet?from=pet")
    expect(safeRedirectPath("/wallet/withdraw")).toBe("/wallet/withdraw")
    expect(safeRedirectPath("/profile")).toBe("/profile")
    expect(safeRedirectPath("/post/abc")).toBe("/post/abc")
    expect(safeRedirectPath("/groups/join/ABC123")).toBe("/groups/join/ABC123")
    expect(safeRedirectPath("/")).toBe("/")
  })

  it("sends anything else home", () => {
    expect(safeRedirectPath(null)).toBe("/")
    expect(safeRedirectPath("")).toBe("/")
    expect(safeRedirectPath("https://evil.example/connect-pet")).toBe("/")
    expect(safeRedirectPath("//evil.example/connect-pet")).toBe("/")
    expect(safeRedirectPath("/\\evil.example")).toBe("/")
    expect(safeRedirectPath("javascript:alert(1)")).toBe("/")
    expect(safeRedirectPath("/connect-pets")).toBe("/")
    expect(safeRedirectPath("/admin")).toBe("/")
    expect(safeRedirectPath("/admin", "/profile")).toBe("/profile")
    // Only invites under /groups/join/, not the rest of /groups
    expect(safeRedirectPath("/groups/abc")).toBe("/")
    expect(safeRedirectPath("/groups/join")).toBe("/")
  })

  it("never leaves the site, however the target is dressed up", () => {
    const attacks = [
      "///evil.example",
      "/\\/evil.example",
      "\\\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      " //evil.example",
      "%2F%2Fevil.example",
      "/%2F%2Fevil.example",
      "/%5Cevil.example",
      "/.//evil.example",
      "/pet/../admin",
      "/pet/%2e%2e/admin",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http:evil.example",
      "https:/evil.example",
      "/pet/AB12CD@evil.example",
    ]
    for (const raw of attacks) {
      const out = safeRedirectPath(raw)
      // Always a path on this site: starts with one "/" and no host
      expect(out.startsWith("/"), raw).toBe(true)
      expect(out.startsWith("//") || out.startsWith("/\\"), raw).toBe(false)
      expect(new URL(out, "https://www.ganamos.earth").origin, raw).toBe("https://www.ganamos.earth")
    }
    expect(safeRedirectPath("/pet/../admin")).toBe("/")
    expect(safeRedirectPath("/.//evil.example")).toBe("/")
    expect(safeRedirectPath("/\t/evil.example")).toBe("/")
  })

  it("tells relative paths from other sites", () => {
    expect(isRelativePath("/auth/alexa-login?x=1")).toBe(true)
    expect(isRelativePath("//evil.example")).toBe(false)
    expect(isRelativePath("https://evil.example")).toBe(false)
  })
})

describe("withRedirect", () => {
  it("adds an allowed target, encoded", () => {
    expect(withRedirect("/auth/login", "/pet/AB12CD")).toBe("/auth/login?redirect=%2Fpet%2FAB12CD")
    expect(withRedirect("/auth/login?error=x", "/groups/join/ABC")).toBe(
      "/auth/login?error=x&redirect=%2Fgroups%2Fjoin%2FABC",
    )
    expect(withRedirect("https://www.ganamos.earth/auth/callback", "/pet/AB12CD")).toBe(
      "https://www.ganamos.earth/auth/callback?redirect=%2Fpet%2FAB12CD",
    )
  })

  it("leaves home and anything not allowed off", () => {
    expect(withRedirect("/auth/login", "/")).toBe("/auth/login")
    expect(withRedirect("/auth/login", null)).toBe("/auth/login")
    expect(withRedirect("/auth/login", "//evil.example")).toBe("/auth/login")
    expect(withRedirect("/auth/login", "https://evil.example/pet/X")).toBe("/auth/login")
    expect(withRedirect("/auth/login", "/admin")).toBe("/auth/login")
  })
})

describe("remembered redirect (Google sign-in)", () => {
  beforeEach(() => localStorage.clear())

  it("is used once, within the hour", () => {
    rememberRedirect("/pet/AB12CD", 1_000)
    expect(takeRememberedRedirect(1_000 + 60_000)).toBe("/pet/AB12CD")
    // Taken: gone
    expect(localStorage.getItem(REDIRECT_STORAGE_KEY)).toBeNull()
    expect(takeRememberedRedirect(1_000 + 60_000)).toBeNull()
  })

  it("is ignored (and cleared) once it's over an hour old", () => {
    rememberRedirect("/pet/AB12CD", 1_000)
    expect(takeRememberedRedirect(1_000 + REDIRECT_MAX_AGE_MS + 1)).toBeNull()
    expect(localStorage.getItem(REDIRECT_STORAGE_KEY)).toBeNull()
  })

  it("ignores old plain-text values, tampered values and other sites", () => {
    localStorage.setItem(REDIRECT_STORAGE_KEY, "/pet/AB12CD")
    expect(takeRememberedRedirect()).toBeNull()
    localStorage.setItem(REDIRECT_STORAGE_KEY, JSON.stringify({ path: "//evil.example", at: Date.now() }))
    expect(takeRememberedRedirect()).toBeNull()
    localStorage.setItem(REDIRECT_STORAGE_KEY, JSON.stringify({ path: "/pet/X", at: Date.now() + 10 * 60_000 }))
    expect(takeRememberedRedirect()).toBeNull()
  })

  it("only stores allowed targets", () => {
    rememberRedirect("https://evil.example")
    expect(localStorage.getItem(REDIRECT_STORAGE_KEY)).toBeNull()
    rememberRedirect("/pet/AB12CD")
    rememberRedirect("/") // home clears an older one
    expect(localStorage.getItem(REDIRECT_STORAGE_KEY)).toBeNull()
  })
})
