/**
 * What the parent is told before removing a kid (the family sheet and the
 * profile's delete dialog). Client-safe: words only, from the preview that
 * GET /api/family/remove-kid returns.
 */
export type KidRemovalPreviewView = {
  kind: "managed" | "linked" | "not_creator"
  creatorName?: string | null
  kidName: string
  balance: number
  openJobs: number
  sentJobs?: number
  givenJobs?: number
  petName: string | null
  blocker: "payout_in_flight" | "fix_in_review" | "reward_pending" | "not_active" | "negative_balance" | null
}

const sats = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "sat" : "sats"}`

/** The confirmation's lines, in order */
export function kidRemovalLines(p: KidRemovalPreviewView): string[] {
  const name = p.kidName
  if (p.kind === "not_creator") return []
  if (p.kind === "linked") {
    return [`${name} leaves the family and is disconnected from your account. Their own account stays.`]
  }
  const lines = [`Removing ${name} deletes their account.`]
  if (p.balance > 0) lines.push(`${name}'s ${sats(p.balance)} will go to you.`)
  if (p.petName) lines.push(`Their pet ${p.petName} goes back to its setup screen.`)
  if (p.openJobs > 0) {
    lines.push(
      `${p.openJobs === 1 ? "The job they posted is" : `The ${p.openJobs} jobs they posted are`} cancelled, and the sats go to you too.`,
    )
  }
  const sent = p.sentJobs || 0
  if (sent > 0) {
    lines.push(
      `${sent === 1 ? "The job sent only to them is" : `The ${sent} jobs sent only to them are`} cancelled, and the sats go back to whoever posted ${sent === 1 ? "it" : "them"}.`,
    )
  }
  const given = p.givenJobs || 0
  if (given > 0) {
    lines.push(`${given === 1 ? "The group job assigned to them stays" : `The ${given} group jobs assigned to them stay`} posted for the rest of the group.`)
  }
  return lines
}

/** Why it can't happen right now, if anything */
export function kidRemovalBlocker(p: KidRemovalPreviewView): string | null {
  if (p.kind === "not_creator") {
    const by = p.creatorName || "the parent who added them"
    return `Only ${by} can remove ${p.kidName}, since ${by} added ${p.kidName}'s account.`
  }
  if (p.blocker === "payout_in_flight") return `${p.kidName} has a withdrawal that hasn't finished yet. Try again once it's done.`
  if (p.blocker === "fix_in_review") return `${p.kidName} has a job waiting for review. Approve or reject it first.`
  if (p.blocker === "reward_pending") return `${p.kidName} was just paid for a job and it hasn't gone through yet. Try again in a minute.`
  if (p.blocker) return `${p.kidName}'s account can't be removed right now.`
  return null
}

/** The toast after it's done */
export function kidRemovedToast(kidName: string, moved: number): { title: string; description?: string } {
  return {
    title: `${kidName}'s account was deleted`,
    description: moved > 0 ? `${sats(moved)} moved to your account.` : undefined,
  }
}
