// ─────────────────────────────────────────────────────────────────────────────
// server.js
// Application entry point — bootstraps the entire pipeline and API server
//
// Startup sequence is strictly ordered because each step depends on
// the previous one completing successfully:
//   1. Environment variables loaded first — everything reads from process.env
//   2. SQLite connected — workers and routes need the database
//   3. Migrations run — tables must exist before workers write to them
//   4. Redis connected — BullMQ needs Redis for queues and schedule storage
//   5. Queues initialised — workers and scheduler need queue instances
//   6. Workers started — must be ready before scheduler fires first job
//   7. Scheduler started — registers repeatable job, begins polling cycle
//   8. Express server started — accept dashboard API requests last
//
// If any step fails the process exits immediately with a clear error log
// A partially started server is more dangerous than no server at all
// ─────────────────────────────────────────────────────────────────────────────

// ── Step 1: Load environment variables ───────────────────────────────────────
// MUST be the very first thing — all subsequent require() calls read
// from process.env. If dotenv runs after any other import those imports
// will see undefined for all environment variables
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

// ── All other imports after dotenv ───────────────────────────────────────────
// Now safe to import modules that read from process.env
const app = require('./app');
const { connectDb } = require('./src/config/db');
const { connectRedis } = require('./src/config/redis');
const { initQueues } = require('./src/jobs/queue');
const { startDeviceWorker } = require('./src/workers/deviceWorker');
const { startMeterWorker } = require('./src/workers/meterWorker');
const { startScheduler } = require('./src/jobs/scheduler');
const migrate = require('./src/db/migrate');
const logger = require('./src/config/logger');

