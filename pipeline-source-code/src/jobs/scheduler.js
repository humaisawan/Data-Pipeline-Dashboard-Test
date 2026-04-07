// ─────────────────────────────────────────────────────────────────────────────
// scheduler.js
// Registers the BullMQ repeatable job that drives the entire pipeline
//
// Uses a dedicated SCHEDULER_QUEUE completely separate from device
// and meter queues — this prevents the scheduler worker competing
// with device/meter workers for jobs on the same queue
//
// Every 5 minutes on the clock boundary:
//   1. BullMQ fires the repeatable trigger job on SCHEDULER_QUEUE
//   2. Scheduler worker picks up the trigger job and calls runPollRound()
//   3. runPollRound reads all consumers and devices from SQLite
//   4. Adds one device telemetry job per device to DEVICE_QUEUE
//   5. Adds one meter reading job per consumer to METER_QUEUE
//   6. Device and meter workers pick up and process their jobs
//
// Why BullMQ repeatable jobs instead of node-cron:
//   node-cron stores the schedule in memory — lost on server restart
//   BullMQ stores the schedule in Redis — survives restarts automatically
//   If the server crashes and restarts at 09:07 BullMQ still fires
//   at 09:10 exactly as scheduled — no missed polls
// ─────────────────────────────────────────────────────────────────────────────

const { Queue, Worker } = require('bullmq');
const { getDb } = require('../config/db');
const { getQueueConnection, getWorkerConnection } = require('../config/redis');
const {
  getDeviceQueue,
  getMeterQueue,
  SCHEDULER_QUEUE_NAME,
} = require('./queue');
const { getScheduledTime } = require('../utils/timeUtils');
const logger = require('../config/logger');

