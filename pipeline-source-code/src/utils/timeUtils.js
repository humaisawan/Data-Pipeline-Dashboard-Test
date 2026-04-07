// ─────────────────────────────────────────────────────────────────────────────
// timeUtils.js
// Time-related utility functions used by BullMQ workers
//
// The most critical function here is getScheduledTime()
// It ensures every row written to the database uses the INTENDED poll
// boundary time rather than the actual execution time
//
// Why this matters:
// BullMQ fires the repeatable job at 09:05:00 but by the time a worker
// picks up its specific job and executes, the clock might read 09:05:03
// If we used Date.now() every row would have a slightly different timestamp
// making it impossible to reliably group all rows from the same poll round
// together with a simple WHERE scheduled_at = ? query
//
// By always rounding DOWN to the nearest 5-minute boundary every row
// from the same poll round shares the exact same scheduled_at value
// ─────────────────────────────────────────────────────────────────────────────

const POLL_INTERVAL_MINUTES = 5;

// getScheduledTime()
// Returns the current time rounded DOWN to the nearest 5-minute boundary
// as an ISO string
//
// Examples:
//   called at 09:05:03 → returns '2026-04-06T09:05:00.000Z'
//   called at 09:07:45 → returns '2026-04-06T09:05:00.000Z'
//   called at 09:10:00 → returns '2026-04-06T09:10:00.000Z'
//   called at 09:12:59 → returns '2026-04-06T09:10:00.000Z'
//
// This is stored as scheduled_at in device_telemetry and meter_reading
// All rows from the same poll round will have identical scheduled_at values
// which is what allows the summary card query to group them correctly:
// WHERE scheduled_at = (SELECT MAX(scheduled_at) FROM device_telemetry)
const getScheduledTime = () => {
  const now = new Date();

  // Get the current minutes value
  const minutes = now.getUTCMinutes();

  // Round down to the nearest multiple of POLL_INTERVAL_MINUTES
  // e.g. 7 minutes → Math.floor(7/5) * 5 = 1 * 5 = 5 minutes
  // e.g. 12 minutes → Math.floor(12/5) * 5 = 2 * 5 = 10 minutes
  const roundedMinutes = Math.floor(minutes / POLL_INTERVAL_MINUTES) * POLL_INTERVAL_MINUTES;

  // Zero out seconds and milliseconds
  // Set the rounded minutes value
  // This gives us the clean boundary timestamp
  now.setUTCMinutes(roundedMinutes, 0, 0);

  return now.toISOString();
};

// formatDateForApi(date)
// Converts a Date object or ISO date string to DD/MM/YYYY format
// required by the Trace Energy historical API
//
// The historical API requires dates in DD/MM/YYYY format
// Our system stores and receives dates in YYYY-MM-DD format
// This utility handles the conversion in one place
//
// Examples:
//   '2026-04-06' → '06/04/2026'
//   '2026-12-31' → '31/12/2026'
const formatDateForApi = (dateString) => {
  const [year, month, day] = dateString.split('-');
  return `${day}/${month}/${year}`;
};

// getNextDayForApi(dateString)
// Returns the next calendar day in DD/MM/YYYY format
// Required because the Trace Energy historical API requires
// end date to be strictly AFTER start date
// For a single day query: start = selected date, end = next day
//
// Uses proper Date arithmetic to handle month and year rollovers correctly
// e.g. 2026-04-30 + 1 day = 2026-05-01 not 2026-04-31
//
// Examples:
//   '2026-04-06' → '07/04/2026'
//   '2026-04-30' → '01/05/2026'
//   '2026-12-31' → '01/01/2027'
const getNextDayForApi = (dateString) => {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);

  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();

  return `${day}/${month}/${year}`;
};

module.exports = {
  getScheduledTime,
  formatDateForApi,
  getNextDayForApi,
};