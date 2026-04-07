// ─────────────────────────────────────────────────────────────────────────────
// queue.js
// Defines and exports all BullMQ Queue instances used by the pipeline
//
// We have three separate queues:
//   DEVICE_QUEUE     → holds device telemetry polling jobs
//   METER_QUEUE      → holds meter reading polling jobs
//   SCHEDULER_QUEUE  → holds scheduler trigger jobs only
//
// Keeping them completely separate means:
//   - Scheduler worker never competes with device/meter workers for jobs
//   - A failure storm in one queue never affects the others
//   - Each queue can be monitored independently
//
// This file only DEFINES the queues
// Adding jobs to queues     → scheduler.js
// Processing device jobs    → deviceWorker.js
// Processing meter jobs     → meterWorker.js
// Processing trigger jobs   → scheduler.js internal worker
// ─────────────────────────────────────────────────────────────────────────────

const { Queue } = require('bullmq');
const { getQueueConnection } = require('../config/redis');
const logger = require('../config/logger');

// Queue name constants — exported and imported by workers and scheduler
// Having them as constants prevents typos causing jobs to be added
// to a different queue than the worker is watching
// e.g. 'device-telemetry' vs 'device_telemetry' would silently break
// the pipeline — jobs added but never processed
const DEVICE_QUEUE_NAME = 'device-telemetry';
const METER_QUEUE_NAME = 'meter-reading';
const SCHEDULER_QUEUE_NAME = 'pipeline-scheduler';

// ─────────────────────────────────────────────────────────────────────────────
// Default job options applied to every device and meter job
//
// attempts: 3
//   Total attempts including the first — 1 initial + 2 retries
//   If all 3 fail the job moves to failed state in Redis
//
// backoff: exponential with 5000ms base delay
//   Attempt 1 fails → wait 5s   → attempt 2
//   Attempt 2 fails → wait 25s  → attempt 3
//   Attempt 3 fails → job permanently failed
//   Exponential backoff prevents hammering Trace Energy API during outages
//
// removeOnComplete: { count: 100 }
//   Keep only last 100 completed jobs per queue in Redis
//   Without cleanup over 3 days × 12 polls/hour × 193 devices = ~83,000
//   completed device jobs would accumulate in Redis exhausting memory
//
// removeOnFail: { count: 500 }
//   Keep last 500 failed jobs for debugging
//   More than completed because failed jobs need inspection
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 5000,
  },
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 500 },
};

// Module-level queue instances — created once and reused everywhere
// Singleton pattern prevents opening a new Redis connection per job
// Same pattern used for SQLite and Redis connections
let deviceQueue;
let meterQueue;

// ─────────────────────────────────────────────────────────────────────────────
// initQueues()
// Creates all queue instances using the Redis queue connection
// Must be called after connectRedis() in server.js
// Must be called before workers and scheduler start
//
// The Queue constructor takes:
//   name              → identifies the queue in Redis
//                       must match exactly what workers watch
//   connection        → ioredis publisher connection
//   defaultJobOptions → applied to every job unless overridden
// ─────────────────────────────────────────────────────────────────────────────
const initQueues = () => {
  // getQueueConnection() returns the dedicated publisher Redis connection
  // This connection is only used for adding jobs — never blocked by listening
  const connection = getQueueConnection();

  deviceQueue = new Queue(DEVICE_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });

  meterQueue = new Queue(METER_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });

  // Queue level error listeners — these catch Redis connection issues
  // not job level errors (job errors are handled inside workers)
  // Without these listeners queue errors would be unhandled rejections
  // which would crash the entire Node process
  deviceQueue.on('error', (err) => {
    logger.error(
      { err: err.message, queue: DEVICE_QUEUE_NAME },
      'Device queue error'
    );
  });

  meterQueue.on('error', (err) => {
    logger.error(
      { err: err.message, queue: METER_QUEUE_NAME },
      'Meter queue error'
    );
  });

  logger.info(
    {
      deviceQueue: DEVICE_QUEUE_NAME,
      meterQueue: METER_QUEUE_NAME,
      schedulerQueue: SCHEDULER_QUEUE_NAME,
    },
    'BullMQ queues initialised successfully'
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// getDeviceQueue()
// Returns the device telemetry queue instance
// Called by scheduler.js when adding device jobs
// Throws clearly if initQueues() was not called first
// ─────────────────────────────────────────────────────────────────────────────
const getDeviceQueue = () => {
  if (!deviceQueue) {
    throw new Error(
      'Device queue not initialised. Call initQueues() first in server.js'
    );
  }
  return deviceQueue;
};

// ─────────────────────────────────────────────────────────────────────────────
// getMeterQueue()
// Returns the meter reading queue instance
// Called by scheduler.js when adding meter jobs
// Throws clearly if initQueues() was not called first
// ─────────────────────────────────────────────────────────────────────────────
const getMeterQueue = () => {
  if (!meterQueue) {
    throw new Error(
      'Meter queue not initialised. Call initQueues() first in server.js'
    );
  }
  return meterQueue;
};

module.exports = {
  DEVICE_QUEUE_NAME,
  METER_QUEUE_NAME,
  SCHEDULER_QUEUE_NAME,
  DEFAULT_JOB_OPTIONS,
  initQueues,
  getDeviceQueue,
  getMeterQueue,
};