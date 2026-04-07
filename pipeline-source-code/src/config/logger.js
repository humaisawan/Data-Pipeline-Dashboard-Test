const pino = require('pino')


// Pino is a high performance structured logger
// It outputs JSON in production which can be ingested by log management tools
// In development we use pino-pretty for human readable output
// LOG_LEVEL from .env controls what gets logged (info, debug, error etc)

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    transport: process.env.NODE_ENV === 'development' ? {target: 'pino-pretty', options: {colorize: true}} : undefined
})

module.exports = logger