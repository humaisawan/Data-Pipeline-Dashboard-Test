const express = require("express");
const router = express.Router();
const { getDb } = require("../config/db");
const logger = require("../config/logger");

// GET /api/meters
// Returns a list of all meters with their consumer_id
// Used to populate the meter dropdown on the dashboard
// consumer_id is included because the Trace Energy historical API
// requires both consumer_id and meter_id to fetch meter readings:
// GET /api/consumers/{consumer_id}/meter/readings/historical
router.get("/meters", (req, res, next) => {
  try {
    const db = getDb();

    // We JOIN across three tables to get consumer_id alongside each meter
    // The meter table does not directly store consumer_id
    // It links through property → consumer:
    // meter.property_id → property.id → property.consumer_id → consumer.id
    //
    // Columns selected:
    // meter.external_id     —uses external id because its what required by the trace energy endpoint. 
    // meter.name   — displayed as the label in the dropdown
    // consumer.id  — needed by the frontend to call the historical API
    // Note: meter table has no asset_type column unlike device table
    const stmt = db.prepare(`
      SELECT
        meter.external_id AS meter_id,
        meter.name  AS name,
        meter.asset_type  AS asset_type,
        consumer.external_id AS consumer_id

      FROM meter

      -- First JOIN: match each meter to its property
      -- meter.property_id links to property.id
      JOIN property ON meter.property_id = REPLACE(property.id, '-', '')

      -- Second JOIN: match each property to its consumer
      -- property.consumer_id links to consumer.id
      JOIN consumer ON REPLACE(property.consumer_id, '-', '') = REPLACE(consumer.id, '-', '')

      -- Order alphabetically by name for a clean dropdown experience
      ORDER BY meter.name ASC
    `);

    // This query has no dynamic parameters — no user input is involved
    // .all() returns all matching rows as an array of objects
    const meters = stmt.all();

    logger.info(
      { metersCount: meters.length },
      "Meters fetched successfully"
    );

    // Return the meters array wrapped in a consistent response object
    // All routes in this project follow this same response structure
    res.status(200).json({
      status: "success",
      statusCode: 200,
      message: "Meters fetched successfully",
      length: meters.length,
      meters,
    });

  } catch (error) {
    // Log the error with full context for debugging
    // then pass it to the global error handler in app.js
    // which returns a consistent JSON error response to the client
    logger.error({ err: error.message }, "Failed to fetch meters list");
    next(error);
  }
});

module.exports = router;