/**
 * US states for the satoshipet.com checkout (app/satoshi-pet/store.tsx).
 * Pure data and helpers: safe to import anywhere.
 */

/** The states (and DC) the store ships to, for the checkout State select */
export const US_STATES: readonly { code: string; name: string }[] = [
  { code: 'AL', name: 'Alabama' }, { code: 'AK', name: 'Alaska' }, { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' }, { code: 'CA', name: 'California' }, { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' }, { code: 'DE', name: 'Delaware' }, { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' }, { code: 'GA', name: 'Georgia' }, { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' }, { code: 'IL', name: 'Illinois' }, { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' }, { code: 'KS', name: 'Kansas' }, { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' }, { code: 'ME', name: 'Maine' }, { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' }, { code: 'MI', name: 'Michigan' }, { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' }, { code: 'MO', name: 'Missouri' }, { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' }, { code: 'NV', name: 'Nevada' }, { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' }, { code: 'NM', name: 'New Mexico' }, { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' }, { code: 'ND', name: 'North Dakota' }, { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' }, { code: 'OR', name: 'Oregon' }, { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' }, { code: 'SC', name: 'South Carolina' }, { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' }, { code: 'TX', name: 'Texas' }, { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' }, { code: 'VA', name: 'Virginia' }, { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' }, { code: 'WI', name: 'Wisconsin' }, { code: 'WY', name: 'Wyoming' },
]

/**
 * Type-ahead for the State select. Browsers do this natively for a focused
 * <select>, but not all of them reliably (the owner typed "C" and nothing
 * happened), so the store does it too: typed letters within a second build up
 * a search ("C", "Ca", "Cal" land on California), the state name's start wins
 * and a two-letter code is the fallback ("NY" lands on New York). A single
 * letter (or the same letter again) steps through the states that start with
 * it, from the one selected, as the native select does. Returns the state
 * code to select, or null.
 */
export function stateTypeAhead(query: string, current: string): string | null {
  const q = query.toLowerCase()
  if (!q) return null
  if ([...q].every((c) => c === q[0])) {
    const starting = US_STATES.filter((s) => s.name.toLowerCase().startsWith(q[0]))
    if (starting.length === 0) return null
    const at = starting.findIndex((s) => s.code === current)
    return starting[(at + 1) % starting.length].code
  }
  const byName = US_STATES.find((s) => s.name.toLowerCase().startsWith(q))
  if (byName) return byName.code
  const byCode = US_STATES.find((s) => s.code.toLowerCase() === q)
  return byCode ? byCode.code : null
}
