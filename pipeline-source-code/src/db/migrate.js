const { getDb } = require('../config/db');
const logger = require('../config/logger');

const migrate = () => {
  const db = getDb();

  logger.info('Running database migrations...');

  // We wrap all CREATE TABLE and CREATE INDEX statements in a single transaction
  // This means either everything is created successfully together
  // or nothing is created at all if something fails
  // This prevents a situation where one table exists but the other does not
  const runMigrations = db.transaction(() => {

    // ─────────────────────────────────────────────────────────────────────────
    // TABLE 1: device_telemetry
    // This table stores the result of every device poll attempt
    // Every 5 minutes our pipeline polls 193 devices
    // Each poll attempt writes exactly one row into this table
    // Over time this builds a complete history of every device's polling status
    // Expected growth: ~193 rows every 5 minutes = ~83,000 rows over 3 days
    // ─────────────────────────────────────────────────────────────────────────
    db.exec(`
      CREATE TABLE IF NOT EXISTS device_telemetry (

        -- Unique identifier for each row, auto incremented by SQLite
        id            INTEGER PRIMARY KEY AUTOINCREMENT,

        -- The external_id of the device this reading belongs to
        -- Stores values like DEV-1, DEV-17 etc — NOT internal UUIDs
        -- We store external_id because that is what the Trace Energy API uses
        -- and what the workers receive in their job data from the scheduler
        device_id     TEXT NOT NULL,

        -- The external_id of the consumer who owns this device
        -- Stored here to avoid expensive JOIN queries when the dashboard
        -- needs to display data — the consumer_id is required by the
        -- Trace Energy API to call the correct endpoint
        consumer_id   TEXT NOT NULL,

        -- The intended 5-minute boundary time when this poll was scheduled
        -- e.g. if the poll fires at 09:05 this will be 2026-04-06T09:05:00.000Z
        -- IMPORTANT: this is always the clean boundary time, never Date.now()
        -- All 193 device rows from the same poll round share the exact same
        -- scheduled_at value — this is how we group rows by poll round
        -- and power the summary cards on the dashboard
        scheduled_at  TEXT NOT NULL,

        -- The actual real clock time when this specific worker ran
        -- Different from scheduled_at because workers finish at slightly
        -- different times depending on API response speed
        -- Useful for monitoring how long each poll round actually takes
        polled_at     TEXT NOT NULL,

        -- The full response from the Trace Energy API stored as a JSON string
        -- NULL when status is 'missing' or 'error' and no data was returned
        -- Storing the full payload allows us to inspect raw API responses
        -- later if we need to debug any issues
        payload       TEXT,

        -- The outcome of this poll attempt — one of three possible values:
        -- 'success' = API returned valid telemetry data for this device
        -- 'missing' = API responded but had no reading available for this device
        -- 'error'   = the API call itself failed (network issue, timeout, 500 etc)
        -- We always write a row regardless of outcome — never skip a poll slot
        status        TEXT NOT NULL,

        -- The error message if status is 'error'
        -- NULL for 'success' and 'missing' rows
        -- Helps diagnose exactly what went wrong without digging through logs
        error_message TEXT

        -- NOTE: No FOREIGN KEY constraint here intentionally
        -- device_id stores external_id values like DEV-1, DEV-17
        -- The device table primary key is an internal UUID not external_id
        -- A foreign key referencing device.id would always fail because
        -- DEV-1 does not exist in the UUID column
        -- Data integrity is enforced at the application level in deviceWorker.js
      )
    `);

    logger.info('Table device_telemetry created successfully');

    // ─────────────────────────────────────────────────────────────────────────
    // TABLE 2: meter_reading
    // Same structure and purpose as device_telemetry but for smart meters
    // Every 5 minutes our pipeline polls 100 meters
    // Each poll attempt writes exactly one row into this table
    // Expected growth: ~100 rows every 5 minutes = ~43,000 rows over 3 days
    // ─────────────────────────────────────────────────────────────────────────
    db.exec(`
      CREATE TABLE IF NOT EXISTS meter_reading (

        -- Unique identifier for each row, auto incremented by SQLite
        id            INTEGER PRIMARY KEY AUTOINCREMENT,

        -- The external_id of the meter this reading belongs to
        -- Stores values like MET-1, MET-2 etc — NOT internal UUIDs
        meter_id      TEXT NOT NULL,

        -- The external_id of the consumer who owns this meter
        -- Stored here for the same reason as in device_telemetry —
        -- avoids JOIN queries and is required by the Trace Energy API
        consumer_id   TEXT NOT NULL,

        -- The intended 5-minute boundary time when this poll was scheduled
        -- Same logic as device_telemetry — all 100 meter rows from the same
        -- poll round share the exact same scheduled_at value
        scheduled_at  TEXT NOT NULL,

        -- The actual real clock time when this specific worker ran
        polled_at     TEXT NOT NULL,

        -- The full response from the Trace Energy API stored as a JSON string
        -- NULL when status is 'missing' or 'error'
        payload       TEXT,

        -- The outcome of this poll attempt
        -- 'success' | 'missing' | 'error' — same logic as device_telemetry
        status        TEXT NOT NULL,

        -- The error message if status is 'error', NULL otherwise
        error_message TEXT

        -- NOTE: No FOREIGN KEY constraint here intentionally
        -- Same reasoning as device_telemetry above —
        -- meter_id stores external_id values like MET-1
        -- not the internal UUID stored in meter.id
      )
    `);

    logger.info('Table meter_reading created successfully');

    // ─────────────────────────────────────────────────────────────────────────
    // INDEXES
    // Indexes speed up read queries by letting SQLite jump directly to
    // relevant rows instead of scanning the entire table row by row
    // Without indexes dashboard queries would slow down significantly
    // as rows accumulate over 2-3 days of continuous polling
    // ─────────────────────────────────────────────────────────────────────────

    // Index 1: device_telemetry — on scheduled_at alone
    // Powers the summary card query which needs to find the most recent
    // poll round using MAX(scheduled_at)
    // Without this index SQLite scans all 83,000 rows to find the latest value
    // With this index it jumps directly to the end of a pre-sorted list
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_device_telemetry_scheduled_at
      ON device_telemetry(scheduled_at)
    `);

    logger.info('Index idx_device_telemetry_scheduled_at created successfully');

    // Index 2: device_telemetry — composite index on device_id + scheduled_at
    // Powers the historical chart query which filters by a specific device
    // AND a specific date at the same time
    // device_id comes first because we always filter by device first
    // then narrow down by date within that device's rows
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_device_telemetry_device_scheduled
      ON device_telemetry(device_id, scheduled_at)
    `);

    logger.info('Index idx_device_telemetry_device_scheduled created successfully');

    // Index 3: meter_reading — on scheduled_at alone
    // Same purpose as Index 1 but for the meter summary card
    // Powers MAX(scheduled_at) lookup for the meter poll round
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_meter_reading_scheduled_at
      ON meter_reading(scheduled_at)
    `);

    logger.info('Index idx_meter_reading_scheduled_at created successfully');

    // Index 4: meter_reading — composite index on meter_id + scheduled_at
    // Same purpose as Index 2 but for meter historical chart queries
    // Powers "give me MET-1's readings for 2026-04-06" efficiently
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_meter_reading_meter_scheduled
      ON meter_reading(meter_id, scheduled_at)
    `);

    logger.info('Index idx_meter_reading_meter_scheduled created successfully');

  });

  // Execute the transaction
  // If any single statement inside fails the entire transaction is rolled back
  // meaning no partial state — either all tables and indexes exist or none do
  try {
    runMigrations();
    logger.info('All migrations completed successfully');
  } catch (err) {
    // If migration fails the pipeline has nowhere to write data
    // There is no point continuing so we exit immediately with a clear message
    logger.fatal({ err: err.message }, 'Migration failed — exiting');
    process.exit(1);
  }
};

module.exports = migrate;