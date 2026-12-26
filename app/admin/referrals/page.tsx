"use client"

import { useEffect, useState } from "react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { AlertTriangle, Bitcoin, Gift, RefreshCw, RotateCcw, Undo2 } from "lucide-react"
import { declineReferralReward, getAdminReferrals, releaseReferralReward } from "@/app/actions/admin-actions"
import type { AdminReferralData, AdminReferralRow, ReferralRewardStatus } from "@/lib/referral-admin"
import { toast } from "@/components/ui/toast"

const statusColors: Record<ReferralRewardStatus, string> = {
  rewarded: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
  held: "bg-amber-500 text-black border-amber-400",
  skipped: "bg-gray-500/20 text-gray-300 border-gray-500/30",
  declined: "bg-red-500/20 text-red-400 border-red-500/30",
}

const statusLabels: Record<ReferralRewardStatus, string> = {
  rewarded: "Paid",
  held: "Held",
  skipped: "No reward",
  declined: "Declined",
}

const reasonLabels: Record<string, string> = {
  family: "Buyer is family",
  inactive: "Referrer inactive",
  not_kid: "Not a kid account",
  underpaid: "Underpaid",
  daily_cap: "Over daily threshold",
  amount_unknown: "No recorded payment",
  reward_unknown: "No stored reward amount",
}

function person(r: { name: string | null; username: string | null }) {
  return (
    <>
      <p className="text-white">{r.name || "Unnamed"}</p>
      {r.username && <p className="text-sm text-gray-400">@{r.username}</p>}
    </>
  )
}

function dayLabel(day: string) {
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
}

