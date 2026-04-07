// ─────────────────────────────────────────────────────────────────────────────
// meterWorker.js
// BullMQ worker that processes meter reading polling jobs
//
// Every 5 minutes the scheduler adds one job per consumer to the meter queue
// This worker picks up those jobs concurrently and for each one:
//   1. Calls the Trace Energy API for the latest meter reading
//   2. Writes one row to the meter_reading table in SQLite
//
// Follows the exact same pattern as deviceWorker.js with two differences:
//   - Meter jobs only need consumerId (no deviceId) because each
//     consumer has exactly one meter — the API finds it automatically
//   - Writes to meter_reading table instead of device_telemetry
//
// Three possible outcomes per job:
//   success → API returned data    → row written with status='success'
//   missing → API returned null    → row written with status='missing'
//   error   → API call failed      → BullMQ retries up to 3 times
//                                  → after all retries fail row written
//                                    with status='error'
//
// We ALWAYS write a row regardless of outcome
// This ensures the timeseries has no gaps — every 5-minute slot
// has a row even if that row says data was unavailable
// ─────────────────────────────────────────────────────────────────────────────

const { Worker } = require('bullmq');
const { getDb } = require('../config/db');
const { getWorkerConnection } = require('../config/redis');
const { getLatestMeterReading } = require('../api/traceEnergyClient');
const { METER_QUEUE_NAME } = require('../jobs/queue');
const logger = require('../config/logger');

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — writeMeterReadingRow(data)
// Writes one row to the meter_reading table
// Called after every API call regardless of outcome
//
// Uses a prepared statement for performance — same reasoning as deviceWorker
// The SQL is compiled once and reused for every INSERT
// ─────────────────────────────────────────────────────────────────────────────
const writeMeterReadingRow = (data) => {
  const db = getDb();

  // Parameterised query — never string concatenation
  // Parameters match exactly the meter_reading table schema
  // defined in db/migrate.js
  const stmt = db.prepare(`
    INSERT INTO meter_reading
      (meter_id, consumer_id, scheduled_at, polled_at, payload, status, error_message)
    VALUES
      (?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    data.meterId,
    data.consumerId,
    data.scheduledAt,
    data.polledAt,
    data.payload,
    data.status,
    data.errorMessage
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — getMeterIdForConsumer(consumerId)
// Looks up the meter external_id for a given consumer from SQLite
//
// Why do we need this?
// The meter_reading table has a meter_id column but the scheduler
// only stores consumerId in the job data because that is all the
// Trace Energy API needs to fetch the latest meter reading
// After we get the response we need the meter_id to write the row
//
// We look it up once per job using the consumer → property → meter chain
// The result is the meter external_id e.g. 'MET-1'
// ─────────────────────────────────────────────────────────────────────────────
const getMeterIdForConsumer = (consumerId) => {
  const db = getDb();

  // JOIN through property to find the meter belonging to this consumer
  // Uses REPLACE() to handle the UUID hyphen inconsistency in the DB
  // Returns the meter external_id e.g. 'MET-1'
  const result = db.prepare(`
    SELECT meter.external_id AS meter_external_id
    FROM meter
    JOIN property
      ON meter.property_id = REPLACE(property.id, '-', '')
    JOIN consumer
      ON REPLACE(property.consumer_id, '-', '') = REPLACE(consumer.id, '-', '')
    WHERE consumer.external_id = ?
    LIMIT 1
  `).get(consumerId);

  // If no meter found something is wrong with the data — log and return null
  if (!result) {
    logger.warn(
      { consumerId },
      'No meter found for consumer in database'
    );
    return null;
  }

  return result.meter_external_id;
};

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — processMeterJob(job)
// The core processing function called by BullMQ for each job
// Receives the job object which contains job.data with consumerId
// and scheduledAt set by the scheduler
// ─────────────────────────────────────────────────────────────────────────────
const processMeterJob = async (job) => {
  const { consumerId, scheduledAt } = job.data;

  // Record actual execution time for lag monitoring
  const polledAt = new Date().toISOString();

  logger.info(
    {
      jobId: job.id,
      consumerId,
      scheduledAt,
      attemptNumber: job.attemptsMade + 1,
    },
    'Processing meter reading job'
  );

  // Look up the meter_id for this consumer
  // Needed to write the correct meter_id into the meter_reading row
  const meterId = getMeterIdForConsumer(consumerId);

  // If meter lookup fails write an error row and stop
  // This is a data integrity issue not an API issue so no retry needed
  if (!meterId) {
    writeMeterReadingRow({
      meterId: 'UNKNOWN',
      consumerId,
      scheduledAt,
      polledAt,
      payload: null,
      status: 'error',
      errorMessage: `No meter found in database for consumer ${consumerId}`,
    });
    return;
  }

  try {
    // Call the Trace Energy API for this consumer's latest meter reading
    // consumerId is all the API needs — no meterId required in the URL
    // Returns the data object on success
    // Returns null if API responded with 404 (no reading available)
    // Throws on network errors or non-404 API errors
    const meterData = await getLatestMeterReading(consumerId);

    if (meterData !== null) {
      // ── SUCCESS ─────────────────────────────────────────────────────────────
      // API returned a valid meter reading
      writeMeterReadingRow({
        meterId,
        consumerId,
        scheduledAt,
        polledAt,
        payload: JSON.stringify(meterData),
        status: 'success',
        errorMessage: null,
      });

      logger.info(
        { jobId: job.id, consumerId, meterId, scheduledAt },
        'Meter reading job completed successfully'
      );
    } else {
      // ── MISSING ─────────────────────────────────────────────────────────────
      // API responded but had no reading available right now
      // Still write a row so the timeseries has no gaps
      writeMeterReadingRow({
        meterId,
        consumerId,
        scheduledAt,
        polledAt,
        payload: null,
        status: 'missing',
        errorMessage: null,
      });

      logger.warn(
        { jobId: job.id, consumerId, meterId, scheduledAt },
        'Meter reading missing — no data available from API'
      );
    }

  } catch (err) {
    // ── ERROR ────────────────────────────────────────────────────────────────
    // API call failed — check if this is the last attempt
    const isLastAttempt = job.attemptsMade + 1 >= job.opts.attempts;

    if (isLastAttempt) {
      // All retries exhausted — write error row to preserve timeseries integrity
      writeMeterReadingRow({
        meterId,
        consumerId,
        scheduledAt,
        polledAt,
        payload: null,
        status: 'error',
        errorMessage: err.message,
      });

      logger.error(
        {
          jobId: job.id,
          consumerId,
          meterId,
          scheduledAt,
          err: err.message,
          attempts: job.opts.attempts,
        },
        'Meter reading job failed after all retries — error row written'
      );
    } else {
      // More retries remaining — do not write a row yet
      // BullMQ will retry and we may still get a success
      logger.warn(
        {
          jobId: job.id,
          consumerId,
          meterId,
          scheduledAt,
          err: err.message,
          attemptNumber: job.attemptsMade + 1,
          attemptsRemaining: job.opts.attempts - job.attemptsMade - 1,
        },
        'Meter reading job failed — will retry'
      );

      // Rethrow so BullMQ triggers the retry with exponential backoff
      throw err;
    }
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// startMeterWorker()
// Creates and starts the BullMQ Worker instance for meter reading jobs
// Called once in server.js during startup
// ─────────────────────────────────────────────────────────────────────────────
const startMeterWorker = () => {
  const concurrency = parseInt(process.env.POLL_CONCURRENCY) || 10;

  const worker = new Worker(
    METER_QUEUE_NAME,
    processMeterJob,
    {
      connection: getWorkerConnection(),
      concurrency,
    }
  );

  // Worker is ready and listening for jobs
  worker.on('ready', () => {
    logger.info(
      { queue: METER_QUEUE_NAME, concurrency },
      'Meter worker ready and listening for jobs'
    );
  });

  // Job permanently failed after all retries
  worker.on('failed', (job, err) => {
    logger.error(
      {
        jobId: job?.id,
        consumerId: job?.data?.consumerId,
        err: err.message,
      },
      'Meter reading job permanently failed'
    );
  });

  // Worker level error — Redis connection issue
  worker.on('error', (err) => {
    logger.error(
      { err: err.message, queue: METER_QUEUE_NAME },
      'Meter worker error'
    );
  });

  logger.info(
    { queue: METER_QUEUE_NAME, concurrency },
    'Meter worker started'
  );

  return worker;
};

module.exports = { startMeterWorker };