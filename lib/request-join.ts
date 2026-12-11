/**
 * Ask to join a group (for yourself, or for one of your child accounts).
 * Returns the membership status afterwards: "pending", or "approved" if
 * they're already in. Emails the group's admins when a new request goes in.
 */
export async function requestToJoinGroup(groupId: string, userId: string): Promise<"pending" | "approved"> {
  const res = await fetch("/api/groups/request-join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ groupId, userId }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.success) throw new Error(data.error || "Failed to send join request")

  if (data.requested) {
    // Email the group's admins (fire and forget)
    fetch("/api/email/group-join-request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupId, requesterId: userId }),
    }).catch((err) => console.error("Failed to send join request email:", err))
  }
  return data.status === "approved" ? "approved" : "pending"
}
