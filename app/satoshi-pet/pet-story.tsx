"use client"

/**
 * "How it works" in three plain sections: Earn, Play, Care. Each shows the
 * pet's screen doing that thing; Play is live (tap the pet to play Flappy Pet
 * or Sat Catcher).
 */
import { useState } from "react"
import { Bird, Coins, type LucideIcon } from "lucide-react"
import { PetScreen, type PetScreenMode } from "./pet-screen"

type Game = "flappy" | "satcatcher"

const GAMES: { id: Game; name: string; Icon: LucideIcon; label: string }[] = [
  { id: "flappy", name: "Flappy Pet", Icon: Bird, label: "Play Flappy Pet: tap to flap" },
  { id: "satcatcher", name: "Sat Catcher", Icon: Coins, label: "Play Sat Catcher: tap to turn around" },
]

const STEPS = [
  {
    id: "earn",
    eyebrow: "Earn",
    title: "Jobs keep it alive",
    body: "Kids earn sats doing jobs posted in Ganamos. Every sat lands on the pet, and pays for its food.",
    mode: "home" as PetScreenMode,
    label: "The pet's home screen, then a new job alert",
  },
  {
    id: "play",
    eyebrow: "Play",
    title: "Games keep it happy",
    body: "Playing makes the pet happy. Play solo, or with friends for real sats: winner takes the pot.",
    mode: null,
    label: "",
  },
  {
    id: "care",
    eyebrow: "Care",
    title: "Food keeps it fed",
    body: "Feed it a few times a day with the coins it earned. Forget, and it gets sad.",
    mode: "feed" as PetScreenMode,
    label: "The food menu, then the pet eating",
  },
] as const

export function PetStory() {
  const [game, setGame] = useState<Game>("flappy")
  const current = GAMES.find((g) => g.id === game)!

  return (
    <section aria-labelledby="how-title" className="py-14 sm:py-20">
      <h2 id="how-title" className="mx-auto max-w-3xl px-4 text-center text-2xl font-bold tracking-tight text-balance sm:text-4xl">
        Make Bitcoin physical, fun and rewarding for your kids
      </h2>

      <div className="mt-10 space-y-14 sm:mt-14 sm:space-y-20">
        {STEPS.map((s, i) => {
          const flip = i % 2 === 1
          return (
            <div
              key={s.id}
              id={s.id}
              className={`mx-auto grid max-w-6xl scroll-mt-20 items-center gap-5 px-4 md:gap-10 ${
                flip ? "md:grid-cols-[minmax(0,8fr)_minmax(0,5fr)]" : "md:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]"
              }`}
            >
              <div className={`text-center md:text-left ${flip ? "md:order-last" : ""}`}>
                <p className="text-sm font-semibold uppercase tracking-[0.12em] text-[#F7931A]">{s.eyebrow}</p>
                <h3 className="mt-2 text-2xl font-bold tracking-tight sm:text-4xl">{s.title}</h3>
                <p className="mx-auto mt-3 max-w-md text-white/65 md:mx-0">{s.body}</p>
                {s.id === "play" && (
                  <div className="mt-5 flex justify-center gap-2 md:justify-start" role="tablist" aria-label="Games">
                    {GAMES.map(({ id, name, Icon }) => (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={game === id}
                        onClick={() => setGame(id)}
                        className={`inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                          game === id ? "bg-[#F7931A] text-[#1d1100]" : "bg-white/5 text-white/70 ring-1 ring-white/15 hover:bg-white/10"
                        }`}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                        {name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <PetScreen
                mode={s.mode ?? game}
                label={s.mode ? s.label : current.label}
                frame="responsive"
                showHint={s.id === "play"}
                className="mx-auto w-full max-w-md md:max-w-3xl"
              />
            </div>
          )
        })}
      </div>
    </section>
  )
}
