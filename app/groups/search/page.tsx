"use client"

// Find a group is a bottom sheet on the profile now; old links land there.
import { useEffect } from "react"
import { useRouter } from "next/navigation"

export default function Redirect() {
  const router = useRouter()
  useEffect(() => {
    router.replace("/profile?sheet=find-group")
  }, [router])
  return null
}
