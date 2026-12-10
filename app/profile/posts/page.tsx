"use client"

// Posts (now a filter in Activity) is a bottom sheet on the profile now; old links land there.
import { useEffect } from "react"
import { useRouter } from "next/navigation"

export default function Redirect() {
  const router = useRouter()
  useEffect(() => {
    router.replace("/profile?sheet=activity")
  }, [router])
  return null
}
