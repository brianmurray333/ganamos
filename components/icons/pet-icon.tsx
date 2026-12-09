import { Cat, Dog, Rabbit, Squirrel, Turtle } from "lucide-react"
import { OwlIcon } from "@/components/icons/owl-icon"
import { BearIcon, FoxIcon, PandaIcon } from "@/components/icons/pet-faces"

/** One icon for every pet type; unknown types fall back to the cat. */
export function PetIcon({
  type,
  size = 24,
  color = "currentColor",
  strokeWidth = 2,
  className,
}: {
  type: string | null | undefined
  size?: number
  color?: string
  strokeWidth?: number
  className?: string
}) {
  const props = { size, color, strokeWidth, className }
  switch (type) {
    case "dog": return <Dog {...props} />
    case "rabbit": return <Rabbit {...props} />
    case "squirrel": return <Squirrel {...props} />
    case "turtle": return <Turtle {...props} />
    case "owl": return <OwlIcon size={size} color={color} className={className} />
    case "panda": return <PandaIcon {...props} />
    case "fox": return <FoxIcon {...props} />
    case "bear": return <BearIcon {...props} />
    default: return <Cat {...props} />
  }
}
