import { claimGameSecret, consumedPairingCode, isLivePairingCode, isOwnerLinkCode, linkedPairingCode } from "@/lib/game-rooms"
import { familyGameLimitFor, gameDayFor, isUsableGameDay } from "@/lib/game-time"
import { quietHoursFor } from "@/lib/quiet-hours"
import { getWornItem } from "@/lib/pet-shop/device"
import { NextRequest, NextResponse } from "next/server"
import { recordBattery } from "@/lib/device-battery"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limiter"
import { getDeviceIdFromRequest, getPairingCodeFromRequest, maskDeviceId } from "@/lib/device-identity"
import { createAdminClient } from "@/lib/payouts"
import { clientIp, recordPairingCodeSeen, recordPetSighting, wasPairingCodeScannedRecently } from "@/lib/pet-sightings"
import { wasDeviceUnpaired } from "@/lib/device-unpairs"
import { bestFirmwareOffer, firmwareReleasesAbove } from "@/lib/firmware"
import { PET_ECONOMY } from "@/lib/pet-economy"
import { ASSIGNEE_JOIN, listOpenJobPosts, petJobText, PET_NEW_JOB_CHARS, sentTo } from "@/lib/device-jobs"
import { currentWeeklyItem } from "@/lib/pet-shop/catalog"
import { releasedNewGames } from "@/lib/game-types"
import { gameBestsForDevice, type GameBests } from "@/lib/game-bests"
import { parseReferralSeen, referralStateForDevice, type ReferralNotice } from "@/lib/referrals"
import { featherStateForDevice, parseFeatherSeen, type FeatherAwardNotice, type FeatherState } from "@/lib/feather"
import { parseRankDropSeen, rankDropForDevice, type RankDropNotice } from "@/lib/rank-drops"

// Force dynamic rendering and disable caching
export const dynamic = 'force-dynamic'
export const revalidate = 0 // Never cache

// A pet asking by its device id after being unpaired: say so (410), so it
// resets now instead of after three 404s in a row
async function unpairedResponse(deviceId: string | null) {
  if (!deviceId || !(await wasDeviceUnpaired(createAdminClient(), deviceId))) return null
  console.log("[Device Config] Device was unpaired - returning 410")
  return NextResponse.json(
    { success: false, unpaired: true, error: "This pet was unpaired" },
    { status: 410 }
  )
}

