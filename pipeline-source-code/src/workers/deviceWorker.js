// ─────────────────────────────────────────────────────────────────────────────
// deviceWorker.js
// BullMQ worker that processes device telemetry polling jobs
//
// Every 5 minutes the scheduler adds one job per device to the device queue
// This worker picks up those jobs concurrently and for each one:
//   1. Calls the Trace Energy API for the latest device telemetry
//   2. Writes one row to the device_telemetry table in SQLite
//
// The worker processes POLL_CONCURRENCY jobs simultaneously
// meaning multiple API calls happen in parallel — not one at a time
//
// Three possible outcomes per job:
//   success → API returned data    → row written with status='success'
//   missing → API returned null    → row written with status='missing'
//   error   → API call failed      → BullMQ retries up to 3 times
//                                  → after all retries fail, row written
//                                    with status='error'
//
// We ALWAYS write a row regardless of outcome
// This ensures the timeseries has no gaps — every 5-minute slot
// has a row even if that row says data was unavailable
// ─────────────────────────────────────────────────────────────────────────────

const { Worker } = require('bullmq');
const { getDb } = require('../config/db');
const { getWorkerConnection } = require('../config/redis');
const { getLatestDeviceTelemetry } = require('../api/traceEnergyClient');
const { DEVICE_QUEUE_NAME } = require('../jobs/queue');
const logger = require('../config/logger');

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — writeDeviceTelemetryRow(data)
// Writes one row to the device_telemetry table
// Called after every API call regardless of outcome
//
// Uses a prepared statement for performance — better-sqlite3 compiles
// the SQL once and reuses it for every INSERT which is faster than
// preparing the statement fresh on every job
//
// Parameters match exactly the device_telemetry table schema
// defined in db/migrate.js
// ─────────────────────────────────────────────────────────────────────────────
const writeDeviceTelemetryRow = (data) => {
  const db = getDb();

  // Prepare the INSERT statement
  // Using parameterised query with ? placeholders — never string concatenation
  // This prevents SQL injection even though data comes from our own API
  const stmt = db.prepare(`
    INSERT INTO device_telemetry
      (device_id, consumer_id, scheduled_at, polled_at, payload, status, error_message)
    VALUES
      (?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    data.deviceId,
    data.consumerId,
    data.scheduledAt,       // intended poll boundary e.g. 09:05:00
    data.polledAt,          // actual execution time e.g. 09:05:03
    data.payload,           // JSON string or null
    data.status,            // 'success' | 'missing' | 'error'
    data.errorMessage       // null unless status='error'
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — processDeviceJob(job)
// The core processing function called by BullMQ for each job
// Receives the job object which contains job.data with consumerId,
// deviceId and scheduledAt set by the scheduler
//
// This function must either:
//   - Complete successfully (BullMQ marks job as completed)
//   - Throw an error (BullMQ retries the job up to attempts limit)
// ─────────────────────────────────────────────────────────────────────────────
const processDeviceJob = async (job) => {
  const { consumerId, deviceId, scheduledAt } = job.data;

  // Record the actual time this worker ran
  // Different from scheduledAt which is the intended boundary time
  // Used to monitor pipeline lag — how long after the boundary
  // did this specific job actually execute
  const polledAt = new Date().toISOString();

  logger.info(
    {
      jobId: job.id,
      consumerId,
      deviceId,
      scheduledAt,
      attemptNumber: job.attemptsMade + 1,
    },
    'Processing device telemetry job'
  );

  try {
    // Call the Trace Energy API for this device's latest telemetry
    // Returns the data object on success
    // Returns null if API responded with 404 (no data available)
    // Throws on network errors or non-404 API errors
    const telemetryData = await getLatestDeviceTelemetry(consumerId, deviceId);

    if (telemetryData !== null) {
      // ── SUCCESS ─────────────────────────────────────────────────────────────
      // API returned valid telemetry data
      // Store the full response as a JSON string for complete data preservation
      // This allows future analysis of any field in the response
      writeDeviceTelemetryRow({
        deviceId,
        consumerId,
        scheduledAt,
        polledAt,
        payload: JSON.stringify(telemetryData),
        status: 'success',
        errorMessage: null,
      });

      logger.info(
        { jobId: job.id, consumerId, deviceId, scheduledAt },
        'Device telemetry job completed successfully'
      );
    } else {
      // ── MISSING ─────────────────────────────────────────────────────────────
      // API responded but had no data available for this device
      // This is NOT an error — it is legitimate missing data
      // We still write a row so the timeseries has no gaps
      // The dashboard summary card counts this as NOT successful
      writeDeviceTelemetryRow({
        deviceId,
        consumerId,
        scheduledAt,
        polledAt,
        payload: null,
        status: 'missing',
        errorMessage: null,
      });

      logger.warn(
        { jobId: job.id, consumerId, deviceId, scheduledAt },
        'Device telemetry missing — no data available from API'
      );
    }

  } catch (err) {
    // ── ERROR ────────────────────────────────────────────────────────────────
    // The API call itself failed — network error, timeout, 500 etc
    //
    // Check if this is the LAST attempt
    // job.attemptsMade is zero-indexed — on attempt 1 it equals 0
    // on attempt 3 (the last) it equals 2
    // opts.attempts is the total attempts configured (3)
    const isLastAttempt = job.attemptsMade + 1 >= job.opts.attempts;

    if (isLastAttempt) {
      // All retries exhausted — write an error row so the timeseries
      // has a record for this slot showing what went wrong
      // Without this the slot would be completely missing from the DB
      writeDeviceTelemetryRow({
        deviceId,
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
          deviceId,
          scheduledAt,
          err: err.message,
          attempts: job.opts.attempts,
        },
        'Device telemetry job failed after all retries — error row written'
      );
    } else {
      // More retries remaining — do NOT write a row yet
      // BullMQ will retry the job and we may still get a success
      // Only log a warning so we know a retry is happening
      logger.warn(
        {
          jobId: job.id,
          consumerId,
          deviceId,
          scheduledAt,
          err: err.message,
          attemptNumber: job.attemptsMade + 1,
          attemptsRemaining: job.opts.attempts - job.attemptsMade - 1,
        },
        'Device telemetry job failed — will retry'
      );

      // Rethrow the error so BullMQ knows the job failed
      // and triggers the retry with exponential backoff
      throw err;
    }
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// startDeviceWorker()
// Creates and starts the BullMQ Worker instance
// Called once in server.js during startup
//
// The Worker constructor takes:
//   queueName   → must match DEVICE_QUEUE_NAME exactly
//   processor   → the function called for each job (processDeviceJob)
//   options     → concurrency and Redis connection
//
// concurrency: POLL_CONCURRENCY from .env (default 10)
//   This is how many jobs the worker processes simultaneously
//   With concurrency=10 the worker picks up 10 jobs at once
//   makes 10 API calls concurrently via Node's event loop
//   and writes 10 rows to SQLite as responses come back
//
// connection: workerConnection from Redis config
//   This is the SUBSCRIBER connection dedicated to listening for jobs
//   It stays permanently connected to Redis watching for new jobs
//   Separate from the publisher connection used by the queue
// ─────────────────────────────────────────────────────────────────────────────
const startDeviceWorker = () => {
  const concurrency = parseInt(process.env.POLL_CONCURRENCY) || 10;

  const worker = new Worker(
    DEVICE_QUEUE_NAME,
    processDeviceJob,
    {
      connection: getWorkerConnection(),
      concurrency,
    }
  );

  // ── Worker event listeners ─────────────────────────────────────────────────
  // These monitor the health of the worker itself — not individual jobs
  // Individual job outcomes are logged inside processDeviceJob above

  // Worker is ready and listening for jobs
  worker.on('ready', () => {
    logger.info(
      { queue: DEVICE_QUEUE_NAME, concurrency },
      'Device worker ready and listening for jobs'
    );
  });

  // A job failed and all retries are exhausted
  // At this point processDeviceJob has already written an error row
  // This event is for monitoring — alerts us to persistent failures
  worker.on('failed', (job, err) => {
    logger.error(
      {
        jobId: job?.id,
        deviceId: job?.data?.deviceId,
        consumerId: job?.data?.consumerId,
        err: err.message,
      },
      'Device telemetry job permanently failed'
    );
  });

  // Worker level error — Redis connection issue or BullMQ internal error
  // Different from job errors — this affects the worker's ability to
  // receive and process any jobs at all
  worker.on('error', (err) => {
    logger.error(
      { err: err.message, queue: DEVICE_QUEUE_NAME },
      'Device worker error'
    );
  });

  logger.info(
    { queue: DEVICE_QUEUE_NAME, concurrency },
    'Device worker started'
  );

  return worker;
};

module.exports = { startDeviceWorker };