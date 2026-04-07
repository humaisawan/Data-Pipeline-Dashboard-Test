const express = require('express');
const router = express.Router();
const { getDb } = require('../config/db');
const logger = require('../config/logger');

// GET /api/summary
// Returns polling success counts for both devices and meters
// Powers the two summary cards on the dashboard
// Called by the React frontend every 30 seconds for real time updates
router.get('/summary', (req, res, next) => {
  try {
    const db = getDb();

    // Step 1: Get total number of devices in the system
    // This comes from the existing device table — not our new tables
    // Used as the denominator in the summary card e.g. "189 / 193 devices"
    const totalDevicesRow = db.prepare(`
      SELECT COUNT(*) AS total FROM device
    `).get();

    // Step 2: Get total number of meters in the system
    // Same logic as above but for meters
    // Used as the denominator e.g. "98 / 100 meters"
    const totalMetersRow = db.prepare(`
      SELECT COUNT(*) AS total FROM meter
    `).get();

    // Step 3: Find the most recent poll round for devices
    // MAX(scheduled_at) gives us the latest 5-minute boundary that was polled
    // e.g. "2026-04-06T09:05:00.000Z"
    // This identifies which rows belong to the "last poll round"
    const latestDeviceSchedule = db.prepare(`
      SELECT MAX(scheduled_at) AS scheduled_at
      FROM device_telemetry
    `).get();

    // Step 4: Count successful device polls in the last round
    // If device_telemetry is empty (pipeline hasn't run yet)
    // latestDeviceSchedule.scheduled_at will be NULL
    // In that case we skip the query and return 0 successful polls
    // This prevents the dashboard from crashing on first load
    const devicePollSummary = latestDeviceSchedule?.scheduled_at
      ? db.prepare(`
          SELECT
            COUNT(CASE WHEN status = 'success' THEN 1 END) AS successful
          FROM device_telemetry
          WHERE scheduled_at = ?
        `).get(latestDeviceSchedule.scheduled_at)
      : { successful: 0 };

    // Step 5: Find the most recent poll round for meters
    // Same logic as Step 3 but for meter_reading table
    const latestMeterSchedule = db.prepare(`
      SELECT MAX(scheduled_at) AS scheduled_at
      FROM meter_reading
    `).get();

    // Step 6: Count successful meter polls in the last round
    // Same logic as Step 4 but for meters
    const meterPollSummary = latestMeterSchedule?.scheduled_at
      ? db.prepare(`
          SELECT
            COUNT(CASE WHEN status = 'success' THEN 1 END) AS successful
          FROM meter_reading
          WHERE scheduled_at = ?
        `).get(latestMeterSchedule.scheduled_at)
      : { successful: 0 };

    // Log how many successful polls were found for monitoring purposes
    // Useful for spotting degraded polling performance during the 2-3 day run
    logger.info(
      {
        devicesSuccessful: devicePollSummary.successful,
        devicesTotal: totalDevicesRow.total,
        metersSuccessful: meterPollSummary.successful,
        metersTotal: totalMetersRow.total,
      },
      'Summary fetched successfully'
    );

    // Step 7: Build and return the response
    // The frontend uses this to display:
    // Card 1: "X / 193 devices polled successfully"
    // Card 2: "X / 100 meters polled successfully"
    res.status(200).json({
      status: 'success',
      statusCode: 200,
      message: 'Summary fetched successfully',
      summary: {
        devices: {
          successful: devicePollSummary.successful,
          total: totalDevicesRow.total,
          lastPolledAt: latestDeviceSchedule?.scheduled_at || null,
        },
        meters: {
          successful: meterPollSummary.successful,
          total: totalMetersRow.total,
          lastPolledAt: latestMeterSchedule?.scheduled_at || null,
        },
      },
    });

  } catch (error) {
    // Pass error to global error handler in app.js
    // which returns a consistent JSON error response to the client
    logger.error({ err: error.message }, 'Failed to fetch summary');
    next(error);
  }
});

module.exports = router;