export async function GET(request: NextRequest) {
  try {
    // Prefer headers, then query params (back-compat)
    const deviceId = getDeviceIdFromRequest(request)
    const pairingCode = getPairingCodeFromRequest(request)

    // Require either deviceId or pairingCode for authentication
    if (!deviceId && !pairingCode) {
      return NextResponse.json(
        {
          success: false,
          error: "Device ID or pairing code required",
        },
        { status: 400 }
      )
    }

    // Rate limiting check (use deviceId or pairingCode as identifier)
    const rateLimitId = deviceId || pairingCode || 'unknown'
    const rateLimit = checkRateLimit(rateLimitId, RATE_LIMITS.DEVICE_CONFIG)
    if (!rateLimit.allowed) {
      console.warn(`[Rate Limit] Device ${maskDeviceId(rateLimitId)} exceeded config limit (${rateLimit.totalRequests} requests)`)
      return NextResponse.json(
        {
          success: false,
          error: "Rate limit exceeded. Please try again later.",
          retryAfter: Math.ceil((rateLimit.resetTime - Date.now()) / 1000),
        },
        { status: 429 }
      )
    }

    const supabase = createServerSupabaseClient()

    // Find the device first (including rejection tracking columns)
    let deviceQuery = supabase
      .from("devices")
      .select("*, last_rejection_id, rejection_message")
      .eq("status", "paired")

    if (deviceId) {
      deviceQuery = deviceQuery.eq("id", deviceId)
    } else if (isLivePairingCode(pairingCode)) {
      // Only a code the pet still shows: once the pet has used its device id
      // the stored code is used up (see below), so the code alone finds nothing
      deviceQuery = deviceQuery.eq("pairing_code", pairingCode)
    } else {
      // Not a code a pet shows (nor a stored LINK-/USED- value): nothing to find
      return NextResponse.json({ success: false, error: "Device not found or not paired", scanned: false }, { status: 404 })
    }

    const { data: device, error: deviceError } = await deviceQuery.single()

    console.log("[Device Config] Device query result:", {
      deviceId: maskDeviceId(deviceId),
      pairingCode: pairingCode ? "***" : "",
      found: !!device,
      deviceExists: !!device,
      errorCode: deviceError?.code,
      errorMessage: deviceError?.message,
      deviceStatus: device?.status,
      deviceIdFromDb: maskDeviceId(device?.id),
      deviceUserId: device?.user_id, // CRITICAL: Log the user_id we'll query for
    })

    // Explicitly check for PGRST116 (not found) error code
    if (deviceError) {
      if (deviceError.code === 'PGRST116') {
        const gone = await unpairedResponse(deviceId)
        if (gone) return gone
        console.log("[Device Config] Device not found (PGRST116) - returning 404")
        // An unpaired pet waiting for its code: note its network (so the
        // Connect Pet sheet on the same Wi-Fi can tell it's online) and its
        // code (so register only accepts a code a pet is really showing)
        // Its QR link opened on a phone: the pet shows a rocking egg
        let scanned = false
        if (!deviceId && pairingCode) {
          const admin = createAdminClient()
          const [, , wasScanned] = await Promise.all([
            recordPetSighting(admin, clientIp(request.headers)),
            recordPairingCodeSeen(admin, pairingCode),
            wasPairingCodeScannedRecently(admin, pairingCode),
          ])
          scanned = wasScanned
        }
        return NextResponse.json(
          {
            success: false,
            error: "Device not found or not paired",
            scanned,
          },
          { status: 404 }
        )
      }
      // Other errors
      console.error("[Device Config] Query error:", deviceError)
      return NextResponse.json(
        {
          success: false,
          error: "Device query failed",
          debug: { deviceError: deviceError.message },
        },
        { status: 500 }
      )
    }

    // Check if device is null/undefined
    if (!device) {
      const gone = await unpairedResponse(deviceId)
      if (gone) return gone
      console.log("[Device Config] Device query returned null - returning 404")
      return NextResponse.json(
        {
          success: false,
          error: "Device not found or not paired",
        },
        { status: 404 }
      )
    }

    // Get user profile - RLS policy allows public reads
    // Force a fresh read by creating a new client and using greater-than-or-equal with updated_at
    // This prevents Supabase from returning cached results
    console.log("[Device Config] Fetching profile for user_id:", device.user_id)
    const freshClient = createServerSupabaseClient()
    let profileResult = await freshClient
      .from("profiles")
      .select("id, balance, pet_coins, name, updated_at")
      .eq("id", device.user_id)
      .gte("updated_at", "2000-01-01") // Force bypass any query cache
      .single()

    let profile = profileResult.data;
    let profileError = profileResult.error;

    // CRITICAL LOGGING: See what we actually got from the database
    console.log("[Device Config] Profile query result:", {
      hasProfile: !!profile,
      profileId: profile?.id,
      profileName: profile?.name,
      balanceFromDb: profile?.balance,
      balanceType: typeof profile?.balance,
      petCoinsFromDb: profile?.pet_coins,
      petCoinsType: typeof profile?.pet_coins,
      profileError: profileError ? {
        code: profileError.code,
        message: profileError.message,
        details: profileError.details,
        hint: profileError.hint
      } : null
    })

    // If error is due to missing pet_coins column, retry without it
    if (profileError && profileError.message && profileError.message.includes('pet_coins')) {
      console.warn("[Device Config] pet_coins column missing, retrying without it");
      const retryResult = await supabase
        .from("profiles")
        .select("id, balance, name")
        .eq("id", device.user_id)
        .single()

      profile = retryResult.data;
      profileError = retryResult.error;
      
      console.log("[Device Config] Retry profile query result:", {
        hasProfile: !!profile,
        balanceFromDb: profile?.balance,
        petCoinsFromDb: profile?.pet_coins,
        profileError: profileError ? profileError.message : null
      })
      
      if (!profileError && profile) {
        // Add pet_coins as 0 for missing column
        profile.pet_coins = 0;
      }
    }

    // 404 only when the owner's profile really isn't there (no row). A pet
    // unpairs itself after three 404s in a row, so a passing database error
    // must not look like one: it's a 500, which the pet just retries.
    if (profileError && profileError.code !== "PGRST116") {
      console.error("[Device Config] Profile query failed:", profileError)
      return NextResponse.json(
        {
          success: false,
          error: "Could not load the pet's owner. Try again.",
        },
        { status: 500 }
      )
    }
    if (!profile) {
      console.error("[Device Config] Profile not found:", profileError)
      return NextResponse.json(
        {
          success: false,
          error: "User profile not found",
        },
        { status: 404 }
      )
    }

    // Log the values we're about to send to the device
    console.log("[Device Config] Preparing response with:", {
      balance: profile.balance,
      deviceCoins: device.coins || 0,
      userName: profile.name
    })

    const syncStartedAt = new Date().toISOString()
    
    // Get the last transaction message and determine notification type
    let lastMessage = ""
    let lastMessageType = "" // "fix" for fix rewards, "transfer" for internal transfers
    let lastPostTitle = "" // Post title for fix rewards
    let lastSenderName = "" // Sender name for internal transfers
    
    try {
      const { data: lastTransaction } = await supabase
        .from("transactions")
        .select("memo")
        .eq("user_id", device.user_id)
        .eq("type", "internal")
        .gt("amount", 0) // Received transactions have positive amounts
        .order("created_at", { ascending: false })
        .limit(1)
        .single()
      
      if (lastTransaction && lastTransaction.memo) {
        lastMessage = lastTransaction.memo
        
        // Parse memo to determine notification type and extract details
        // Fix rewards have memo like: "Fix reward earned: [post title]"
        // Transfers have memo like: "Transfer from [sender name]"
        if (lastMessage.startsWith("Fix reward earned:")) {
          lastMessageType = "fix"
          lastPostTitle = lastMessage.replace("Fix reward earned:", "").trim()
        } else if (lastMessage.startsWith("Transfer from")) {
          lastMessageType = "transfer"
          lastSenderName = lastMessage.replace("Transfer from", "").trim()
        }
      }
    } catch (error) {
      console.warn("Could not fetch last transaction message:", error)
    }
    
    // Sats that arrived, one entry per payment, so the pet can show each with
    // its own amount and reason (rather than guessing from a balance change).
    // The pet sends the posting time of the newest one it has (X-Credits-Since);
    // without it (first time) it gets only the cursor, nothing to celebrate.
    // Only recent ones: a pet that was off for weeks doesn't replay them all.
    const MAX_CREDITS = 5
    const CREDIT_MAX_AGE_MS = 3 * 24 * 3600 * 1000
    let credits: { amount: number; kind: string; title: string; at: string }[] = []
    let creditsCursor: string | null = null
    try {
      const sinceHeader = request.headers.get("x-credits-since") ?? ""
      const since = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(sinceHeader)
        ? sinceHeader
        : null
      const incoming = () =>
        supabase
          .from("transactions")
          .select("id, amount, memo, created_at")
          .eq("user_id", device.user_id)
          .eq("type", "internal")
          .eq("status", "completed")
          .gt("amount", 0)
      if (!since) {
        const { data } = await incoming().order("created_at", { ascending: false }).limit(1)
        creditsCursor = data?.[0]?.created_at ?? new Date().toISOString()
      } else {
        const floor = new Date(Date.now() - CREDIT_MAX_AGE_MS).toISOString()
        const from = new Date(since).getTime() > Date.now() - CREDIT_MAX_AGE_MS ? since : floor
        const { data } = await incoming()
          .gt("created_at", from)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(MAX_CREDITS + 20)
        const rows = data || []
        // Never stop inside a run of payments made at the same instant
        let cut = Math.min(MAX_CREDITS, rows.length)
        while (cut < rows.length && rows[cut].created_at === rows[cut - 1].created_at) cut++
        const batch = rows.slice(0, cut)
        creditsCursor = batch.length ? batch[batch.length - 1].created_at : since
        credits = batch.map((t) => {
          const memo = String(t.memo ?? "").trim()
          let kind = "other"
          let title = memo
          if (memo.startsWith("Fix reward earned")) {
            kind = "fix"
            title = memo.replace(/^Fix reward earned(:| \(agent-approved\))?/, "").trim()
          } else if (memo.startsWith("Transfer from")) {
            kind = "transfer"
            title = memo.replace("Transfer from", "").trim()
          } else if (/^(Won |Bet returned|Pickleball wager)/.test(memo)) {
            kind = "game" // the game already showed it
          } else if (memo.startsWith("Refund for")) {
            kind = "refund"
          } else if (memo.startsWith("Referral reward")) {
            kind = "referral" // also announced by the `referral` notice below
          }
          return { amount: Number(t.amount) || 0, kind, title: title.slice(0, 40), at: t.created_at }
        })
      }
    } catch (error) {
      console.warn("[Device Config] Could not fetch incoming payments:", error)
    }

    // Parse rejection post title from rejection_message if present
    // Rejection messages are formatted like: '"[post title]" was rejected'
    let rejectionPostTitle = ""
    if (device.rejection_message) {
      const match = device.rejection_message.match(/^"(.+)" was rejected$/)
      if (match) {
        rejectionPostTitle = match[1]
      }
    }

    // Get current Bitcoin price from database (much faster than external API)
    let btcPrice = null
    try {
      // Try function first
      let priceData, priceError
      try {
        const result = await supabase.rpc("get_latest_bitcoin_price", {
          p_currency: "USD",
        })
        priceData = result.data
        priceError = result.error
      } catch {
        // Fallback: Query table directly
        const result = await supabase
          .from("bitcoin_prices")
          .select("price")
          .eq("currency", "USD")
          .order("created_at", { ascending: false })
          .limit(1)
          .single()

        if (result.data) {
          priceData = [{ price: result.data.price }]
        }
        priceError = result.error
      }

      if (!priceError && priceData && priceData.length > 0) {
        btcPrice = parseFloat(priceData[0].price)
      } else {
        console.warn("Failed to fetch BTC price from database:", priceError)
      }
    } catch (error) {
      console.warn("Error fetching BTC price:", error)
    }

    // profiles.pet_coins is the sole authoritative, non-withdrawable pet
    // currency. devices.coins is only a delivery cursor/cache, never a ledger.
    const authoritativeCoins = Math.max(0, Number(profile.pet_coins) || 0)
    const previousDeviceCoins = Math.max(0, Number(device.coins) || 0)
    const coinsEarnedSinceLastSync = Math.max(0, authoritativeCoins - previousDeviceCoins)
    const deviceCoins = authoritativeCoins
    // The firmware the pet runs (sent by firmware with over-the-air updates)
    const reportedFirmware = (request.headers.get("x-firmware-version") || "").trim().slice(0, 16)
    await supabase
      .from("devices")
      .update({
        coins: authoritativeCoins,
        last_seen_at: syncStartedAt,
        ...(reportedFirmware && reportedFirmware !== device.firmware_version ? { firmware_version: reportedFirmware } : {}),
      })
      .eq("id", device.id)

    // Battery, from firmware 0.1.13: the latest on devices, plus one reading
    // per 30 minutes for charting drain. Separate from the update above so a
    // database without these columns yet can't break the check-in.
    await recordBattery(supabase, device.id, request.nextUrl.searchParams, reportedFirmware)

    // Get user's group memberships (shared across jobs + pickleball invite checks)
    let groupIds: string[] = []
    try {
      const { data: memberships } = await supabase
        .from("group_members")
        .select("group_id")
        .eq("user_id", device.user_id)
        .eq("status", "approved")
      groupIds = memberships?.map(m => m.group_id) || []
    } catch (error) {
      console.warn("[Device Config] Error fetching group memberships:", error)
    }

    // New jobs to announce: open jobs in the owner's groups or assigned to
    // them, posted after the last one this pet announced. All of them, oldest
    // first (up to MAX_NEW_JOBS per sync; the rest come next sync), so three
    // jobs posted together are announced one after another. A pet that has
    // never announced any counts from when it was paired. During quiet hours
    // they're handed over too: the pet shows them silently if someone is
    // looking, and doesn't wake its screen otherwise.
    //
    // After quiet hours the pet asks once for last night (X-Overnight:
    // start-end, unix seconds): overnightJobs counts the jobs posted then that
    // are still open, for its "Good morning" announcement. Those aren't
    // announced again one by one. X-Night-Seen is the posting time of the
    // newest job the pet has already put on screen (an announcement, or the
    // Jobs list); jobs up to then aren't counted again in the morning.
    const MAX_NEW_JOBS = 5
    // The cursor is a timestamp: a batch never stops inside a run of jobs
    // posted at the same instant (it runs to the end of the run instead), so
    // the next sync's "after this time" can't skip the rest of that run
    const TIE_SLACK = 20
    let hasNewJob = false
    let newJobTitle: string | null = null
    let newJobReward: number | null = null
    let newJobs: { title: string; reward: number; at: string }[] = []

    // Last night's window, from the pet: sane and in the past few days only
    let overnight: { start: Date; end: Date } | null = null
    const overnightHeader = request.headers.get("x-overnight")?.match(/^(\d{9,11})-(\d{9,11})$/)
    if (overnightHeader) {
      const start = Number(overnightHeader[1]) * 1000
      const end = Number(overnightHeader[2]) * 1000
      const nowMs = Date.now()
      if (start < end && end - start <= 24 * 3600 * 1000 && end <= nowMs + 5 * 60 * 1000 && end >= nowMs - 3 * 24 * 3600 * 1000) {
        overnight = { start: new Date(start), end: new Date(end) }
      }
    }
    // A posting time the pet got from us earlier: a plain ISO timestamp only
    const seenHeader = request.headers.get("x-night-seen") ?? ""
    const seenMs = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(seenHeader)
      ? new Date(seenHeader).getTime()
      : NaN
    const nightSeen = overnight && Number.isFinite(seenMs) && seenMs >= overnight.start.getTime() ? seenHeader : null
    let overnightJobs: { count: number; sats: number } | undefined
    const inOvernight = (createdAt: string) => {
      if (!overnight) return false
      const t = new Date(createdAt).getTime()
      return t >= overnight.start.getTime() && t < overnight.end.getTime()
    }

    try {
      const lastJobsSeen: string = device.last_jobs_seen_at ?? device.created_at
      const JOB_FIELDS = "id, title, description, reward, created_at"
      const openJobs = (q: any, fields: string = JOB_FIELDS) =>
        q
          .select(fields)
          .eq("fixed", false)
          .eq("claimed", false)
          .is("deleted_at", null)

      if (overnight) {
        // Posted during the night, after the newest one the pet already showed
        const night = (q: any) => {
          const fromStart = nightSeen ? q.gt("created_at", nightSeen) : q.gte("created_at", overnight!.start.toISOString())
          return fromStart.lt("created_at", overnight!.end.toISOString())
        }
        const [g, a, sent] = await Promise.all([
          groupIds.length > 0
            ? night(openJobs(supabase.from("posts")).in("group_id", groupIds))
            : Promise.resolve({ data: [] }),
          night(openJobs(supabase.from("posts")).eq("assigned_to", device.user_id)),
          night(sentTo(openJobs(supabase.from("posts"), `${JOB_FIELDS}, ${ASSIGNEE_JOIN}`), device.user_id)),
        ])
        const nightById = new Map<string, { reward: number }>()
        for (const j of [...(g.data || []), ...(a.data || []), ...(sent.data || [])]) nightById.set(j.id, j)
        overnightJobs = {
          count: nightById.size,
          sats: [...nightById.values()].reduce((sum, j) => sum + (Number(j.reward) || 0), 0),
        }
      }

      const openJobsSince = (q: any, fields?: string) =>
        openJobs(q, fields)
          .gt("created_at", lastJobsSeen)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(MAX_NEW_JOBS + TIE_SLACK)

      const [groupRes, assignedRes, sentRes] = await Promise.all([
        groupIds.length > 0 ? openJobsSince(supabase.from("posts")).in("group_id", groupIds) : Promise.resolve({ data: [] }),
        openJobsSince(supabase.from("posts")).eq("assigned_to", device.user_id),
        sentTo(openJobsSince(supabase.from("posts"), `${JOB_FIELDS}, ${ASSIGNEE_JOIN}`), device.user_id),
      ])
      const byId = new Map<string, { id: string; title: string; description: string | null; reward: number; created_at: string }>()
      for (const j of [...(groupRes.data || []), ...(assignedRes.data || []), ...(sentRes.data || [])]) byId.set(j.id, j)
      // Postgres keeps microseconds but Date only milliseconds: keep the extra
      // digits so jobs a few microseconds apart still sort in posting order
      const timeKey = (ts: string) =>
        new Date(ts).getTime() * 1000 + Number((ts.match(/\.\d{3}(\d{1,3})/)?.[1] ?? "").padEnd(3, "0"))
      const sorted = [...byId.values()].sort(
        (x, y) => timeKey(x.created_at) - timeKey(y.created_at) || x.id.localeCompare(y.id),
      )
      let cut = Math.min(MAX_NEW_JOBS, sorted.length)
      while (cut < sorted.length && timeKey(sorted[cut].created_at) === timeKey(sorted[cut - 1].created_at)) cut++
      const batch = sorted.slice(0, cut)
      // The overnight ones are in the morning summary instead
      const jobs = batch.filter((j) => !inOvernight(j.created_at))

      if (batch.length > 0) {
        // Announced up to the last one looked at (overnight ones included)
        await supabase
          .from("devices")
          .update({ last_jobs_seen_at: batch[batch.length - 1].created_at })
          .eq("id", device.id)
      }

      if (jobs.length > 0) {
        newJobs = jobs.map((j) => ({ title: petJobText(j, PET_NEW_JOB_CHARS), reward: j.reward, at: j.created_at }))
        // Older firmware reads only these: the newest of the batch
        const newest = jobs[jobs.length - 1]
        hasNewJob = true
        newJobTitle = petJobText(newest, PET_NEW_JOB_CHARS)
        newJobReward = newest.reward
        console.log(`[Device Config] ${jobs.length} new job(s) for device ${maskDeviceId(device.id)}`)
      }
    } catch (error) {
      console.warn("[Device Config] Error checking for new jobs:", error)
    }

    // Game rooms: how many open rooms this pet could join right now (family and
    // shared groups), and the per-device secret that authenticates bets.
    let openRooms = 0
    try {
      const { data: roomList } = await supabase.rpc("game_room_list", { p_device: device.id, p_game: null })
      openRooms = Array.isArray(roomList?.rooms) ? roomList.rooms.length : 0
    } catch (error) {
      console.warn("[Device Config] Error listing game rooms:", error)
    }

    // A pet running game-room firmware claims its game secret
    // (X-Game-Secret-Claim). A new secret is accepted only when the owner has
    // just linked the pet: the request carries the pet's id AND the pairing
    // code the owner entered in the app (stored on the device row). That code
    // is then used up. Otherwise only a repeat of the stored secret is accepted.
    let gameSecretAccepted: boolean | undefined
    let linkedNow = false
    const claim = request.headers.get("x-game-secret-claim")?.trim().toLowerCase()
    if (claim) {
      const ownerLinked = !!deviceId && isOwnerLinkCode(device.pairing_code, device.id, pairingCode)
      gameSecretAccepted = await claimGameSecret(supabase, device.id, claim, { ownerLinked })
      linkedNow = ownerLinked && gameSecretAccepted
    }

    // The pairing code is one-shot. Until the pet first asks by its device id
    // the code alone still works (the pet learns its id from that answer, and
    // may need to ask again if the answer was lost). Once it has used its id:
    // - a game secret just linked with the code: the code is used up for good
    // - otherwise it's stored hashed with the id, so the bare code finds
    //   nothing but this pet can still link its game secret with it later
    // (Before migration 20261222010000 the column only fits 6 characters and
    // these updates fail, leaving things as they were.)
    if (deviceId) {
      const next = linkedNow
        ? consumedPairingCode()
        : isLivePairingCode(device.pairing_code)
          ? linkedPairingCode(device.id, device.pairing_code)
          : null
      if (next) {
        const { error: consumeError } = await supabase
          .from("devices")
          .update({ pairing_code: next })
          .eq("id", device.id)
          .eq("pairing_code", device.pairing_code)
        if (consumeError) console.warn("[Device Config] Could not use up the pairing code:", consumeError.message)
      }
    }

    // Referrals (lib/referrals.ts): the kid's count of friends who bought a
    // pet through their link (drawn on the ambassador rosette), and a notice
    // for rewards the pet hasn't shown yet. The pet sends X-Referral-Seen:
    // <count> once it has shown one; rewards up to that count then stop
    // being sent, so each buzzes once. Shape (firmware contract):
    //   referralCount: 3                       always (0 without referrals)
    //   referral: { amount: 20000,             sats = pet coins, all unseen rewards
    //               new: 2,                    how many unseen rewards that is
    //               count: 3,                  total referrals; echo as X-Referral-Seen
    //               at: "2026-12-24T10:00:00Z" } only while unseen, newest reward time
    // The same rewards also appear in `credits` with kind "referral"; a pet
    // that shows the referral notice can skip those.
    let referralCount = 0
    let referralNotice: ReferralNotice | null = null
    try {
      const r = await referralStateForDevice(supabase, device.user_id, parseReferralSeen(request.headers.get("x-referral-seen")))
      referralCount = r.count
      referralNotice = r.notice
    } catch (error) {
      console.warn("[Device Config] Could not load referrals:", error)
    }

    // The feather (lib/feather.ts): the weekly top earner's award, worn on
    // top of the pet's head item and switched by the kid
    // (POST /api/device/shop/feather). Shape (firmware contract):
    //   feather: { owned: true, on: true }       always (both false without one)
    //   featherAward: { week: "2026-12-20",      only while unseen (up to 7 days):
    //                   sats: 33000 }            the week won (the Sunday whose noon ended
    //                                            it, YYYY-MM-DD) and the sats earned
    // Once the pet has celebrated it sends X-Feather-Seen: <week>; that award
    // (and any earlier one) then stops being sent.
    let feather: FeatherState = { owned: false, on: false }
    let featherAward: FeatherAwardNotice | null = null
    try {
      const f = await featherStateForDevice(supabase, device.user_id, parseFeatherSeen(request.headers.get("x-feather-seen")))
      feather = f.feather
      featherAward = f.featherAward
    } catch (error) {
      console.warn("[Device Config] Could not load the feather:", error)
    }

    // Leaderboard standing per game (lib/game-bests.ts has the shape): the
    // pet's best, its rank among pets and the next few pets above it, for
    // "close to your best" cues during play, and each game's #1 (`top`) for
    // the pre-game "Beat <name>" screen. One query for all games plus the
    // top lookup; left out if it fails (the pet keeps what it had).
    let bests: GameBests | undefined
    try {
      bests = await gameBestsForDevice(supabase, device.id, undefined, { withTop: true })
    } catch (error) {
      console.warn("[Device Config] Could not load game bests:", error)
    }

    // Pushed down a leaderboard (lib/rank-drops.ts): "Bolt beat your score!
    // You're #4". Shape (firmware contract):
    //   rankDrop: { game: "flappy", name: "Bolt", score: 27, rank: 4, n: 1,
    //               at: "2026-12-26T19:16:44.966Z" }
    // only while unseen (up to 3 days), this pet's newest. Once shown the pet
    // sends X-RankDrop-Seen: <at>; that notice (and any older one) then stops
    // being sent. Left out if it fails.
    let rankDrop: RankDropNotice | null = null
    try {
      rankDrop = await rankDropForDevice(supabase, device.id, parseRankDropSeen(request.headers.get("x-rankdrop-seen")))
    } catch (error) {
      console.warn("[Device Config] Could not load the rank drop:", error)
    }

    // Build config object - only include rejection fields if there's an actual rejection
    const config: Record<string, any> = {
      deviceId: device.id,
      petName: device.pet_name,
      petType: device.pet_type,
      // Always false. Firmware 0.1.35-0.1.36 keeps a screen flip it was once
      // sent ("Button on the right", since removed) until told otherwise, so
      // this un-flips any such pet. Keep it until no pets run 0.1.35-0.1.36.
      buttonRight: false,
      // The shop item the pet wears (lib/pet-shop), or null
      wearing: await getWornItem(supabase, device.user_id),
      userId: device.user_id,
      userName: profile?.name || "User",
      balance: profile?.balance || 0,
      coins: deviceCoins, // Per-device coin balance (synced with firmware's local balance)
      coinsEarnedSinceLastSync: coinsEarnedSinceLastSync, // Coins earned from transactions since last sync
      btcPrice: btcPrice,
      pollInterval: 30, // seconds
      serverUrl:
        process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3457",
      lastMessage: lastMessage, // Include the last transaction message
      lastMessageType: lastMessageType, // "fix" for fix rewards, "transfer" for transfers
      lastPostTitle: lastPostTitle, // Post title for fix rewards
      lastSenderName: lastSenderName, // Sender name for internal transfers
      // Pet care costs (lib/pet-economy.ts). Food prices are per item:
      // snack / meal / feast. A solo game costs gameCost coins; multiplayer
      // games are free.
      petFeedCost: PET_ECONOMY.foodCosts[0],
      petHealCost: 200, // Coins to heal pet (not currently used)
      foodCosts: PET_ECONOMY.foodCosts,
      gameCost: PET_ECONOMY.gameCost,
      gameReward: PET_ECONOMY.gameHappiness, // Happiness per game played
      jobHappiness: PET_ECONOMY.jobHappiness, // Happiness a paid job gives
      // Points per day (none during quiet hours; faster while awake)
      hungerDecayPer24h: PET_ECONOMY.hungerDecayPer24h,
      happinessDecayPer24h: PET_ECONOMY.happinessDecayPer24h,
      // New job notification
      hasNewJob: hasNewJob,
      newJobTitle: newJobTitle,
      newJobReward: newJobReward,
      newJobs,
      ...(overnightJobs ? { overnightJobs } : {}),
      ...(creditsCursor ? { credits, creditsCursor } : {}),
      openRooms,
      // The number on the pet's Jobs menu: the same jobs its list shows
      openJobCount: await listOpenJobPosts(supabase, device.user_id, groupIds)
        .then((posts) => posts.length)
        .catch(() => undefined),
      // This week's new shop item (the pet sparkles Shop and shows an alert)
      shopNew: currentWeeklyItem()?.id ?? null,
      // The new games (pong, satfighter) the pet may show on its game menu,
      // from the release switch in lib/game-types.ts. The original games
      // (flappy, pickleball, satcatcher) are always on and never listed here.
      releasedGames: releasedNewGames(),
      referralCount,
      ...(referralNotice ? { referral: referralNotice } : {}),
      feather,
      ...(featherAward ? { featherAward } : {}),
      ...(bests ? { bests } : {}),
      ...(rankDrop ? { rankDrop } : {}),
    }
    
    // Always send rejection fields - empty strings when no rejection to clear Arduino's cached state
    // Using empty strings instead of null/omitting to explicitly signal "no rejection"
    if (device.last_rejection_id) {
      config.lastRejectionId = device.last_rejection_id
      config.rejectionMessage = device.rejection_message || "Try again!"
      config.rejectionPostTitle = rejectionPostTitle || "Issue"
    } else {
      // Explicitly send empty strings to clear any cached rejection on the device
      config.lastRejectionId = ""
      config.rejectionMessage = ""
      config.rejectionPostTitle = ""
    }

    if (gameSecretAccepted !== undefined) config.gameSecretAccepted = gameSecretAccepted

    // Games per day: the family's daily limit (0 = none) and, with a limit,
    // this kid's bonus and count of games started on the pet's local day
    // (X-Game-Day). gameLimitMin is always 0: firmware from before games per
    // day reads it as "no time limit" and drops any limit it had saved.
    config.gameLimitMin = 0
    let kidFamily: Awaited<ReturnType<typeof familyGameLimitFor>> | undefined
    try {
      const limit = await familyGameLimitFor(supabase, device.user_id)
      kidFamily = limit
      config.gameLimitGames = limit?.games ?? 0
      if (limit?.games) {
        const gameDay = request.headers.get("x-game-day")
        const today = isUsableGameDay(gameDay) ? await gameDayFor(supabase, device.user_id, gameDay) : null
        config.gameBonusGames = today?.bonusGames ?? 0
        config.gamesToday = today?.gamesPlayed ?? 0
      }
    } catch (e) {
      console.error("[Device Config] game limit lookup failed:", e)
    }

    // Quiet hours: when the pet stays silent (its local time). Always sent;
    // the family's choice, or 8pm-8am. Older firmware ignores it.
    const quiet = await quietHoursFor(supabase, device.user_id, kidFamily)
    config.quietStartHour = quiet.startHour
    config.quietEndHour = quiet.endHour

    // A newer signed firmware release for this pet, if any (only firmware that
    // can update itself sends X-Firmware-Code)
    const firmwareCode = Number(request.headers.get("x-firmware-code"))
    if (Number.isInteger(firmwareCode) && firmwareCode > 0) {
      try {
        const releases = await firmwareReleasesAbove(createAdminClient(), firmwareCode)
        const offer = bestFirmwareOffer(releases, device.id, firmwareCode)
        if (offer) config.firmware = offer
      } catch (e) {
        console.error("[Device Config] firmware lookup failed:", e)
      }
    }

    // Return device configuration and user data with explicit no-cache headers
    const response = NextResponse.json({
      success: true,
      config,
    })
    
    // Add explicit no-cache headers to prevent Vercel edge caching
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate')
    response.headers.set('Pragma', 'no-cache')
    response.headers.set('Expires', '0')
    
    return response
  } catch (error) {
    console.error("Error in device config API:", error)
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
      },
      { status: 500 }
    )
  }
}

