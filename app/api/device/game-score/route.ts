import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limiter"
import { getDeviceIdFromRequest, maskDeviceId } from "@/lib/device-identity"
import { GAME_TYPES, parseGameType } from "@/lib/game-types"
import type { GameType } from "@/lib/game-types"
import { gameBestsForDevice, type GameBest } from "@/lib/game-bests"
import { acceptsScoreFrom } from "@/lib/game-score-firmware"

export const dynamic = "force-dynamic"

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>

interface DeviceRecord {
  id: string
  user_id: string
  pet_name: string | null
  firmware_version: string | null
}

interface LeaderboardRow {
  rank: number
  petName: string
  score: number
  deviceId: string
  isYou: boolean
  entryId: string | null
}

async function fetchDevice(
  supabase: SupabaseClient,
  deviceId: string,
): Promise<DeviceRecord | null> {
  const { data, error } = await supabase
    .from("devices")
    .select("id, user_id, pet_name, firmware_version")
    .eq("id", deviceId)
    .eq("status", "paired")
    .maybeSingle()

  if (error) {
    console.error("[game-score] Device lookup failed:", error)
    return null
  }

  return data
}

async function buildLeaderboardResponse(
  supabase: SupabaseClient,
  game: GameType,
  deviceId?: string,
  fallbackPetName?: string | null,
) {
  const leaderboardQuery = supabase
    .from("flappy_bird_game")
    // Left join: a removed pet's scores stay on the board under the name it had
    .select("id, score, device_id, created_at, pet_name, devices(pet_name)")
    .eq("game", game)
    .order("score", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(5)

  const { data: rows, error: leaderboardError } = await leaderboardQuery

  if (leaderboardError) {
    throw leaderboardError
  }

  const leaderboard: LeaderboardRow[] =
    rows?.map((row, index) => ({
      rank: index + 1,
      petName: (row.devices as { pet_name?: string | null } | null)?.pet_name || row.pet_name || "Pet",
      score: row.score,
      deviceId: row.device_id,
      isYou: deviceId ? row.device_id === deviceId : false,
      entryId: row.id,
    })) ?? []

  let personalBest: number | null = null
  let yourRank: number | null = null
  let yourEntry: LeaderboardRow | null = null

  if (deviceId) {
    const { data: bestRows, error: bestError } = await supabase
      .from("flappy_bird_game")
      .select("score")
      .eq("game", game)
      .eq("device_id", deviceId)
      .order("score", { ascending: false })
      .limit(1)

    if (bestError) {
      throw bestError
    }

    if (bestRows && bestRows.length > 0) {
      personalBest = bestRows[0].score

      const { count, error: rankError } = await supabase
        .from("flappy_bird_game")
        .select("score", { count: "exact", head: true })
        .eq("game", game)
        .gt("score", personalBest)

      if (rankError) {
        throw rankError
      }

      yourRank = ((count as number) || 0) + 1

      const onBoardIndex = leaderboard.findIndex(
        (entry) => entry.deviceId === deviceId,
      )

      if (onBoardIndex === -1) {
        yourEntry = {
          rank: yourRank,
          petName: fallbackPetName ?? "You",
          score: personalBest,
          deviceId,
          isYou: true,
          entryId: null,
        }
      } else {
        leaderboard[onBoardIndex].rank = onBoardIndex + 1
      }
    }
  }

  return {
    leaderboard,
    personalBest,
    yourRank,
    yourEntry,
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const deviceId = getDeviceIdFromRequest(request, body)

    if (!deviceId) {
      return NextResponse.json(
        {
          success: false,
          error: "Device ID required",
        },
        { status: 400 },
      )
    }

    // Rate limiting check
    const rateLimit = checkRateLimit(deviceId, RATE_LIMITS.GAME_SCORE)
    if (!rateLimit.allowed) {
      console.warn(`[Rate Limit] Device ${maskDeviceId(deviceId)} exceeded game score limit (${rateLimit.totalRequests} requests)`)
      return NextResponse.json(
        {
          success: false,
          error: "Rate limit exceeded. Please try again later.",
          retryAfter: Math.ceil((rateLimit.resetTime - Date.now()) / 1000),
        },
        { status: 429 }
      )
    }

    const scoreValue = Number(body?.score)

    if (!Number.isFinite(scoreValue) || scoreValue < 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Score must be a non-negative number",
        },
        { status: 400 },
      )
    }

    const score = Math.floor(scoreValue)

    const game = parseGameType(body?.game)
    if (!game) {
      return NextResponse.json(
        {
          success: false,
          error: `Unknown game. Expected one of: ${GAME_TYPES.join(", ")}`,
        },
        { status: 400 },
      )
    }

    const supabase = createServerSupabaseClient()
    const device = await fetchDevice(supabase, deviceId)

    if (!device) {
      return NextResponse.json(
        {
          success: false,
          error: "Device not found or not paired",
        },
        { status: 404 },
      )
    }

    if (!acceptsScoreFrom(game, device.firmware_version)) {
      return NextResponse.json(
        {
          success: false,
          error: "Update the pet's firmware to post Sat Fighter scores",
        },
        { status: 426 },
      )
    }

    const { data: previousRows, error: previousError } = await supabase
      .from("flappy_bird_game")
      .select("score")
      .eq("game", game)
      .eq("device_id", deviceId)
      .order("score", { ascending: false })
      .limit(1)

    if (previousError) {
      console.error("[game-score] Failed to fetch previous best:", previousError)
      return NextResponse.json(
        {
          success: false,
          error: "Failed to compute previous high score",
        },
        { status: 500 },
      )
    }

    const previousBest =
      previousRows && previousRows.length > 0 ? previousRows[0].score : null
    // A score of 0 is never a best or a high score, even on an empty board
    const isPersonalBest = score > 0 && (previousBest === null || score > previousBest)

    const { data: insertedRows, error: insertError } = await supabase
      .from("flappy_bird_game")
      .insert({
        device_id: device.id,
        user_id: device.user_id,
        score,
        game,
      })
      .select("id, score, created_at")

    if (insertError) {
      console.error("[game-score] Insert failed:", insertError)
      return NextResponse.json(
        {
          success: false,
          error: "Unable to record score",
        },
        { status: 500 },
      )
    }

    const insertedEntryId = insertedRows && insertedRows.length > 0 ? insertedRows[0].id : null

    const leaderboardPayload = await buildLeaderboardResponse(
      supabase,
      game,
      deviceId,
      device.pet_name,
    )

    // Check if current score made it into top 5
    const isNewHighScore =
      score > 0 &&
      insertedEntryId != null &&
      leaderboardPayload.leaderboard.some(
        (entry) => entry.entryId === insertedEntryId,
      )

    // Calculate rank of the CURRENT score (not personal best)
    const { count: currentScoreRankCount, error: currentRankError } = await supabase
      .from("flappy_bird_game")
      .select("score", { count: "exact", head: true })
      .eq("game", game)
      .gt("score", score)

    if (currentRankError) {
      console.error("[game-score] Failed to calculate current score rank:", currentRankError)
    }

    const currentScoreRank = ((currentScoreRankCount as number) || 0) + 1

    // This game's entry of the check-in's `bests` (lib/game-bests.ts), fresh
    // after this score, so the pet can update its cues right away
    let bests: GameBest | null = null
    try {
      bests = (await gameBestsForDevice(supabase, deviceId, game, { withTop: true }))[game] ?? null
    } catch (error) {
      console.error("[game-score] Failed to load bests:", error)
    }

    return NextResponse.json({
      success: true,
      isPersonalBest,
      isNewHighScore,
      personalBest: leaderboardPayload.personalBest ?? score,
      yourRank: leaderboardPayload.yourRank,
      currentScoreRank, // Rank of the score just submitted
      ...(bests ? { bests } : {}),
      leaderboard: leaderboardPayload.leaderboard.map((entry) => ({
        rank: entry.rank,
        petName: entry.petName,
        score: entry.score,
        isYou: entry.isYou,
      })),
      yourEntry: leaderboardPayload.yourEntry
        ? {
            rank: leaderboardPayload.yourEntry.rank,
            petName: leaderboardPayload.yourEntry.petName,
            score: leaderboardPayload.yourEntry.score,
          }
        : null,
    })
  } catch (error) {
    console.error("[game-score] Unexpected error:", error)
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
      },
      { status: 500 },
    )
  }
}

