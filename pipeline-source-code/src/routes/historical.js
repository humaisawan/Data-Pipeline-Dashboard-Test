const express = require('express');
const router = express.Router();
const logger = require('../config/logger');
const {
  processDeviceReadings,
  processMeterReadings,
} = require('../utils/interpolation');
const {
  getHistoricalDeviceTelemetry,
  getHistoricalMeterReadings,
} = require('../api/traceEnergyClient');

// GET /api/telemetry/historical
// Powers the historical chart on the dashboard
//
// Query parameters required:
//   type       → 'device' or 'meter'
//   id         → external_id of the device or meter e.g. DEV-17, MET-1
//   consumerId → external_id of the consumer e.g. CON-1
//   date       → selected date in YYYY-MM-DD format e.g. 2026-04-06
//
// Flow:
//   1. Validate all four parameters
//   2. Call correct Trace Energy historical endpoint via traceEnergyClient
//   3. Process response through interpolation utilities
//   4. Return both raw and resampled data to frontend
router.get('/telemetry/historical', async (req, res, next) => {
  try {
    const { type, id, consumerId, date } = req.query;

    // ── Step 1: Validate all required parameters ──────────────────────────────
    // All four must be present — return 400 immediately if any are missing
    // so the frontend can display a meaningful error to the user
    if (!type || !id || !consumerId || !date) {
      const err = new Error(
        'Missing required parameters. type, id, consumerId and date are all required'
      );
      err.status = 400;
      return next(err);
    }

    // type must be exactly 'device' or 'meter' — reject anything else
    if (type !== 'device' && type !== 'meter') {
      const err = new Error(
        "Parameter 'type' must be either 'device' or 'meter'"
      );
      err.status = 400;
      return next(err);
    }

    // Basic date format validation — must be YYYY-MM-DD
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(date)) {
      const err = new Error(
        "Parameter 'date' must be in YYYY-MM-DD format e.g. 2026-04-06"
      );
      err.status = 400;
      return next(err);
    }

    logger.info(
      { type, id, consumerId, date },
      'Historical data request received'
    );

    // ── Step 2: Call correct Trace Energy endpoint via traceEnergyClient ──────
    // All API calls are centralised in traceEnergyClient.js
    // Date format conversion and end date calculation are handled
    // internally inside the client functions using timeUtils helpers
    // This route does not need to know about DD/MM/YYYY format at all
    let rawApiData;

    if (type === 'device') {
      rawApiData = await getHistoricalDeviceTelemetry(consumerId, id, date);
    } else {
      rawApiData = await getHistoricalMeterReadings(consumerId, date);
    }

    logger.info(
      { type, id, consumerId, rawReadingsCount: rawApiData.length },
      'Trace Energy API response received'
    );

    // Handle empty response — API returned no data for this date
    // Return null data rather than crashing or returning empty arrays
    // Frontend can display a "no data available" message to the user
    if (!rawApiData || rawApiData.length === 0) {
      logger.warn(
        { type, id, consumerId, date },
        'Trace Energy API returned empty data for this date'
      );

      return res.status(200).json({
        status: 'success',
        statusCode: 200,
        message: 'No data available for the selected date',
        meta: {
          type,
          id,
          consumerId,
          date,
          rawReadingsCount: 0,
        },
        data: null,
      });
    }

    // ── Step 3: Process response through interpolation utilities ──────────────
    // processDeviceReadings and processMeterReadings handle all complexity:
    //   - Snapping random timestamps to 5-minute boundaries
    //   - Averaging duplicate readings that fall in the same slot
    //   - Building 288-slot raw arrays with nulls where data is missing
    //   - Filling nulls via linear interpolation for the resampled arrays
    //
    // Device returns:
    //   { metric, unit, raw: [288 slots], resampled: [288 slots] }
    //
    // Meter returns:
    //   {
    //     import: { raw: [288 slots], resampled: [288 slots] },
    //     export: { raw: [288 slots], resampled: [288 slots] }
    //   }
    let processedData;

    if (type === 'device') {
      processedData = processDeviceReadings(rawApiData, date);

      logger.info(
        {
          type,
          id,
          metric: processedData.metric,
          unit: processedData.unit,
          rawNullCount: processedData.raw.filter(
            (s) => s.value === null
          ).length,
          resampledNullCount: processedData.resampled.filter(
            (s) => s.value === null
          ).length,
        },
        'Device readings processed successfully'
      );
    } else {
      processedData = processMeterReadings(rawApiData, date);

      logger.info(
        {
          type,
          id,
          importRawNullCount: processedData.import.raw.filter(
            (s) => s.value === null
          ).length,
          importResampledNullCount: processedData.import.resampled.filter(
            (s) => s.value === null
          ).length,
          exportRawNullCount: processedData.export.raw.filter(
            (s) => s.value === null
          ).length,
          exportResampledNullCount: processedData.export.resampled.filter(
            (s) => s.value === null
          ).length,
        },
        'Meter readings processed successfully'
      );
    }

    // ── Step 4: Return processed data to frontend ─────────────────────────────
    // raw      → sparse 288-slot array with nulls — rendered as BARS
    //            gaps are visible where data was missing from the API
    // resampled → complete 288-slot array — rendered as LINE
    //            smooth continuous line where interpolation was possible
    //
    // For meters both import and export are returned so the chart
    // can display both registers as two lines on the same chart
    res.status(200).json({
      status: 'success',
      statusCode: 200,
      message: 'Historical data fetched and processed successfully',
      meta: {
        type,
        id,
        consumerId,
        date,
        rawReadingsCount: rawApiData.length,
      },
      data: processedData,
    });

  } catch (error) {

    // ── Handle Trace Energy API specific errors ───────────────────────────────
    if (error.response) {
      // API responded with an error status e.g. 422 validation error
      logger.error(
        {
          status: error.response.status,
          data: error.response.data,
          type: req.query.type,
          id: req.query.id,
          consumerId: req.query.consumerId,
        },
        'Trace Energy API returned an error response'
      );

      const err = new Error(
        `Trace Energy API error: ${error.response.status}`
      );
      err.status = error.response.status;
      return next(err);
    }

    // Timeout — API took longer than 10 seconds to respond
    if (error.code === 'ECONNABORTED') {
      logger.error(
        { type: req.query.type, id: req.query.id },
        'Trace Energy API request timed out'
      );
      const err = new Error('Trace Energy API request timed out');
      err.status = 504;
      return next(err);
    }

    // Any other unexpected error — pass to global error handler in app.js
    logger.error({ err: error.message }, 'Failed to fetch historical data');
    next(error);
  }
});

module.exports = router;