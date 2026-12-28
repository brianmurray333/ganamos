import { describe, expect, it } from "vitest"
import {
  batteryBars,
  drawPetScreen,
  fitText,
  formatBalance,
  formatCoins,
  nextView,
  textWidth,
  wrapLines,
  Oled,
  type PetScreenData,
} from "@/lib/pet-screen/oled"
import { petHomeSprite } from "@/lib/pet-shop/pet-art"

const data = (extra: Partial<PetScreenData> = {}): PetScreenData => ({
  name: "Biscuit",
  coins: 33,
  balance: 2400,
  btcPrice: 95000,
  battery: 82,
  offline: false,
  sprite: null,
  ...extra,
})

const lit = (o: Oled, x0: number, y0: number, x1: number, y1: number) => {
  let n = 0
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) n += o.get(x, y)
  return n
}

describe("pet screen views", () => {
  it("cycles home, scores, job, home", () => {
    expect(nextView("home")).toBe("scores")
    expect(nextView("scores")).toBe("job")
    expect(nextView("job")).toBe("home")
  })
})

describe("the pet's number formats (renderPet)", () => {
  it("coins", () => {
    expect(formatCoins(33)).toBe("33")
    expect(formatCoins(999)).toBe("999")
    expect(formatCoins(1500)).toBe("1.5k")
    expect(formatCoins(123456)).toBe("123k")
  })
  it("balance, with dollars when there's a price", () => {
    expect(formatBalance(950, null)).toBe("950")
    expect(formatBalance(2400, 95000)).toBe("2.4k \u00b7 $2")
    expect(formatBalance(24500, null)).toBe("24k")
    expect(formatBalance(1_250_000, null)).toBe("1.3M")
  })
  it("battery bars", () => {
    expect([90, 50, 15, 5].map(batteryBars)).toEqual([3, 2, 1, 0])
  })
})

describe("text that fits the screen", () => {
  it("cuts with .. as the pet does", () => {
    const t = fitText("A very long job title that cannot fit", 60)
    expect(t.endsWith("..")).toBe(true)
    expect(textWidth(t)).toBeLessThanOrEqual(60)
    expect(fitText("Short", 60)).toBe("Short")
  })
  it("wraps onto two lines, cutting the second", () => {
    const lines = wrapLines("Rake the leaves in the back yard and then sweep the porch twice", 116, 2)
    expect(lines).toHaveLength(2)
    for (const l of lines) expect(textWidth(l)).toBeLessThanOrEqual(116)
    expect(lines[1].endsWith("..")).toBe(true)
  })
})

describe("home screen", () => {
  it("draws only C: and B:, never H: or F: (rows 26 to 51 on the left stay dark)", () => {
    const o = drawPetScreen("home", data())
    expect(lit(o, 0, 13, 40, 24)).toBeGreaterThan(0) // C:
    expect(lit(o, 0, 54, 40, 63)).toBeGreaterThan(0) // B:
    expect(lit(o, 0, 26, 50, 51)).toBe(0) // where H: and F: would be
  })
  it("leaves out what isn't known", () => {
    const o = drawPetScreen("home", data({ coins: null, balance: null, battery: null }))
    expect(lit(o, 0, 13, 50, 63)).toBe(0)
    expect(lit(o, 108, 0, 127, 8)).toBe(0)
  })
  it("shows the crossed-out Wi-Fi offline", () => {
    expect(lit(drawPetScreen("home", data()), 98, 0, 106, 7)).toBe(0)
    expect(lit(drawPetScreen("home", data({ offline: true })), 98, 0, 106, 7)).toBeGreaterThan(0)
  })
  it("draws the pet where the server placed it", () => {
    const o = drawPetScreen("home", data({ sprite: petHomeSprite("cat", null) }))
    expect(lit(o, 60, 20, 120, 63)).toBeGreaterThan(100)
  })
})

describe("cards", () => {
  it("scores and job say when there's nothing", () => {
    const empty = drawPetScreen("scores", data({ scores: [] }))
    const loading = drawPetScreen("scores", data())
    expect(lit(empty, 4, 15, 123, 60)).toBeGreaterThan(lit(loading, 4, 15, 123, 60))
    const none = drawPetScreen("job", data({ job: null }))
    expect(lit(none, 4, 15, 123, 60)).toBeGreaterThan(0)
  })
})