// Cron expression — every 5 minutes on the clock boundary
// */5 * * * * means: every 5th minute of every hour of every day
// Fires at: :00, :05, :10, :15, :20, :25, :30, :35, :40, :45, :50, :55
const POLL_CRON = '*/5 * * * *';

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — getConsumersWithDevices()
// Reads all active consumers and their devices from SQLite
// Called fresh on every poll round — never cached
//
// Why not cache this?
// Reading fresh every round ensures we never miss a newly added
// consumer or device — the system picks them up automatically
// on the next poll round without any restart required
//
// Prepares the device statement ONCE outside the consumer loop
// SQL is compiled once by better-sqlite3 then executed 100 times
// Far more efficient than preparing a new statement per consumer
// ─────────────────────────────────────────────────────────────────────────────
const getConsumersWithDevices = () => {
  const db = getDb();

  // Fetch all active consumers using external_id
  // external_id values like CON-1, CON-2 are what the API understands
  // is_active = 1 skips any deactivated consumers
  const consumers = db.prepare(`
    SELECT external_id AS consumer_id
    FROM consumer
    WHERE is_active = 1
    ORDER BY external_id ASC
  `).all();

  // Prepare device lookup statement once outside the loop
  // REPLACE() handles UUID hyphen inconsistency in the database:
  // device.property_id stores UUIDs without hyphens
  // property.id stores UUIDs with hyphens
  // REPLACE strips hyphens from both sides so the JOIN works correctly
  const deviceStmt = db.prepare(`
    SELECT device.external_id AS device_id
    FROM device
    JOIN property
      ON device.property_id = REPLACE(property.id, '-', '')
    JOIN consumer
      ON REPLACE(property.consumer_id, '-', '') = REPLACE(consumer.id, '-', '')
    WHERE consumer.external_id = ?
  `);

  // Build complete structure — each consumer with their device list
  // This is the data structure runPollRound iterates over
  return consumers.map((consumer) => ({
    consumerId: consumer.consumer_id,
    devices: deviceStmt.all(consumer.consumer_id),
  }));
};

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — runPollRound()
// The function called every 5 minutes when the scheduler fires
// Reads all consumers and devices then populates both queues with jobs
//
// Uses Promise.all to add all jobs concurrently
// All 293 jobs hit Redis simultaneously rather than sequentially
// Workers can start processing immediately while remaining jobs
// are still being added to the queues
//
// All jobs in the same round share the same scheduledAt value
// This is critical for the summary card query:
// WHERE scheduled_at = (SELECT MAX(scheduled_at) FROM device_telemetry)
// Groups all rows from the same round together correctly
// ─────────────────────────────────────────────────────────────────────────────
const runPollRound = async () => {
  // Get the intended poll boundary time for this round
  // getScheduledTime() rounds DOWN to nearest 5-minute boundary
  // e.g. called at 09:05:03 → returns '2026-04-06T09:05:00.000Z'
  // All 293 jobs get this same scheduledAt value
  const scheduledAt = getScheduledTime();

  logger.info(
    { scheduledAt },
    'Poll round started — reading consumers and devices from database'
  );

  // Read fresh from database on every round
  const consumersWithDevices = getConsumersWithDevices();

  const deviceQueue = getDeviceQueue();
  const meterQueue = getMeterQueue();

  // Track job counts for logging
  let deviceJobCount = 0;
  let meterJobCount = 0;

  // Add all jobs concurrently — one Promise per consumer
  // All consumers processed in parallel not sequentially
  const jobPromises = consumersWithDevices.map(async (consumer) => {
    const { consumerId, devices } = consumer;

    // One device job per device — all added concurrently
    const devicePromises = devices.map((device) => {
      deviceJobCount++;
      return deviceQueue.add(
        // Job name — human readable, useful in Redis monitoring tools
        // Includes consumerId and deviceId for easy identification
        `poll-device-${consumerId}-${device.device_id}`,
        // Job data — received by processDeviceJob in deviceWorker.js
        {
          consumerId,
          deviceId: device.device_id,
          scheduledAt,
        }
      );
    });

    // One meter job per consumer
    // consumerId is all the API needs — no meterId in the URL
    meterJobCount++;
    const meterPromise = meterQueue.add(
      `poll-meter-${consumerId}`,
      // Job data — received by processMeterJob in meterWorker.js
      {
        consumerId,
        scheduledAt,
      }
    );

    // Wait for all jobs for this consumer to be committed to Redis
    await Promise.all([...devicePromises, meterPromise]);
  });

  // Wait for all consumers to have their jobs added
  await Promise.all(jobPromises);

  logger.info(
    {
      scheduledAt,
      deviceJobCount,
      meterJobCount,
      totalJobs: deviceJobCount + meterJobCount,
      consumerCount: consumersWithDevices.length,
    },
    'Poll round complete — all jobs added to queues'
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// startScheduler()
// Registers the repeatable poll schedule in Redis
// Creates the scheduler worker that watches ONLY the scheduler queue
// Called once during server startup after initQueues()
//
// upsertJobScheduler safely creates or updates the schedule in Redis
// Calling it on every startup never creates duplicate schedules
// If the schedule already exists in Redis it simply updates it
//
// The scheduler worker uses concurrency: 1
// Only one poll round runs at a time — we never want two rounds
// overlapping and writing duplicate rows for the same slot
// ─────────────────────────────────────────────────────────────────────────────
const startScheduler = async () => {
  const queueConnection = getQueueConnection();
  const workerConnection = getWorkerConnection();

  // Create the dedicated scheduler queue
  // This queue only ever holds trigger jobs that fire runPollRound
  // It is completely separate from device and meter queues
  const schedulerQueue = new Queue(SCHEDULER_QUEUE_NAME, {
    connection: queueConnection,
    defaultJobOptions: {
      // Scheduler trigger jobs are ephemeral
      // Remove immediately after completion — we only care about
      // the device and meter jobs they spawn not the triggers themselves
      removeOnComplete: true,
      removeOnFail: { count: 10 },
    },
  });

  schedulerQueue.on('error', (err) => {
    logger.error(
      { err: err.message, queue: SCHEDULER_QUEUE_NAME },
      'Scheduler queue error'
    );
  });

  // Register the repeatable schedule in Redis
  // upsertJobScheduler creates the schedule if it does not exist
  // or updates it if already registered — safe on every startup
  await schedulerQueue.upsertJobScheduler(
    // Unique schedule ID in Redis
    // Changing this creates a duplicate schedule — do not change
    'pipeline-poll-scheduler',
    // When to fire — cron expression
    { pattern: POLL_CRON },
    // The trigger job created each time the cron fires
    {
      name: 'trigger-poll-round',
      data: {},
    }
  );

  // Create the scheduler worker that watches ONLY the scheduler queue
  // When a trigger job arrives this worker calls runPollRound()
  // which populates the device and meter queues
  //
  // concurrency: 1 — critical
  // Only one poll round at a time — prevents two rounds overlapping
  // and writing duplicate rows for the same scheduled_at slot
  const schedulerWorker = new Worker(
    SCHEDULER_QUEUE_NAME,
    async (job) => {
      if (job.name === 'trigger-poll-round') {
        await runPollRound();
      }
    },
    {
      connection: workerConnection,
      concurrency: 1,
    }
  );

  schedulerWorker.on('ready', () => {
    logger.info(
      { cron: POLL_CRON, queue: SCHEDULER_QUEUE_NAME },
      'Scheduler worker ready — waiting for next 5-minute boundary'
    );
  });

  schedulerWorker.on('failed', (job, err) => {
    logger.error(
      {
        jobId: job?.id,
        err: err.message,
      },
      'Scheduler poll round failed'
    );
  });

  schedulerWorker.on('error', (err) => {
    logger.error(
      { err: err.message, queue: SCHEDULER_QUEUE_NAME },
      'Scheduler worker error'
    );
  });

  logger.info(
    {
      cron: POLL_CRON,
      schedulerQueue: SCHEDULER_QUEUE_NAME,
      schedulerId: 'pipeline-poll-scheduler',
    },
    'Pipeline scheduler started successfully — polling every 5 minutes'
  );
};

module.exports = { startScheduler };