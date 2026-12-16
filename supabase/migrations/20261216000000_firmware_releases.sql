-- Over-the-air firmware updates for SatoshiPets (lib/firmware.ts).
--
-- A release is signed on the owner's computer; pets check the signature
-- before installing. This table and bucket only hold releases. Only the
-- service role reads or writes them (no RLS policies): pets get an offer in
-- their config and download through /api/device/firmware/:version.

CREATE TABLE IF NOT EXISTS public.firmware_releases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version TEXT NOT NULL UNIQUE,
  version_code INTEGER NOT NULL UNIQUE CHECK (version_code > 0),
  size INTEGER NOT NULL CHECK (size > 0),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  signature TEXT NOT NULL,
  rollout_percent INTEGER NOT NULL DEFAULT 100 CHECK (rollout_percent BETWEEN 1 AND 100),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.firmware_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.firmware_releases FROM anon, authenticated;

-- The version each pet last reported (X-Firmware-Version), to see a rollout land
ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS firmware_version TEXT;

-- Private bucket for the .bin files (served through the API, never public)
INSERT INTO storage.buckets (id, name, public)
VALUES ('firmware', 'firmware', false)
ON CONFLICT (id) DO NOTHING;
