import type { Config } from "tailwindcss"

const config = {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./app/**/*.{ts,tsx}",
    "./src/**/*.{ts,tsx}",
    "*.{js,ts,jsx,tsx,mdx}",
  ],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)"],
        display: ["var(--font-display)"],
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      // Golden-ratio steps (each ×1.618): 5, 8, 13, 21, 34, 55 px
      spacing: {
        "phi-1": "5px",
        "phi-2": "8px",
        "phi-3": "13px",
        "phi-4": "21px",
        "phi-5": "34px",
        "phi-6": "55px",
      },
      // Type on half-steps of the same ratio (×√1.618 ≈ 1.272): 13, 16, 21, 26, 34
      fontSize: {
        "phi-sm": ["13px", { lineHeight: "1.4" }],
        "phi-base": ["16px", { lineHeight: "1.5" }],
        "phi-lg": ["21px", { lineHeight: "1.3" }],
        "phi-xl": ["26px", { lineHeight: "1.2" }],
        "phi-2xl": ["34px", { lineHeight: "1.1" }],
      },
      aspectRatio: {
        golden: "1.618 / 1",
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        // Calm waiting states: one full cycle every 10 s (6 slow breaths a minute)
        breathe: {
          "0%, 100%": { transform: "scale(0.55)", opacity: "0.6" },
          "50%": { transform: "scale(1)", opacity: "1" },
        },
        glimmer: {
          "0%, 100%": { backgroundPosition: "100% 0" },
          "50%": { backgroundPosition: "0% 0" },
        },
        // Slow, faint sheen across the map placeholder canvas
        "map-sheen": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(100%)" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "map-sheen": "map-sheen 2.4s ease-in-out infinite",
        breathe: "breathe 10s ease-in-out infinite",
        glimmer: "glimmer 10s ease-in-out infinite",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
} satisfies Config

export default config
