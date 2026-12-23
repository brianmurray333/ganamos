/** How often an open pet setup refreshes its "being set up" mark. The server
 * keeps a mark PAIRING_SCAN_WINDOW_SECONDS (lib/pet-sightings.ts), well
 * longer, so one slow request doesn't drop the pet's egg. Shared by server
 * and client code (no imports). */
export const PAIRING_SCAN_HEARTBEAT_SECONDS = 15