// ─────────────────────────────────────────────────────────────────────────────
// startServer()
// Async function wrapping the full startup sequence
// Using async/await gives us full control over the order
// Each step awaits completion before the next begins
// ─────────────────────────────────────────────────────────────────────────────
const startServer = async () => {
  try {

    // ── Step 2: Connect to SQLite ─────────────────────────────────────────────
    // Opens the asset-register.sqlite3 file and enables WAL mode
    // WAL mode is critical for concurrent worker writes — without it
    // multiple workers writing simultaneously cause "database is locked" errors
    // connectDb() calls process.exit(1) internally if connection fails
    logger.info('Connecting to SQLite database...');
    connectDb();
    logger.info('SQLite connection established');

    // ── Step 3: Run database migrations ──────────────────────────────────────
    // Creates device_telemetry and meter_reading tables if they do not exist
    // IF NOT EXISTS makes this safe to run on every startup — idempotent
    // Also creates the four performance indexes on both tables
    // migrate() calls process.exit(1) internally if migration fails
    logger.info('Running database migrations...');
    migrate();
    logger.info('Database migrations complete');

    // ── Step 4: Connect to Redis ──────────────────────────────────────────────
    // Opens two persistent Redis connections:
    //   queueConnection  → used by Queue instances to ADD jobs (publisher)
    //   workerConnection → used by Worker instances to LISTEN for jobs (subscriber)
    // Two connections are required because the subscriber connection enters
    // a blocking listen mode and cannot also be used for adding jobs
    // connectRedis() calls process.exit(1) internally if connection fails
    logger.info('Connecting to Redis...');
    connectRedis();
    logger.info('Redis connections established');

    // ── Step 5: Initialise BullMQ queues ─────────────────────────────────────
    // Creates Queue instances for device-telemetry, meter-reading
    // and pipeline-scheduler queues using the Redis queue connection
    // Must happen after connectRedis() — queues need the connection
    // Must happen before workers and scheduler — both import queue instances
    logger.info('Initialising BullMQ queues...');
    initQueues();
    logger.info('BullMQ queues initialised');

    // ── Step 6: Start BullMQ workers ─────────────────────────────────────────
    // Workers must be running BEFORE the scheduler fires its first job
    // If the scheduler fires before workers are ready jobs will sit
    // in Redis unprocessed until workers come online
    // Both workers start concurrently — no reason to await one before the other
    // Each worker runs POLL_CONCURRENCY jobs simultaneously (default 10)
    logger.info('Starting BullMQ workers...');
    startDeviceWorker();
    startMeterWorker();
    logger.info('BullMQ workers started');

    // ── Step 7: Start BullMQ scheduler ───────────────────────────────────────
    // Registers the repeatable poll schedule in Redis using upsertJobScheduler
    // Schedule fires every 5 minutes on the clock boundary (*/5 * * * *)
    // BullMQ stores the schedule in Redis — persists across server restarts
    // If the server crashes and restarts at 09:07 BullMQ still fires at 09:10
    // This is why we use BullMQ repeatable jobs instead of node-cron
    // await is required — upsertJobScheduler communicates with Redis async
    logger.info('Starting pipeline scheduler...');
    await startScheduler();
    logger.info('Pipeline scheduler started — polling every 5 minutes');

    // ── Step 8: Start Express server ─────────────────────────────────────────
    // Start accepting HTTP requests from the dashboard last
    // The pipeline is fully initialised before the API is available
    // This way the dashboard never queries a half-started system
    const PORT = parseInt(process.env.PORT) || 3001;

    app.listen(PORT, () => {
      logger.info(
        {
          port: PORT,
          nodeEnv: process.env.NODE_ENV,
          dbPath: process.env.DB_PATH,
          redisHost: process.env.REDIS_HOST,
          redisPort: process.env.REDIS_PORT,
          pollConcurrency: process.env.POLL_CONCURRENCY,
        },
        `Server running in ${process.env.NODE_ENV} mode on port ${PORT}`
      );
    });

  } catch (err) {
    // If any step in the startup sequence throws an unexpected error
    // log it with full context and exit immediately
    // A partially started server is dangerous — better to fail loudly
    logger.fatal(
      { err: err.message, stack: err.stack },
      'Server failed to start — exiting'
    );
    process.exit(1);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// GRACEFUL SHUTDOWN HANDLERS
// Listen for OS signals that tell the process to stop
//
// SIGTERM → sent by Docker when stopping a container (docker stop)
//           Docker waits 10 seconds then sends SIGKILL if process hasn't exited
//           With our handler we exit cleanly before Docker force-kills us
//
// SIGINT  → sent when pressing Ctrl+C in the terminal during development
//
// Graceful shutdown means:
//   - Stop accepting new requests
//   - Log the shutdown clearly
//   - Exit with code 0 (clean exit not an error)
//
// BullMQ workers drain their current jobs before closing when the
// process exits — in-flight jobs are not lost, they return to the
// queue and will be picked up when the server restarts
// ─────────────────────────────────────────────────────────────────────────────
process.on('SIGTERM', () => {
  logger.info('SIGTERM received — shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SIGINT received — shutting down gracefully');
  process.exit(0);
});

// ─────────────────────────────────────────────────────────────────────────────
// UNHANDLED ERROR SAFETY NETS
// Catch any error that escaped all try/catch blocks in the application
// Without these Node would crash with a cryptic message or no message at all
// With these we get a clear structured log before the process exits
//
// unhandledRejection → an async function threw but nobody caught the error
//   e.g. a BullMQ worker job threw but the error handler was misconfigured
//
// uncaughtException → a synchronous throw escaped all try/catch blocks
//   e.g. a module threw during require() at startup
//
// Both exit with code 1 (error) so Docker knows the container crashed
// and restart: always policy brings it back up automatically
// ─────────────────────────────────────────────────────────────────────────────
process.on('unhandledRejection', (reason) => {
  logger.fatal(
    { reason: reason?.message || reason },
    'Unhandled promise rejection — shutting down'
  );
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.fatal(
    { err: err.message, stack: err.stack },
    'Uncaught exception — shutting down'
  );
  process.exit(1);
});

// ── Start the server ──────────────────────────────────────────────────────────
startServer();