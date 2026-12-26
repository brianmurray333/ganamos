"use client"

import type React from "react"

import { useState, useEffect, useCallback, useRef } from "react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAuth } from "@/components/auth-provider"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { toast } from "@/components/ui/toast"
import Image from "next/image"
import { Camera, Check, ImageUp, QrCode, User } from "lucide-react"
import { QRScanner } from "@/components/qr-scanner"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

type SearchedProfile = { id: string; username: string; name: string; avatar_url: string | null }

interface AddConnectedAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAccountAdded: (addedProfile?: SearchedProfile) => void
  /** Open straight to "Create Child Account" (the Family sheet's Kids + Add) */
  startWithChildForm?: boolean
}

export function AddConnectedAccountDialog({ open, onOpenChange, onAccountAdded, startWithChildForm }: AddConnectedAccountDialogProps) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [showEmailForm, setShowEmailForm] = useState(false)
  const [showChildAccountForm, setShowChildAccountForm] = useState(false)
  useEffect(() => {
    if (open && startWithChildForm) setShowChildAccountForm(true)
  }, [open, startWithChildForm])
  const [showQRScanner, setShowQRScanner] = useState(false)
  const [showUsernameSearch, setShowUsernameSearch] = useState(false)
  const [usernameQuery, setUsernameQuery] = useState("")
  const [searchResults, setSearchResults] = useState<SearchedProfile[]>([])
  const [searchedProfile, setSearchedProfile] = useState<SearchedProfile | null>(null)
  const [usernameSearchError, setUsernameSearchError] = useState<string | null>(null)
  const [childUsername, setChildUsername] = useState("")
  const [selectedAvatar, setSelectedAvatar] = useState("")
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  const [avatarTab, setAvatarTab] = useState("gallery")
  // Bumped whenever the child form is reset, so an upload still running from a
  // closed form doesn't land in the next one
  const uploadSessionRef = useRef(0)
  const { user } = useAuth()
  const supabase = createBrowserSupabaseClient()
  const [loadedImages, setLoadedImages] = useState<Record<string, boolean>>({})
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const [isSearching, setIsSearching] = useState(false)

  // The child form starts with an avatar picked, so a name is all it needs
  useEffect(() => {
    if (showChildAccountForm && !selectedAvatar && ghibliAvatars.length) {
      setSelectedAvatar(ghibliAvatars[Math.floor(Math.random() * ghibliAvatars.length)])
    }
  }, [showChildAccountForm, selectedAvatar])

  // Preload avatar images when dialog opens
  useEffect(() => {
    if (open && typeof window !== "undefined") {
      try {
        ghibliAvatars.forEach((src) => {
          const img = document.createElement('img')
          img.src = src
        })
      } catch (error) {
        console.warn("Failed to preload avatar images:", error)
      }
    }
  }, [open])

  // Studio Ghibli-style animal avatar options (7 images + camera option)
  const ghibliAvatars = [
    "/images/avatars/ghibli-1.png", // Fox
    "/images/avatars/ghibli-2.png", // Bunny
    "/images/avatars/ghibli-3.png", // Owl
    "/images/avatars/ghibli-4.png", // Cat
    "/images/avatars/ghibli-5.png", // Deer
    "/images/avatars/ghibli-6.png", // Bear
    "/images/avatars/ghibli-7.png", // Swan
  ]

  const handleGoogleConnect = async () => {
    setIsLoading(true)
    try {
      // For now, show a message that this feature is coming soon
      toast("Coming Soon", {
        description: "Google account connection will be available soon. Please use email/password for now.",
      })
    } catch (error) {
      console.error("Error connecting Google account:", error)
      toast.error("Error", {
        description: "Failed to connect Google account",
      })
    } finally {
      setIsLoading(false)
    }
  }

  // Linking an existing account (switch into it / act as it) is created only
  // server-side for child accounts (/api/child-account). There is deliberately
  // no client path to connect another existing user's account.

  const handleQRScan = async (scannedData: string) => {
    if (!user) return

    setIsLoading(true)
    try {
      // Check if scanned data is a UUID or username
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      const isUUID = uuidRegex.test(scannedData)
      
      // Get the profile by username or user ID
      const { data: profileData, error: profileError } = await supabase
        .from("profiles")
        .select("id, username, name, avatar_url")
        .eq(isUUID ? "id" : "username", scannedData)
        .single()

      if (profileError || !profileData) {
        toast.error("Account Not Found", {
          description: "No account found for this QR code.",
        })
        setShowQRScanner(false)
        setIsLoading(false)
        return
      }

      // Check if already in family members
      const { data: existingMember } = await supabase
        .from("family_members")
        .select("id")
        .eq("user_id", user.id)
        .eq("member_id", profileData.id)
        .single()

      if (existingMember) {
        toast("Already Added", {
          description: "This person is already in your family.",
        })
        setShowQRScanner(false)
        setIsLoading(false)
        return
      }

      // Add to family_members (NOT connected_accounts - no profile toggling)
      const { error: insertError } = await supabase.from("family_members").insert({
        user_id: user.id,
        member_id: profileData.id,
      })

      if (insertError) {
        throw insertError
      }

      toast.success("Added to Family", {
        description: `${profileData.name} added to your family via QR code.`,
      })

      // Close scanner and dialog
      setShowQRScanner(false)
      onOpenChange(false)
      onAccountAdded()

    } catch (error) {
      console.error("Error adding family member via QR:", error)
      toast.error("Failed to Add", {
        description: "Failed to add family member. Please try again.",
      })
      setShowQRScanner(false)
    } finally {
      setIsLoading(false)
    }
  }

  // Typeahead search with debounce
  const performTypeaheadSearch = useCallback(async (query: string) => {
    if (!query.trim() || query.length < 2) {
      setSearchResults([])
      return
    }

    setIsSearching(true)
    try {
      const cleanQuery = query.startsWith('@') ? query.substring(1) : query

      const { data: profiles, error } = await supabase
        .from("profiles")
        .select("id, username, name, avatar_url")
        .or(`username.ilike.%${cleanQuery.toLowerCase()}%,name.ilike.%${cleanQuery}%`)
        .neq("id", user?.id || "")
        .limit(5)

      if (error) {
        console.error("Error in typeahead search:", error)
        return
      }

      setSearchResults(profiles || [])
    } catch (error) {
      console.error("Error in typeahead search:", error)
    } finally {
      setIsSearching(false)
    }
  }, [supabase, user?.id])

  // Handle input change with debounced typeahead
  const handleUsernameInputChange = useCallback((value: string) => {
    setUsernameQuery(value)
    setUsernameSearchError(null)
    setSearchedProfile(null)

    // Clear existing timeout
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current)
    }

    // Debounce the search
    searchTimeoutRef.current = setTimeout(() => {
      performTypeaheadSearch(value)
    }, 300)
  }, [performTypeaheadSearch])

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current)
      }
    }
  }, [])

  const handleUsernameSearch = async () => {
    if (!usernameQuery.trim()) {
      setUsernameSearchError("Please enter a username")
      return
    }

    setIsLoading(true)
    setUsernameSearchError(null)
    setSearchedProfile(null)

    try {
      // Clean the username (remove @ if present)
      const cleanUsername = usernameQuery.startsWith('@') ? usernameQuery.substring(1) : usernameQuery

      const { data: profileData, error: profileError } = await supabase
        .from("profiles")
        .select("id, username, name, avatar_url")
        .eq("username", cleanUsername.toLowerCase())
        .single()

      if (profileError || !profileData) {
        setUsernameSearchError(`No user found with username "${cleanUsername}"`)
        return
      }

      setSearchedProfile(profileData)
      setSearchResults([]) // Clear typeahead results when exact match is found
    } catch (error) {
      console.error("Error searching for user:", error)
      setUsernameSearchError("An error occurred while searching")
    } finally {
      setIsLoading(false)
    }
  }

  // Connect a user by profile - can be called from typeahead directly or from confirmation view
  const connectUserByProfile = async (profileToAdd: SearchedProfile) => {
    if (!user) return

    setIsLoading(true)
    try {
      // Check if already in family members
      const { data: existingMember } = await supabase
        .from("family_members")
        .select("id")
        .eq("user_id", user.id)
        .eq("member_id", profileToAdd.id)
        .single()

      if (existingMember) {
        toast("Already Added", {
          description: "This person is already in your family.",
        })
        setIsLoading(false)
        return
      }

      // Add to family_members (NOT connected_accounts - no profile toggling)
      const { error: insertError } = await supabase.from("family_members").insert({
        user_id: user.id,
        member_id: profileToAdd.id,
      })

      if (insertError) {
        throw insertError
      }

      toast.success("Added to Family", {
        description: `${profileToAdd.name} added to your family for quick sending.`,
      })

      // Reset and close
      setUsernameQuery("")
      setSearchedProfile(null)
      setSearchResults([])
      setShowUsernameSearch(false)
      onOpenChange(false)
      // Pass the added profile back so family section can update immediately
      onAccountAdded(profileToAdd)
    } catch (error) {
      console.error("Error adding family member:", error)
      toast.error("Failed to Add", {
        description: "Failed to add family member. Please try again.",
      })
    } finally {
      setIsLoading(false)
    }
  }

  // Wrapper for the confirmation view's Add button
  const handleConnectSearchedUser = async () => {
    if (!searchedProfile) return
    await connectUserByProfile(searchedProfile)
  }

  const handleCreateChildAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user) return

    setIsLoading(true)
    try {
      // Call the API route to create the child account
      const response = await fetch("/api/child-account", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: childUsername,
          avatarUrl: selectedAvatar,
          primaryUserId: user.id,
        }),
      })

      const result = await response.json()

      if (!response.ok) {
        throw new Error(result.error || "Failed to create child account")
      }

      toast.success("Child Account Created", {
        description: `Successfully created ${result.profile.name}'s account.`,
      })

      // Reset form and close dialog
      setChildUsername("")
      setSelectedAvatar("")
      setAvatarTab("gallery")
      uploadSessionRef.current++
      setShowChildAccountForm(false)
      onOpenChange(false)
      onAccountAdded()
    } catch (error) {
      console.error("Error creating child account:", error)
      toast.error("Creation Failed", {
        description: "Failed to create the child account. Please try again.",
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    event.target.value = ""  // picking the same photo again still fires
    if (!user) return
    if (!file.type.startsWith("image/")) {
      toast.error("Please choose a photo")
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error("File too large", { description: "Please choose a photo smaller than 5MB" })
      return
    }
    // Stored like profile photos (avatar-selector), so it shows everywhere,
    // not just in this browser tab
    const session = uploadSessionRef.current
    setUploadingAvatar(true)
    try {
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg"
      const filePath = `${user.id}-child-${Date.now()}.${ext}`
      const { error: uploadError } = await supabase.storage
        .from("profile-avatars")
        .upload(filePath, file, { cacheControl: "3600", upsert: false })
      if (uploadError) throw uploadError
      const {
        data: { publicUrl },
      } = supabase.storage.from("profile-avatars").getPublicUrl(filePath)
      if (session === uploadSessionRef.current) setSelectedAvatar(publicUrl)
    } catch (error) {
      if (session !== uploadSessionRef.current) return
      console.error("Error uploading avatar:", error)
      toast.error("Error", {
        description: "Failed to upload avatar",
      })
    } finally {
      if (session === uploadSessionRef.current) setUploadingAvatar(false)
    }
  }

  const handleClose = () => {
    setEmail("")
    setPassword("")
    setShowEmailForm(false)
    setShowChildAccountForm(false)
    setShowUsernameSearch(false)
    setUsernameQuery("")
    setSearchedProfile(null)
    setSearchResults([])
    setUsernameSearchError(null)
    setChildUsername("")
    setSelectedAvatar("")
    setAvatarTab("gallery")
    uploadSessionRef.current++
    setUploadingAvatar(false)
    onOpenChange(false)
  }

  // Determine the dialog title based on current view
  const getDialogTitle = () => {
    if (showUsernameSearch) return "Find User"
    if (showChildAccountForm) return "Create Child Account"
    if (showEmailForm) return "Connect by Email"
    if (showQRScanner) return "Scan QR Code"
    return "Add Connected Account"
  }

  return (
    <BottomSheet open={open} onOpenChange={handleClose}>
      <BottomSheetContent
        onDismiss={handleClose}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
        onEscapeKeyDown={(e) => {
          // Escape over the full-screen scanner closes the scanner, not the sheet
          if (showQRScanner) {
            e.preventDefault()
            setShowQRScanner(false)
          }
        }}
        aria-describedby={undefined}
        header={
          <div className="px-5 pb-3 pt-1 text-left lg:pt-6">
            <BottomSheetTitle className="pr-10 text-xl font-bold">{getDialogTitle()}</BottomSheetTitle>
          </div>
        }
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-4 space-y-4">
          {showChildAccountForm ? (
            <form onSubmit={handleCreateChildAccount} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="child-username">Username</Label>
                <Input
                  id="child-username"
                  type="text"
                  placeholder="Enter username"
                  value={childUsername}
                  onChange={(e) => setChildUsername(e.target.value)}
                  required
                  disabled={isLoading}
                />
              </div>

              <div className="space-y-2">
                <Label>Choose Avatar</Label>
                {/* Same three ways as Update Profile Picture: an animal, a new photo, or one from the device */}
                <Tabs value={avatarTab} onValueChange={setAvatarTab}>
                  <TabsList className="grid w-full grid-cols-3">
                    <TabsTrigger value="gallery">Gallery</TabsTrigger>
                    <TabsTrigger value="camera">Camera</TabsTrigger>
                    <TabsTrigger value="upload">Upload</TabsTrigger>
                  </TabsList>

                  <TabsContent value="gallery" className="mt-4">
                    <div className="grid min-h-[9.5rem] grid-cols-4 gap-3 p-1">
                      {ghibliAvatars.map((avatar, index) => (
                        <button
                          type="button"
                          key={index}
                          aria-label={`Avatar ${index + 1}`}
                          aria-pressed={selectedAvatar === avatar}
                          className={`relative w-16 h-16 rounded-full cursor-pointer transition-all ${
                            selectedAvatar === avatar
                              ? "ring-[3px] ring-green-500 ring-offset-2 ring-offset-background"
                              : "opacity-70 hover:opacity-100"
                          }`}
                          onClick={() => setSelectedAvatar(avatar)}
                        >
                          <span className="absolute inset-0 overflow-hidden rounded-full">
                            {!loadedImages[avatar] && <span className="absolute inset-0 bg-gray-200 animate-pulse rounded-full" />}
                            <Image
                              src={avatar || "/placeholder.svg"}
                              alt={`Studio Ghibli animal avatar ${index + 1}`}
                              fill
                              className="object-cover"
                              sizes="64px"
                              priority={index < 4}
                              loading={index < 4 ? "eager" : "lazy"}
                              onLoad={() => setLoadedImages((prev) => ({ ...prev, [avatar]: true }))}
                            />
                          </span>
                          {selectedAvatar === avatar && (
                            <span className="absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-green-500 text-white ring-2 ring-background">
                              <Check className="h-3 w-3" strokeWidth={3} />
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </TabsContent>

                  {(["camera", "upload"] as const).map((mode) => {
                    const photo = selectedAvatar && !ghibliAvatars.includes(selectedAvatar) ? selectedAvatar : null
                    return (
                      <TabsContent key={mode} value={mode} className="mt-4">
                        <div className="flex min-h-[9.5rem] flex-col items-center justify-center gap-3">
                          <div className="relative h-20 w-20 overflow-hidden rounded-full bg-muted">
                            {photo ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={photo} alt="Chosen photo" className="h-full w-full object-cover" />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center text-muted-foreground">
                                {mode === "camera" ? <Camera className="h-7 w-7" /> : <ImageUp className="h-7 w-7" />}
                              </span>
                            )}
                            {uploadingAvatar && (
                              <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                                <span className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                              </span>
                            )}
                          </div>
                          <label
                            htmlFor={`child-avatar-${mode}`}
                            className={`cursor-pointer rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 ${
                              uploadingAvatar || isLoading ? "pointer-events-none opacity-50" : ""
                            }`}
                          >
                            {uploadingAvatar ? "Uploading..." : mode === "camera" ? (photo ? "Retake photo" : "Take photo") : photo ? "Choose another" : "Choose photo"}
                          </label>
                          <input
                            id={`child-avatar-${mode}`}
                            type="file"
                            accept="image/*"
                            {...(mode === "camera" ? { capture: "user" as const } : {})}
                            className="hidden"
                            onChange={handleFileUpload}
                            disabled={uploadingAvatar || isLoading}
                          />
                        </div>
                      </TabsContent>
                    )
                  })}
                </Tabs>
              </div>

              <div className="flex flex-col gap-3">
                <Button
                  size="xl"
                  type="submit"
                  disabled={isLoading || uploadingAvatar || !selectedAvatar || !childUsername.trim()}
                  className="w-full"
                >
                  {isLoading ? "Creating..." : "Create Account"}
                </Button>
                <Button
                  size="xl"
                  type="button"
                  variant="outline"
                  onClick={() => setShowChildAccountForm(false)}
                  disabled={isLoading}
                  className="w-full"
                >
                  Back
                </Button>
              </div>
            </form>
          ) : showUsernameSearch ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="username-search">Username</Label>
                <div className="flex gap-2">
                  <Input
                    id="username-search"
                    type="text"
                    placeholder="@username"
                    value={usernameQuery}
                    onChange={(e) => handleUsernameInputChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleUsernameSearch()
                      }
                    }}
                    disabled={isLoading}
                  />
                  <Button
                    type="button"
                    onClick={handleUsernameSearch}
                    disabled={isLoading || !usernameQuery.trim()}
                    className="text-white"
                  >
                    {isLoading ? "..." : "Search"}
                  </Button>
                </div>
                {usernameSearchError && (
                  <p className="text-sm text-red-500">{usernameSearchError}</p>
                )}
              </div>

              {/* Typeahead search results */}
              {searchResults.length > 0 && !searchedProfile && (
                <div className="space-y-2">
                  {searchResults.map((profile) => (
                    <div
                      key={profile.id}
                      className="p-3 bg-gray-50 dark:bg-gray-800 rounded-lg cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                      onClick={() => connectUserByProfile(profile)}
                    >
                      <div className="flex items-center gap-3">
                        <Avatar className="w-12 h-12">
                          <AvatarImage
                            src={profile.avatar_url ?? undefined}
                            alt={profile.name || "User"}
                            className="object-cover"
                          />
                          <AvatarFallback>
                            <User className="h-5 w-5" />
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex-1">
                          <p className="font-medium">{profile.name}</p>
                          <p className="text-sm text-muted-foreground">@{profile.username}</p>
                        </div>
                        <Button
                          onClick={(e) => {
                            e.stopPropagation()
                            connectUserByProfile(profile)
                          }}
                          size="sm"
                          className="text-white"
                          disabled={isLoading}
                        >
                          {isLoading ? "..." : "Add"}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Show loading state for typeahead */}
              {isSearching && usernameQuery.length >= 2 && (
                <p className="text-sm text-muted-foreground">Searching...</p>
              )}

              {/* Selected profile from exact search or typeahead selection */}
              {searchedProfile && (
                <div className="p-3 bg-gray-50 dark:bg-gray-800 rounded-lg">
                  <div className="flex items-center gap-3">
                    <Avatar className="w-12 h-12">
                      <AvatarImage
                        src={searchedProfile.avatar_url ?? undefined}
                        alt={searchedProfile.name || "User"}
                        className="object-cover"
                      />
                      <AvatarFallback>
                        <User className="h-5 w-5" />
                      </AvatarFallback>
                    </Avatar>
                    <div className="flex-1">
                      <p className="font-medium">{searchedProfile.name}</p>
                      <p className="text-sm text-muted-foreground">@{searchedProfile.username}</p>
                    </div>
                    <Button
                      onClick={handleConnectSearchedUser}
                      disabled={isLoading}
                      size="sm"
                      className="text-white"
                    >
                      {isLoading ? "..." : "Add"}
                    </Button>
                  </div>
                </div>
              )}

              <Button
                size="xl"
                type="button"
                variant="outline"
                onClick={() => {
                  setShowUsernameSearch(false)
                  setUsernameQuery("")
                  setSearchedProfile(null)
                  setSearchResults([])
                  setUsernameSearchError(null)
                }}
                disabled={isLoading}
                className="w-full"
              >
                Back
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <Button
                size="xl"
                className="w-full flex items-center justify-center gap-2"
                variant="default"
                onClick={() => setShowQRScanner(true)}
                disabled={isLoading}
              >
                <QrCode className="h-4 w-4" />
                Scan QR Code
              </Button>

              <Button
                size="xl"
                className="w-full flex items-center justify-center gap-2"
                variant="secondary"
                onClick={() => setShowUsernameSearch(true)}
                disabled={isLoading}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                Find by Username
              </Button>

              <Button
                size="xl"
                className="w-full"
                variant="outline"
                onClick={() => setShowChildAccountForm(true)}
                disabled={isLoading}
              >
                Create Child Account
              </Button>
            </div>
          )}
        </div>

        {/* QR Scanner: its own full-screen layer (fixed, z-[60]) above the sheet.
            Rendered inside the sheet content so the sheet's focus trap and
            outside-tap handling treat it as part of the sheet. */}
        <QRScanner
          isOpen={showQRScanner}
          onScan={handleQRScan}
          onClose={() => setShowQRScanner(false)}
        />
      </BottomSheetContent>
    </BottomSheet>
  )
}
