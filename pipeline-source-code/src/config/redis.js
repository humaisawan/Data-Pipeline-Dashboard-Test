const { Redis } = require("ioredis");
const logger = require("./logger");



// BullMQ requires two separate Redis connections
// queueConnection - used by BullMQ Queue to add jobs into Redis
// workerConnection - used by BullMQ Workers to listen and pick up jobs
// Using one connection for both causes errors because the worker connection enters a permanent listening mode blocking it from accepting new jobs.

let queueConnection;
let workerConnection;
const connectRedis = () => {

    //Configuration object shared by both connetions
  const redisConfig = {
    host: process.env.REDIS_HOST || "127.0.0.1",
    port: process.env.REDIS_PORT || 6379,

    // If connection drops, ioredis automatically tries to reconnect
    // This formula controls how long to wait between each retry attempt
    // attempt 1: 50ms, attempt 2: 100ms, attempt 3: 200ms etc up to 2000ms max
    // This is called exponential backoff - prevents hammering Redis during outages
    retryStrategy: (attempt) => {
      const delay = Math.min(attempt * 50, 2000);
      logger.warn({ attempt, delay }, "Redis connection lost, Retrying...");
      return delay;
    },

    // How many times to retry before giving up entirely
    maxRetriesPerRequest: null,
  };

  try {
    //queueConnection will be used by BullMQ Queue to add jobs to Redis
    queueConnection = new Redis(redisConfig);

    //workerConnection will be used by BullMQ Workers to listen for jobs in Redis.
    workerConnection = new Redis(redisConfig);


    // These below event listeners monitor the health of the connections
    // and log meaningful messages so we know what Redis is doing.

    queueConnection.on("connect", () => {
      logger.info("Redis Queue Connection successfull");
    });

    queueConnection.on("error", (err) => {
      logger.error({ error: err.message }, "Redis Queue Connection Failed");
    });

    workerConnection.on("connect", () => {
      logger.info("Redis Worker Connection Successfull");
    });

    workerConnection.on("error", (err) => {
      logger.error({ error: err.message }, "Redis Worker Connection failed");
    });

    return { queueConnection, workerConnection };
  } catch (error) {
    logger.fatal({ error: error.message }, "Redis Connection Failed");
    process.exit(1);
  }
};


// Returns existing connections
// Called by queue.js and workers to get their respective connections.
const getQueueConnection = () => {
  if (!queueConnection) {
    throw new Error("Redis not initiated. Call connectRedis() first");
  }

  return queueConnection;
};

const getWorkerConnection = () => {
  if (!workerConnection) {
    throw new Error("Redis not initiated. Call connectRedis() first");
  }

  return workerConnection;
};

module.exports = { connectRedis, getQueueConnection, getWorkerConnection };
