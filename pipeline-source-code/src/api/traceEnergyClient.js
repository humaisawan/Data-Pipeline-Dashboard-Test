// ─────────────────────────────────────────────────────────────────────────────
// traceEnergyClient.js
// Centralised HTTP client for all Trace Energy REST API calls
//
// Uses Node.js native fetch (Node 18+) — no external HTTP library needed
// This eliminates any third party HTTP library security vulnerabilities
//
// All four functions follow the same pattern:
//   - Build the correct URL with external_id values
//   - Call makeRequest() which handles timeout and error checking
//   - Handle 404 as legitimate missing data (not an error)
//   - Throw on genuine errors so callers can handle them
//
// Why centralise here?
// If the base URL, auth headers, or any API detail changes we update
// one file instead of hunting through workers and routes
// ─────────────────────────────────────────────────────────────────────────────

const { formatDateForApi, getNextDayForApi } = require('../utils/timeUtils');
const logger = require('../config/logger');

// Request timeout in milliseconds
// If Trace Energy API does not respond within this time the request
// is aborted and an error is thrown
// Workers retry failed jobs automatically via BullMQ
// Routes return a 504 Gateway Timeout to the frontend
const REQUEST_TIMEOUT_MS = 10000;

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE HELPER — makeRequest(url)
// Shared fetch logic used by all public functions
// Handles timeout, non-ok responses, and JSON parsing in one place
//
// Why AbortController?
// Native fetch has no built-in timeout option unlike axios
// AbortController is the standard Web API solution:
//   1. Create a controller
//   2. Set a timer that calls controller.abort() after the timeout
//   3. Pass controller.signal to fetch()
//   4. If timer fires before response arrives fetch throws AbortError
// ─────────────────────────────────────────────────────────────────────────────
const makeRequest = async (url) => {
  const controller = new AbortController();

  // Set timeout — calls abort() if request takes too long
  const timeoutId = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS
  );

  try {
    const response = await fetch(url, {
      signal: controller.signal,
    });

    // Clear timeout — request completed before timeout fired
    clearTimeout(timeoutId);

    // Unlike axios, native fetch does NOT throw on non-2xx responses
    // We must check response.ok manually (true for status 200-299)
    // and throw ourselves with the status code attached
    if (!response.ok) {
      const errorBody = await response.text();
      const error = new Error(
        `Trace Energy API returned ${response.status}: ${errorBody}`
      );
      error.status = response.status;
      throw error;
    }

    // Parse and return the JSON response body
    return await response.json();

  } catch (err) {
    // Always clear timeout to prevent memory leak
    clearTimeout(timeoutId);

    // AbortError means our timeout fired before the response arrived
    // Rethrow with a clearer message and ECONNABORTED code
    // so callers can distinguish timeouts from other errors
    if (err.name === 'AbortError') {
      const timeoutError = new Error(
        `Trace Energy API request timed out after ${REQUEST_TIMEOUT_MS}ms`
      );
      timeoutError.code = 'ECONNABORTED';
      throw timeoutError;
    }

    // Any other error — rethrow as-is for the caller to handle
    throw err;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC FUNCTION 1 — getLatestDeviceTelemetry(consumerId, deviceId)
// Fetches the most recent telemetry reading for a specific device
// Called by deviceWorker every 5 minutes for each device in the system
//
// Parameters:
//   consumerId → consumer external_id e.g. 'CON-1'
//   deviceId   → device external_id   e.g. 'DEV-17'
//
// Returns: raw API response object on success
// Returns: null if API returns 404 — no data available for this device
// Throws:  on network errors or unexpected status codes
//          BullMQ will automatically retry the job
// ─────────────────────────────────────────────────────────────────────────────
const getLatestDeviceTelemetry = async (consumerId, deviceId) => {
  const baseUrl = process.env.TRACE_ENERGY_API_BASE_URL;
  const url = `${baseUrl}/api/consumers/${consumerId}/devices/${deviceId}/telemetry/latest`;

  try {
    const data = await makeRequest(url);
    return data;
  } catch (err) {
    // 404 means the API has no reading for this device right now
    // This is legitimate missing data — not a system error
    // Worker will write a row with status='missing' instead of status='error'
    if (err.status === 404) {
      logger.warn(
        { consumerId, deviceId },
        'No latest telemetry available for device — marking as missing'
      );
      return null;
    }

    // Any other error — log and rethrow so BullMQ retries the job
    logger.error(
      { consumerId, deviceId, err: err.message },
      'Failed to fetch latest device telemetry'
    );
    throw err;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC FUNCTION 2 — getLatestMeterReading(consumerId)
// Fetches the most recent reading for a consumer's smart meter
// Called by meterWorker every 5 minutes for each consumer in the system
//
// Parameters:
//   consumerId → consumer external_id e.g. 'CON-1'
//
// Returns: raw API response object on success
// Returns: null if API returns 404 — no reading available right now
// Throws:  on network errors or unexpected status codes
// ─────────────────────────────────────────────────────────────────────────────
const getLatestMeterReading = async (consumerId) => {
  const baseUrl = process.env.TRACE_ENERGY_API_BASE_URL;
  const url = `${baseUrl}/api/consumers/${consumerId}/meter/readings/latest`;

  try {
    const data = await makeRequest(url);
    return data;
  } catch (err) {
    // 404 means no meter reading available right now — mark as missing
    if (err.status === 404) {
      logger.warn(
        { consumerId },
        'No latest meter reading available — marking as missing'
      );
      return null;
    }

    logger.error(
      { consumerId, err: err.message },
      'Failed to fetch latest meter reading'
    );
    throw err;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC FUNCTION 3 — getHistoricalDeviceTelemetry(consumerId, deviceId, date)
// Fetches historical telemetry for a device on a given day
// Called by historical.js route when user selects a device and date
//
// Parameters:
//   consumerId → consumer external_id e.g. 'CON-1'
//   deviceId   → device external_id   e.g. 'DEV-17'
//   date       → YYYY-MM-DD format    e.g. '2026-04-06'
//
// Date conversion is handled internally:
//   start = selected date in DD/MM/YYYY
//   end   = next calendar day in DD/MM/YYYY
//   The API requires end to be strictly after start
//
// Returns: raw API response array
// Throws:  on API errors so historical.js can return a clean error response
// ─────────────────────────────────────────────────────────────────────────────
const getHistoricalDeviceTelemetry = async (consumerId, deviceId, date) => {
  const baseUrl = process.env.TRACE_ENERGY_API_BASE_URL;

  // Convert date format internally — historical.js does not need to
  // know about the DD/MM/YYYY format the Trace Energy API requires
  const start = formatDateForApi(date);
  const end = getNextDayForApi(date);

  // encodeURIComponent ensures the / characters in the date format
  // are safely encoded in the URL query string
  // e.g. '06/04/2026' → '06%2F04%2F2026'
  const url = `${baseUrl}/api/consumers/${consumerId}/devices/${deviceId}/telemetry/historical?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;

  try {
    const data = await makeRequest(url);
    return data;
  } catch (err) {
    logger.error(
      { consumerId, deviceId, date, err: err.message },
      'Failed to fetch historical device telemetry'
    );
    throw err;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC FUNCTION 4 — getHistoricalMeterReadings(consumerId, date)
// Fetches historical meter readings for a consumer on a given day
// Called by historical.js route when user selects a meter and date
//
// Parameters:
//   consumerId → consumer external_id e.g. 'CON-1'
//   date       → YYYY-MM-DD format    e.g. '2026-04-06'
//
// Returns: raw API response array containing BOTH import and export
//          register readings mixed together
//          Separation into import/export is handled by processMeterReadings
//          in interpolation.js
// Throws:  on API errors
// ─────────────────────────────────────────────────────────────────────────────
const getHistoricalMeterReadings = async (consumerId, date) => {
  const baseUrl = process.env.TRACE_ENERGY_API_BASE_URL;

  const start = formatDateForApi(date);
  const end = getNextDayForApi(date);

  const url = `${baseUrl}/api/consumers/${consumerId}/meter/readings/historical?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;

  try {
    const data = await makeRequest(url);
    return data;
  } catch (err) {
    logger.error(
      { consumerId, date, err: err.message },
      'Failed to fetch historical meter readings'
    );
    throw err;
  }
};

module.exports = {
  getLatestDeviceTelemetry,
  getLatestMeterReading,
  getHistoricalDeviceTelemetry,
  getHistoricalMeterReadings,
};