const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const pinoHttp = require('pino-http');
const logger = require('./src/config/logger');

// Importing routes
const summaryRoutes = require('./src/routes/summary');
const devicesRoutes = require('./src/routes/devices');
const metersRoutes = require('./src/routes/meters');
const historicalRoutes = require('./src/routes/historical');

// Initialise Express app
const app = express();

// ─────────────────────────────────────────────────────────────────────────────
// SECURITY MIDDLEWARES
// ─────────────────────────────────────────────────────────────────────────────

// Helmet sets secure HTTP response headers automatically
// Protects against common web vulnerabilities like clickjacking,
// MIME type sniffing, and cross site scripting with minimal configuration
app.use(helmet());

// CORS — Cross Origin Resource Sharing
// Our React dashboard runs on port 3000, this API runs on port 3001
// Without this browsers block all requests from the dashboard to our API
// In production this should be restricted to the exact dashboard domain
app.use(cors({
  origin: process.env.NODE_ENV === 'development'
    ? 'http://localhost:5173'
    : process.env.DASHBOARD_URL,
  methods: ['GET'],
}));

// Rate limiting — caps how many requests a single IP can make
// Protects the API from being accidentally or intentionally flooded
// Our dashboard only polls every 30 seconds so 100 requests per 15 minutes
// is far more than enough for normal usage while still providing protection
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minute window
  max: 100,                  // max 100 requests per IP per window
  message: {
    error: 'Too many requests, please try again later'
  },
  // Use the standard headers to tell clients about their rate limit status
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// ─────────────────────────────────────────────────────────────────────────────
// PERFORMANCE MIDDLEWARES
// ─────────────────────────────────────────────────────────────────────────────

// Compression — compresses API responses using gzip before sending to client
// The historical chart endpoint returns large JSON payloads
// Compression reduces payload size by 60-80% with negligible CPU cost
app.use(compression());

// ─────────────────────────────────────────────────────────────────────────────
// LOGGING MIDDLEWARE
// ─────────────────────────────────────────────────────────────────────────────

// pino-http logs every incoming HTTP request and outgoing response automatically
// Logs include: method, url, status code, response time
// Uses the same pino logger instance we configured in config/logger.js
// This replaces morgan which we used in previous projects
app.use(pinoHttp({ logger }));

// ─────────────────────────────────────────────────────────────────────────────
// BODY PARSING
// ─────────────────────────────────────────────────────────────────────────────

// Parses incoming JSON request bodies
// Built into Express since version 4.16 — no separate package needed
app.use(express.json());

// ─────────────────────────────────────────────────────────────────────────────
// ROUTES
// ─────────────────────────────────────────────────────────────────────────────

// All routes are prefixed with /api
// Summary cards — GET /api/summary
app.use('/api', summaryRoutes);

// Devices list for dropdown — GET /api/devices
app.use('/api', devicesRoutes);

// Meters list for dropdown — GET /api/meters
app.use('/api', metersRoutes);

// Historical chart data — GET /api/telemetry/historical
app.use('/api', historicalRoutes);

// ─────────────────────────────────────────────────────────────────────────────
// UNHANDLED ROUTES
// ─────────────────────────────────────────────────────────────────────────────

// Catch any request to a route that does not exist
// Returns a clean JSON error instead of Express's default HTML error page
app.use((req, res) => {
  res.status(404).json({
    error: `Route ${req.method} ${req.originalUrl} not found`
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GLOBAL ERROR HANDLER
// ─────────────────────────────────────────────────────────────────────────────

// Catches any error passed via next(err) from routes or middlewares
// Returns a consistent JSON error response
// Logs the full error with pino for debugging
// The 'next' parameter must be present even if unused —
// Express identifies a 4-parameter function as an error handler
app.use((err, req, res, next) => {
  logger.error({ err: err.message, url: req.originalUrl }, 'Unhandled error');
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error'
  });
});

module.exports = app;