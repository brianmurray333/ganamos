import { describe, it, expect } from "vitest"
import { isRelativePath, safeRedirectPath } from "@/lib/safe-redirect"

describe("safeRedirectPath", () => {
  it("follows allowed in-app paths, keeping their query", () => {
    expect(safeRedirectPath("/connect-pet")).toBe("/connect-pet")
    expect(safeRedirectPath("/pet/AB12CD")).toBe("/pet/AB12CD")
    expect(safeRedirectPath("/connect-pet?from=pet")).toBe("/connect-pet?from=pet")
    expect(safeRedirectPath("/wallet/withdraw")).toBe("/wallet/withdraw")
    expect(safeRedirectPath("/profile")).toBe("/profile")
    expect(safeRedirectPath("/post/abc")).toBe("/post/abc")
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
  })

  it("tells relative paths from other sites", () => {
    expect(isRelativePath("/auth/alexa-login?x=1")).toBe(true)
    expect(isRelativePath("//evil.example")).toBe(false)
    expect(isRelativePath("https://evil.example")).toBe(false)
  })
})
