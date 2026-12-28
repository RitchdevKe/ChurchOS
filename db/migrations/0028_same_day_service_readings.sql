-- A service or repair is recorded with its date only, so its place within that day is unknown.
-- Its odometer reading is now compared with readings of earlier and later days, not of the same day.
-- (Before, it was taken as read at midday, so a repair after an afternoon trip was refused.)
-- Trips, fuel and lease handovers have a time, and are still checked against each other within the day.
DROP FUNCTION fleet_check_odometer(uuid, timestamptz, int, uuid);
CREATE FUNCTION fleet_check_odometer(p_vehicle uuid, p_at timestamptz, p_reading int, p_self uuid, p_date_only boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE lo int; hi int; v_day date := (p_at AT TIME ZONE 'Africa/Nairobi')::date;
BEGIN
  SELECT max(reading) FILTER (WHERE at < p_at), min(reading) FILTER (WHERE at > p_at) INTO lo, hi
    FROM vehicle_odometer_readings
   WHERE vehicle_id = p_vehicle AND source_id <> p_self
     AND NOT ((p_date_only OR source = 'service') AND (at AT TIME ZONE 'Africa/Nairobi')::date = v_day);
  IF lo IS NOT NULL AND p_reading < lo THEN
    RAISE EXCEPTION 'Odometer % km is below the % km already recorded before then', p_reading, lo;
  END IF;
  IF hi IS NOT NULL AND p_reading > hi THEN
    RAISE EXCEPTION 'Odometer % km is above the % km already recorded after then', p_reading, hi;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION fuel_service_odometer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'fuel_entries' THEN
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.filled_at, NEW.odometer, NEW.id);
  ELSE
    PERFORM fleet_check_odometer(NEW.vehicle_id, (NEW.service_date + time '12:00') AT TIME ZONE 'Africa/Nairobi', NEW.odometer, NEW.id, true);
  END IF;
  RETURN NEW;
END $$;
