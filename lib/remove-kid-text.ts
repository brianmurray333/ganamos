/**
 * What the parent is told before removing a kid (the family sheet and the
 * profile's delete dialog). Client-safe: words only, from the preview that
 * GET /api/family/remove-kid returns.
 */
export type KidRemovalPreviewView = {
  kind: "managed" | "linked"
  kidName: string
  balance: number
  openJobs: number
  petName: string | null
  blocker: "payout_in_flight" | "fix_in_review" | null
}

const sats = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "sat" : "sats"}`

/** The confirmation's lines, in order */
export function kidRemovalLines(p: KidRemovalPreviewView): string[] {
  const name = p.kidName
  if (p.kind === "linked") {
    return [`${name} leaves the family and is disconnected from your account. Their own account stays.`]
  }
  const lines = [`Removing ${name} deletes their account.`]
  if (p.balance > 0) lines.push(`${name}'s ${sats(p.balance)} will go to you.`)
  if (p.petName) lines.push(`Their pet ${p.petName} goes back to its setup screen.`)
  if (p.openJobs > 0) {
    lines.push(
      `${p.openJobs === 1 ? "Their open job is" : `Their ${p.openJobs} open jobs are`} cancelled, and the sats go back to whoever posted ${p.openJobs === 1 ? "it" : "them"}.`,
    )
  }
  return lines
}

/** Why it can't happen right now, if anything */
export function kidRemovalBlocker(p: KidRemovalPreviewView): string | null {
  if (p.blocker === "payout_in_flight") return `${p.kidName} has a withdrawal that hasn't finished yet. Try again once it's done.`
  if (p.blocker === "fix_in_review") return `${p.kidName} has a job waiting for review. Approve or reject it first.`
  return null
}

/** The toast after it's done */
export function kidRemovedToast(kidName: string, moved: number): { title: string; description?: string } {
  return {
    title: `${kidName}'s account was deleted`,
    description: moved > 0 ? `${sats(moved)} moved to your account.` : undefined,
  }
}
