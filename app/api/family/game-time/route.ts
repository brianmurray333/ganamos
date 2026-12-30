import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createServerSupabaseClient } from "@/lib/supabase"
import { GAME_BONUS_GAMES, isGameLimitChoice, isUsableGameDay } from "@/lib/game-time"
import { isValidQuietHours } from "@/lib/quiet-hours"

export const dynamic = "force-dynamic"

/**
 * A parent sets the family's game limit and quiet hours:
 * - { familyId, action: "limit", games: 3 | 5 | 10 | 20 | null }: games a
 *   day for the kids' pets (null = no limit)
 * - { familyId, action: "bonus", kidId, day }: +3 games for that kid that day
 * - { familyId, action: "quiet", startHour, endHour }: the pets' quiet hours
 *   (0-23 each; equal means no quiet hours)
 * Only an approved parent (admin) of that family can.
 */
export async function POST(request: Request) {
  const supabase = createRouteHandlerClient({ cookies })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }
  const { familyId, action } = body || {}
  if (typeof familyId !== "string" || !["limit", "bonus", "quiet"].includes(action)) {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }

  const admin = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
  const { data: family } = await admin.from("groups").select("id, kind").eq("id", familyId).maybeSingle()
  if (!family || (family as any).kind !== "family") {
    return NextResponse.json({ success: false, error: "Family not found" }, { status: 404 })
  }
  const { data: me } = await admin
    .from("group_members")
    .select("role, status")
    .eq("group_id", familyId)
    .eq("user_id", user.id)
    .maybeSingle()
  if (!me || me.status !== "approved" || me.role !== "admin") {
    return NextResponse.json({ success: false, error: "Only a parent can change these settings" }, { status: 403 })
  }

  if (action === "quiet") {
    const startHour = Number(body.startHour)
    const endHour = Number(body.endHour)
    if (!isValidQuietHours(startHour, endHour)) {
      return NextResponse.json({ success: false, error: "Pick hours between 0 and 23" }, { status: 400 })
    }
    const { error } = await admin
      .from("groups")
      .update({ quiet_start_hour: startHour, quiet_end_hour: endHour } as any)
      .eq("id", familyId)
    if (error) {
      console.error("[family/game-time] quiet hours failed:", error)
      return NextResponse.json({ success: false, error: "Couldn't save quiet hours" }, { status: 500 })
    }
    return NextResponse.json({ success: true, quietHours: { startHour, endHour } })
  }

  if (action === "limit") {
    const games = body.games
    if (games !== null && !isGameLimitChoice(games)) {
      return NextResponse.json({ success: false, error: "Pick 3, 5, 10 or 20 games, or no limit" }, { status: 400 })
    }
    const { error } = await admin.from("groups").update({ games_per_day: games } as any).eq("id", familyId)
    if (error) {
      console.error("[family/game-time] limit failed:", error)
      return NextResponse.json({ success: false, error: "Couldn't save the limit" }, { status: 500 })
    }
    return NextResponse.json({ success: true, gamesPerDay: games })
  }

  const { kidId, day } = body
  if (typeof kidId !== "string" || !isUsableGameDay(day)) {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }
  const { data: kid } = await admin
    .from("group_members")
    .select("status")
    .eq("group_id", familyId)
    .eq("user_id", kidId)
    .maybeSingle()
  if (!kid || kid.status !== "approved") {
    return NextResponse.json({ success: false, error: "They're not in your family" }, { status: 404 })
  }
  const { data: bonus, error } = await admin.rpc("ganamos_add_bonus_games" as any, {
    p_user_id: kidId,
    p_day: day,
    p_games: GAME_BONUS_GAMES,
  })
  if (error) {
    console.error("[family/game-time] bonus failed:", error)
    return NextResponse.json({ success: false, error: "Couldn't add the games" }, { status: 500 })
  }
  return NextResponse.json({ success: true, bonusGames: bonus })
}
