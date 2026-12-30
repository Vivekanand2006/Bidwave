-- Run ONCE on an existing database made from an older schema.sql:
--   psql -U postgres -d bidwave -f migrate_timestamptz.sql
--
-- Old columns were "timestamp without time zone": they only stored a wall-clock reading, so the
-- result depended on the time zone of the database session and of Node. This converts every one of
-- them to "timestamp with time zone" (a real point in time).
--
-- The existing values are read as wall-clock times in THIS session's time zone, which is the zone
-- your database was using when the data was written (normally the server default). To use a
-- different zone, run first:   SET TIME ZONE 'Asia/Kolkata';
-- Check the value with:        SHOW TIME ZONE;

BEGIN;
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT table_name, column_name
    FROM   information_schema.columns
    WHERE  table_schema = 'public' AND data_type = 'timestamp without time zone'
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE timestamptz USING %I AT TIME ZONE current_setting(''TimeZone'')',
      c.table_name, c.column_name, c.column_name);
    RAISE NOTICE 'converted %.%', c.table_name, c.column_name;
  END LOOP;
END $$;
COMMIT;
