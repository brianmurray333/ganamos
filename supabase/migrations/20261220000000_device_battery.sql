-- Pet battery, sent with each check-in (/api/device/config, firmware 0.1.13):
-- the latest reading on devices, and one reading per pet per 30 minutes in
-- device_battery_readings, to chart how fast each pet drains.

ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS battery_mv INTEGER,
  ADD COLUMN IF NOT EXISTS battery_pct SMALLINT,
  ADD COLUMN IF NOT EXISTS battery_charging BOOLEAN,
  ADD COLUMN IF NOT EXISTS battery_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.device_battery_readings (
  id BIGSERIAL PRIMARY KEY,
  device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  battery_mv INTEGER NOT NULL,
  battery_pct SMALLINT NOT NULL,
  charging BOOLEAN NOT NULL DEFAULT FALSE,
  firmware_version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS device_battery_readings_device_idx
  ON public.device_battery_readings (device_id, created_at DESC);

-- Server-only: written by the device API with the service role
ALTER TABLE public.device_battery_readings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.device_battery_readings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.device_battery_readings TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.device_battery_readings_id_seq TO service_role;