export async function GET(request: NextRequest) {
  try {
    const deviceId = getDeviceIdFromRequest(request) || undefined
    const game = parseGameType(request.nextUrl.searchParams.get("game"))
    if (!game) {
      return NextResponse.json(
        {
          success: false,
          error: `Unknown game. Expected one of: ${GAME_TYPES.join(", ")}`,
        },
        { status: 400 },
      )
    }

    const supabase = createServerSupabaseClient()
    let fallbackPetName: string | null | undefined = null

    if (deviceId) {
      const device = await fetchDevice(supabase, deviceId)
      fallbackPetName = device?.pet_name
    }

    const leaderboardPayload = await buildLeaderboardResponse(
      supabase,
      game,
      deviceId,
      fallbackPetName,
    )

    return NextResponse.json({
      success: true,
      personalBest: leaderboardPayload.personalBest,
      yourRank: leaderboardPayload.yourRank,
      leaderboard: leaderboardPayload.leaderboard.map((entry) => ({
        rank: entry.rank,
        petName: entry.petName,
        score: entry.score,
        isYou: entry.isYou,
      })),
      yourEntry: leaderboardPayload.yourEntry
        ? {
            rank: leaderboardPayload.yourEntry.rank,
            petName: leaderboardPayload.yourEntry.petName,
            score: leaderboardPayload.yourEntry.score,
          }
        : null,
    })
  } catch (error) {
    console.error("[game-score] GET error:", error)
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
      },
      { status: 500 },
    )
  }
}