export default function AdminReferralsPage() {
  const [data, setData] = useState<AdminReferralData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)

  const fetchData = async () => {
    setIsLoading(true)
    try {
      const result = await getAdminReferrals()
      if (result.success && result.data) setData(result.data)
      else toast.error(result.error || "Failed to load referrals")
    } catch {
      toast.error("Error loading referrals")
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    fetchData()
  }, [])

  const resolve = async (row: AdminReferralRow, action: "release" | "decline") => {
    const who = row.referrer.username ? `@${row.referrer.username}` : row.referrer.name || "the referrer"
    const question = action === "release"
      ? `Pay ${who} ${row.order.rewardSats != null ? `${row.order.rewardSats.toLocaleString()} sats` : "the reward"} for order ${row.order.orderNumber ?? ""}?`
      : `Decline the reward for order ${row.order.orderNumber ?? ""}? Nothing will be paid.`
    if (!confirm(question)) return
    setBusyId(row.id)
    try {
      const result = action === "release" ? await releaseReferralReward(row.id) : await declineReferralReward(row.id)
      if (result.success) {
        toast.success(result.repeat ? "Already done" : action === "release" ? "Reward paid" : "Reward declined")
      } else {
        toast.error(result.error || "Failed")
      }
      await fetchData()
    } catch {
      toast.error("Something went wrong")
    } finally {
      setBusyId(null)
    }
  }

  const s = data?.summary
  const flaggedDays = data?.days.filter((d) => d.overThreshold) ?? []

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-white">Referrals</h1>
          <p className="text-gray-400 mt-1">Satoshi Pet referral rewards</p>
        </div>
        <Button onClick={fetchData} variant="outline" className="gap-2">
          <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="bg-gray-900 border-gray-800">
          <CardContent className="p-4 sm:p-6 flex items-center gap-4">
            <div className="p-3 rounded-lg bg-emerald-400/10 hidden sm:block">
              <Gift className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">Paid</p>
              <p className="text-2xl font-bold text-white">{s?.paid ?? "–"}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-gray-900 border-gray-800">
          <CardContent className="p-4 sm:p-6 flex items-center gap-4">
            <div className="p-3 rounded-lg bg-orange-400/10 hidden sm:block">
              <Bitcoin className="w-6 h-6 text-orange-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">Sats paid</p>
              <p className="text-2xl font-bold text-white">{s ? s.totalSatsPaid.toLocaleString() : "–"}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-gray-900 border-gray-800">
          <CardContent className="p-4 sm:p-6 flex items-center gap-4">
            <div className="p-3 rounded-lg bg-amber-400/10 hidden sm:block">
              <AlertTriangle className="w-6 h-6 text-amber-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">Days over {data?.threshold ?? 20}</p>
              <p className={`text-2xl font-bold ${s?.daysOverThreshold ? "text-amber-400" : "text-white"}`}>{s?.daysOverThreshold ?? "–"}</p>
              <p className="text-xs text-gray-500">last 30 days</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-gray-900 border-gray-800">
          <CardContent className="p-4 sm:p-6 flex items-center gap-4">
            <div className="p-3 rounded-lg bg-red-400/10 hidden sm:block">
              <RotateCcw className="w-6 h-6 text-red-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">Refunded</p>
              <p className={`text-2xl font-bold ${s?.refundedReferralOrders ? "text-red-400" : "text-white"}`}>{s?.refundedReferralOrders ?? "–"}</p>
              <p className="text-xs text-gray-500">referral orders{s?.held ? ` · ${s.held} held` : ""}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <p className="text-sm text-gray-400">
        Nothing is held: a referral is rewarded when the order&apos;s payment is recorded and covers the total. You get an email when a referrer passes {data?.threshold ?? 20} referrals in a day, when a referral order has no recorded payment (no reward is paid), and for every refund. Refunds don&apos;t take back a paid reward.
      </p>

      {/* Per referrer per day */}
      <Card className="bg-gray-900 border-gray-800">
        <CardContent className="p-0">
          <div className="flex items-center justify-between p-4 border-b border-gray-800">
            <h2 className="text-lg font-semibold text-white">Referrals per day</h2>
            {flaggedDays.length > 0 && (
              <Badge className="bg-amber-500 text-black border-amber-400 font-bold">{flaggedDays.length} over {data?.threshold}</Badge>
            )}
          </div>
          {isLoading && !data ? (
            <p className="p-6 text-gray-400">Loading...</p>
          ) : !data?.days.length ? (
            <p className="p-6 text-gray-400">No paid referrals in the last 30 days</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="text-left p-3 sm:p-4 text-sm font-medium text-gray-400">Day</th>
                    <th className="text-left p-3 sm:p-4 text-sm font-medium text-gray-400">Referrer</th>
                    <th className="text-right p-3 sm:p-4 text-sm font-medium text-gray-400">Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {data.days.slice(0, 50).map((d) => (
                    <tr key={`${d.day}-${d.referrerId}`} className={`border-b border-gray-800 ${d.overThreshold ? "bg-amber-500/10" : ""}`}>
                      <td className="p-3 sm:p-4 text-sm text-gray-300 whitespace-nowrap">{dayLabel(d.day)}</td>
                      <td className="p-3 sm:p-4">{person(d)}</td>
                      <td className="p-3 sm:p-4 text-right whitespace-nowrap">
                        <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:justify-end sm:gap-2">
                          <span className={`text-lg font-bold ${d.overThreshold ? "text-amber-400" : "text-white"}`}>{d.count}</span>
                          {d.overThreshold && (
                            <Badge className="bg-amber-500 text-black border-amber-400 font-bold">Over {data.threshold}</Badge>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Rewards */}
      <Card className="bg-gray-900 border-gray-800">
        <CardContent className="p-0">
          <div className="p-4 border-b border-gray-800">
            <h2 className="text-lg font-semibold text-white">Rewards</h2>
          </div>
          {isLoading && !data ? (
            <p className="p-6 text-gray-400">Loading...</p>
          ) : !data?.rows.length ? (
            <div className="p-8 text-center">
              <Gift className="w-12 h-12 text-gray-600 mx-auto mb-4" />
              <p className="text-gray-400">No referral rewards yet</p>
            </div>
          ) : (
            <>
            <ul className="md:hidden divide-y divide-gray-800">
              {data.rows.slice(0, 300).map((r) => (
                <li key={r.id} className={`p-4 space-y-2 ${r.status === "held" ? "bg-amber-500/10" : ""}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">{person(r.referrer)}</div>
                    <div className="text-right shrink-0">
                      <Badge className={`${statusColors[r.status] ?? ""} ${r.status === "held" ? "uppercase font-bold" : ""}`}>
                        {statusLabels[r.status] ?? r.status}
                      </Badge>
                      <p className="text-white mt-1">{r.status === "rewarded" ? `${r.amountSats.toLocaleString()} sats` : "–"}</p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <p className="text-gray-300 truncate">
                      {r.order.buyerName || r.order.buyerEmail || "Unknown"} · <span className="font-mono text-gray-400">{r.order.orderNumber ?? "–"}</span>
                    </p>
                    <p className="text-gray-500 shrink-0">{new Date(r.createdAt).toLocaleDateString()}</p>
                  </div>
                  {(r.reason || r.order.refunded) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {r.order.refunded && (
                        <Badge className="bg-red-500/20 text-red-400 border-red-500/30 gap-1">
                          <Undo2 className="w-3 h-3" /> Refunded
                        </Badge>
                      )}
                      {r.reason && <span className="text-xs text-gray-500">{reasonLabels[r.reason] ?? r.reason}</span>}
                    </div>
                  )}
                  {r.status === "held" && (
                    <div className="flex gap-2 pt-1">
                      <Button size="sm" className="h-9 flex-1 bg-emerald-600 hover:bg-emerald-700 text-white" disabled={busyId !== null} onClick={() => resolve(r, "release")}>
                        Release
                      </Button>
                      <Button size="sm" variant="outline" className="h-9 flex-1" disabled={busyId !== null} onClick={() => resolve(r, "decline")}>
                        Decline
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Referrer</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Friend / order</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Amount</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Status</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, 300).map((r) => (
                    <tr key={r.id} className={`border-b border-gray-800 align-top ${r.status === "held" ? "bg-amber-500/10" : "hover:bg-gray-800/50"}`}>
                      <td className="p-4">
                        {person(r.referrer)}
                        {r.referralNumber && <p className="text-xs text-gray-500">Referral #{r.referralNumber}</p>}
                      </td>
                      <td className="p-4">
                        <p className="text-white">{r.order.buyerName || r.order.buyerEmail || "Unknown"}</p>
                        <p className="font-mono text-sm text-gray-400">{r.order.orderNumber ?? "–"}</p>
                        {r.order.refunded && (
                          <Badge className="mt-1 bg-red-500/20 text-red-400 border-red-500/30 gap-1">
                            <Undo2 className="w-3 h-3" /> Refunded
                          </Badge>
                        )}
                      </td>
                      <td className="p-4 whitespace-nowrap">
                        <p className="text-white">{r.status === "rewarded" ? `${r.amountSats.toLocaleString()} sats` : "–"}</p>
                      </td>
                      <td className="p-4">
                        <Badge className={`${statusColors[r.status] ?? ""} ${r.status === "held" ? "uppercase font-bold" : ""}`}>
                          {statusLabels[r.status] ?? r.status}
                        </Badge>
                        {r.reason && <p className="text-xs text-gray-500 mt-1">{reasonLabels[r.reason] ?? r.reason}</p>}
                        {r.status === "held" && (
                          <div className="flex gap-2 mt-2">
                            <Button
                              size="sm"
                              className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white"
                              disabled={busyId !== null}
                              onClick={() => resolve(r, "release")}
                            >
                              Release
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8"
                              disabled={busyId !== null}
                              onClick={() => resolve(r, "decline")}
                            >
                              Decline
                            </Button>
                          </div>
                        )}
                      </td>
                      <td className="p-4 text-sm text-gray-400 whitespace-nowrap">
                        {new Date(r.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
