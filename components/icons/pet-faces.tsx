/**
 * Owl, panda, fox and bear in the same line style as the Lucide cat and dog the
 * app already uses: a 24 x 24 face, round caps and joins, drawn in the
 * current colour, so they switch with the theme like the other pet icons.
 */

type PetFaceProps = {
  size?: number
  color?: string
  strokeWidth?: number
  className?: string
}

function svgProps(size: number, color: string, strokeWidth: number, className?: string) {
  return {
    xmlns: "http://www.w3.org/2000/svg",
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: color,
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true,
  }
}

export function PandaIcon({ size = 24, color = "currentColor", strokeWidth = 2, className }: PetFaceProps) {
  return (
    <svg {...svgProps(size, color, strokeWidth, className)}>
      <path d="M4.98 9.27A2.9 2.9 0 1 1 8.28 6.76A8.5 7.5 0 0 1 15.72 6.76A2.9 2.9 0 1 1 19.02 9.27A8.5 7.5 0 1 1 4.98 9.27Z" />
      <path d="M10.3 13.6c-.5 1.3-1.7 2-2.7 1.6s-1.3-1.8-.8-3.1 1.7-2 2.7-1.6 1.3 1.8.8 3.1Z" />
      <path d="M13.7 13.6c.5 1.3 1.7 2 2.7 1.6s1.3-1.8.8-3.1-1.7-2-2.7-1.6-1.3 1.8-.8 3.1Z" />
      <path d="M8.55 12.9v.01" />
      <path d="M15.45 12.9v.01" />
      <path d="M11.25 16.25h1.5L12 17z" />
      <path d="M10.5 18.4c.9.5 2.1.5 3 0" />
    </svg>
  )
}

export function FoxIcon({ size = 24, color = "currentColor", strokeWidth = 2, className }: PetFaceProps) {
  return (
    <svg {...svgProps(size, color, strokeWidth, className)}>
      {/* One outline (pointed ears, cheeks, a narrow chin); nothing crosses the face */}
      <path d="M12 21 4.6 15.2 2.5 13l1.6-2.4L4.6 3l4.9 4.1Q12 6.4 14.5 7.1L19.4 3l.5 7.6 1.6 2.4-2.1 2.2Z" />
      <path d="M9 12v.5" />
      <path d="M15 12v.5" />
      <path d="M11.2 16.4h1.6L12 17.3z" />
    </svg>
  )
}

export function BearIcon({ size = 24, color = "currentColor", strokeWidth = 2, className }: PetFaceProps) {
  return (
    <svg {...svgProps(size, color, strokeWidth, className)}>
      <path d="M4.98 9.27A2.9 2.9 0 1 1 8.28 6.76A8.5 7.5 0 0 1 15.72 6.76A2.9 2.9 0 1 1 19.02 9.27A8.5 7.5 0 1 1 4.98 9.27Z" />
      <path d="M8.5 12.5v.5" />
      <path d="M15.5 12.5v.5" />
      <path d="M15 16.75c0 1.45-1.34 2.6-3 2.6s-3-1.15-3-2.6 1.34-2.6 3-2.6 3 1.15 3 2.6Z" />
      <path d="M11.25 15.75h1.5L12 16.5z" />
    </svg>
  )
}

export function OwlIcon({ size = 24, color = "currentColor", strokeWidth = 2, className }: PetFaceProps) {
  return (
    <svg {...svgProps(size, color, strokeWidth, className)}>
      <path d="M3.8 4 7.8 7.3Q12 6 16.2 7.3L20.2 4c.6 2.9.8 5.5.8 8.5 0 5-4 8.5-9 8.5s-9-3.5-9-8.5c0-3 .2-5.6.8-8.5Z" />
      <path d="M11.5 12.3a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
      <path d="M18.5 12.3a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
      <path d="M8.5 12.3h.01" />
      <path d="M15.5 12.3h.01" />
      <path d="M11 16l1 1.6 1-1.6" />
    </svg>
  )
}
