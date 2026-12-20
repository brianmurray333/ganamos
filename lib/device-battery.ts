/**
 * Pet battery readings sent with check-ins (/api/device/config, firmware
 * 0.1.13+). Tables: devices.battery_*, device_battery_readings
 * (migration 20261220000000_device_battery).
 */
/** Every 30 minutes at most, a pet's battery goes in the readings table */
const BATTERY_LOG_EVERY_MS = 30 * 60 * 1000

/**
 * The battery the pet sent with its check-in (?battMv=3871&battPct=62&chg=0).
 * Values outside what a 1-cell LiPo can read are dropped. Never throws.
 */
export async function recordBattery(
  supabase: { from: (table: string) => any },
  deviceId: string,
  params: URLSearchParams,
  firmware: string,
) {
  try {
    const rawMv = params.get("battMv")
    const rawPct = params.get("battPct")
    // Both must be there: Number(null) and Number("") are 0, a fake empty battery
    if (!rawMv || !rawPct) return
    const mv = Number(rawMv)
    const pct = Number(rawPct)
    if (!Number.isFinite(mv) || !Number.isFinite(pct) || mv < 2500 || mv > 4600 || pct < 0 || pct > 100) return
    const charging = params.get("chg") === "1"
    const now = new Date()
    await supabase
      .from("devices")
      .update({ battery_mv: Math.round(mv), battery_pct: Math.round(pct), battery_charging: charging, battery_at: now.toISOString() })
      .eq("id", deviceId)
    // Counted from the last logged reading, not devices.battery_at: that
    // changes on every check-in (every 30 s while awake)
    const { data: lastRow } = await supabase
      .from("device_battery_readings")
      .select("created_at")
      .eq("device_id", deviceId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
    const last = lastRow?.created_at ? new Date(lastRow.created_at).getTime() : 0
    if (now.getTime() - last >= BATTERY_LOG_EVERY_MS) {
      await supabase.from("device_battery_readings").insert({
        device_id: deviceId,
        battery_mv: Math.round(mv),
        battery_pct: Math.round(pct),
        charging,
        firmware_version: firmware || null,
      })
    }
  } catch (error) {
    console.warn("[Device Config] Couldn't record battery:", error)
  }
}
