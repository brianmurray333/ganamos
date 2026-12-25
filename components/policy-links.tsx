import { STORE_POLICY_LINKS } from "@/lib/store-policies"

/** Links between the policy pages, shown at the foot of each one */
export function PolicyLinks() {
  return (
    <nav aria-label="Policies" className="mt-8 flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm">
      {STORE_POLICY_LINKS.map((l) => (
        <a key={l.href} href={l.href} className="text-emerald-700 hover:text-emerald-800 hover:underline">
          {l.label}
        </a>
      ))}
    </nav>
  )
}
