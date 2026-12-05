"use client"

// Pet settings is a bottom sheet on the profile now; old links land there.
import { useEffect } from "react"
import { useRouter } from "next/navigation"

export default function PetSettingsRedirect() {
  const router = useRouter()
  useEffect(() => {
    router.replace("/profile?pet=settings")
  }, [router])
  return null
}
