const express = require("express");
const router = express.Router();
const { getDb } = require("../config/db");
const logger = require("../config/logger");

// GET /api/devices
// Returns a list of all devices with their consumer_id
// Used to populate the device dropdown on the dashboard
// consumer_id is included because the Trace Energy historical API
// requires both consumer_id and device_id to fetch device telemetry:
// GET /api/consumers/{consumer_id}/devices/{device_id}/telemetry/historical
router.get("/devices", (req, res, next) => {
  try {
    const db = getDb();

    // We JOIN across three tables to get consumer_id alongside each device
    // The device table does not directly store consumer_id
    // It links through property → consumer:
    // device.property_id → property.id → property.consumer_id → consumer.id
    //
    // Columns selected:
    // device.external_id — sent back when user selects a device in the dropdown
    //                      must be external_id e.g. DEV-1 because the Trace Energy API uses external Ids



    // device.name      — displayed as the label in the dropdown
    // device.asset_type — displayed alongside the name (BESS, PV, HP)
    // consumer.id      — needed by the frontend to call the historical API
    const stmt = db.prepare(`
      SELECT
        device.external_id AS device_id,
        device.name       AS name,
        device.asset_type AS asset_type,
        consumer.external_id AS consumer_id

      FROM device

      -- First JOIN: match each device to its property
      -- device.property_id links to property.id
      JOIN property ON device.property_id = REPLACE(property.id, '-', '')

      -- Second JOIN: match each property to its consumer
      -- property.consumer_id links to consumer.id
      JOIN consumer ON REPLACE(property.consumer_id, '-', '') = REPLACE(consumer.id, '-', '')

      -- Order alphabetically by name for a clean dropdown experience
      ORDER BY device.name ASC
    `);

    // This query has no dynamic parameters — no user input is involved
    // so we call .all() with no arguments
    // .all() returns all matching rows as an array of objects
    const devices = stmt.all();

    logger.info(
      { devicesCount: devices.length },
      "List of devices fetched successfully"
    );

    // Return the devices array wrapped in a consistent response object
    // All routes in this project follow this same response structure
    res.status(200).json({
      status: "success",
      statusCode: 200,
      message: "List of devices fetched successfully",
      length: devices.length,
      devices,
    });

  } catch (error) {
    // Log the error with full context for debugging
    // then pass it to the global error handler in app.js
    // which returns a consistent JSON error response to the client
    logger.error({ err: error.message }, "Failed to fetch devices list");
    next(error);
  }
});

module.exports = router;