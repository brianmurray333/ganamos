-- Add panda, fox and bear to the allowed pet_type values for devices
ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_pet_type_check;

ALTER TABLE devices ADD CONSTRAINT devices_pet_type_check
  CHECK (pet_type IN ('cat', 'dog', 'rabbit', 'squirrel', 'turtle', 'owl', 'panda', 'fox', 'bear'));

COMMENT ON COLUMN devices.pet_type IS 'The type of virtual pet: cat, dog, rabbit, squirrel, turtle, owl, panda, fox, or bear';
