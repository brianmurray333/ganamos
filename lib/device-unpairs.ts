import type { SupabaseClient } from "@supabase/supabase-js"

/**
 * Pets that were unpaired (or replaced), by device id, so the config endpoint
 * can tell such a pet "you were unpaired" (410) and it resets at once, instead
 * of waiting for three 404s in a row. Server-only (service role): the table has
 * no client policies. Both helpers fail soft: if the table isn't there yet, the
 * pet just falls back to the 404s.
 */

const KEEP_DAYS = 30

/** Note these device ids as unpaired (call after their devices rows are deleted). */
export async function markDevicesUnpaired(admin: SupabaseClient, deviceIds: string[]): Promise<void> {
  const ids = deviceIds.filter(Boolean)
  if (!ids.length) return
  try {
    const now = new Date().toISOString()
    const { error } = await admin
      .from("device_unpairs")
      .upsert(ids.map((device_id) => ({ device_id, unpaired_at: now })), { onConflict: "device_id" })
    if (error) console.warn("[device-unpairs] could not record unpair:", error.message)
    // Old entries aren't needed: a pet that hasn't checked in for a month
    // still resets on its 404s
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString()
    await admin.from("device_unpairs").delete().lt("unpaired_at", cutoff)
  } catch (e) {
    console.warn("[device-unpairs] could not record unpair:", e)
  }
}

/** Was this device id unpaired (recently)? */
export async function wasDeviceUnpaired(admin: SupabaseClient, deviceId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return false
  try {
    const { data, error } = await admin
      .from("device_unpairs")
      .select("device_id")
      .eq("device_id", deviceId)
      .maybeSingle()
    return !error && !!data
  } catch {
    return false
  }
}
