// ─────────────────────────────────────────────────────────────────────────────
// interpolation.js
// Utilities for processing sparse historical telemetry data into clean
// 288-slot timeseries arrays suitable for dashboard chart rendering
//
// A full day has 24 hours × 12 five-minute intervals = 288 slots
// The Trace Energy API returns data with two problems we must fix:
//   1. Timestamps are random seconds within each 5-minute bucket
//      e.g. 09:05:23 instead of the clean boundary 09:05:00
//   2. Some slots are missing entirely (12% drop rate by default)
//
// This file solves both problems and returns two arrays per dataset:
//   raw       → 288 slots, null where data is missing (rendered as BARS)
//   resampled → 288 slots, nulls filled via interpolation (rendered as LINE)
// ─────────────────────────────────────────────────────────────────────────────

const MINUTES_IN_DAY = 24 * 60;
const POLL_INTERVAL_MINUTES = 5;
const SLOTS_PER_DAY = MINUTES_IN_DAY / POLL_INTERVAL_MINUTES; // 288
const SLOT_DURATION_MS = POLL_INTERVAL_MINUTES * 60 * 1000;   // 300000ms

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY 1 — generateDaySlots(date)
// Generates all 288 five-minute boundary timestamps for a given date
//
// Input:  '2026-04-06'
// Output: ['2026-04-06T00:00:00.000Z', '2026-04-06T00:05:00.000Z', ...]
//         288 ISO strings, one per 5-minute slot
// ─────────────────────────────────────────────────────────────────────────────
const generateDaySlots = (date) => {
  const slots = [];
  const start = new Date(`${date}T00:00:00.000Z`);

  // Always exactly 288 iterations — O(1) complexity, never grows with data
  for (let i = 0; i < SLOTS_PER_DAY; i++) {
    const slot = new Date(start.getTime() + i * SLOT_DURATION_MS);
    slots.push(slot.toISOString());
  }

  return slots;
};

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY 2 — snapToFiveMinuteBoundary(timestamp)
// Rounds a timestamp DOWN to its nearest 5-minute boundary
//
// The Trace Energy API returns timestamps at random seconds within each bucket
// We must snap them to boundaries before matching against our slot grid
//
// Input:  '2026-04-06T09:05:23.000Z'
// Output: '2026-04-06T09:05:00.000Z'
//
// Input:  '2026-04-06T09:47:33.000Z'
// Output: '2026-04-06T09:45:00.000Z'
// ─────────────────────────────────────────────────────────────────────────────
const snapToFiveMinuteBoundary = (timestamp) => {
  const date = new Date(timestamp);
  const minutes = date.getUTCMinutes();
  const snappedMinutes = Math.floor(minutes / POLL_INTERVAL_MINUTES) * POLL_INTERVAL_MINUTES;
  date.setUTCMinutes(snappedMinutes, 0, 0);
  return date.toISOString();
};

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY 3 — buildSlotMap(readings, valueField)
// Converts an array of readings into a map keyed by snapped 5-min boundary
// Handles duplicate readings in the same slot by AVERAGING their values
//
// Why averaging?
// The API can return two readings with different raw timestamps that both
// snap to the same boundary. Silently overwriting the first with the second
// would lose data. Averaging is the most honest representation.
//
// Input:  [{ timestamp: '09:05:23', value_kwh: 2.3 }, { timestamp: '09:05:47', value_kwh: 2.7 }]
// Output: { '09:05:00': 2.5 }  ← averaged
// ─────────────────────────────────────────────────────────────────────────────
const buildSlotMap = (readings, valueField) => {
  // First pass — collect all values per slot into arrays
  const slotAccumulator = {};

  readings.forEach((reading) => {
    const snappedSlot = snapToFiveMinuteBoundary(reading.timestamp);
    const value = reading[valueField];

    // Only process readings with valid numeric values
    if (value === null || value === undefined || isNaN(value)) return;

    if (!slotAccumulator[snappedSlot]) {
      slotAccumulator[snappedSlot] = [];
    }
    slotAccumulator[snappedSlot].push(value);
  });

  // Second pass — average multiple values in the same slot
  const slotMap = {};
  Object.keys(slotAccumulator).forEach((slot) => {
    const values = slotAccumulator[slot];
    slotMap[slot] = values.reduce((sum, v) => sum + v, 0) / values.length;
  });

  return slotMap;
};

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY 4 — buildRawSlots(allSlots, slotMap)
// Places real values from slotMap into the correct slots in the 288-slot grid
// Slots with no matching reading get null
//
// Input:  allSlots (288 ISO strings), slotMap ({ '09:05:00': 2.5, ... })
// Output: [{ slot: '09:00:00', value: null }, { slot: '09:05:00', value: 2.5 }, ...]
// ─────────────────────────────────────────────────────────────────────────────
const buildRawSlots = (allSlots, slotMap) => {
  return allSlots.map((slot) => ({
    slot,
    value: slotMap[slot] !== undefined ? slotMap[slot] : null,
  }));
};

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY 5 — interpolate(rawSlots)
// Fills null slots between known values using linear interpolation
// Slots at the very start or end with no known neighbours on both sides
// remain null — cannot be estimated without both a left and right value
//
// Linear interpolation formula:
// estimated = leftValue + (rightValue - leftValue) × (position / gap)
//
// Works correctly with negative values too:
// slot 4 = -2.5, slot 6 = 1.5 → slot 5 = -0.5
// ─────────────────────────────────────────────────────────────────────────────
const interpolate = (rawSlots) => {
  // Create a copy so we never mutate the original raw array
  const result = rawSlots.map((s) => ({ ...s }));
  const length = result.length;

  let i = 0;

  while (i < length) {
    // Skip slots that already have a real value
    if (result[i].value !== null) {
      i++;
      continue;
    }

    // Found a null slot — search LEFT for the nearest known value
    let leftIndex = i - 1;
    while (leftIndex >= 0 && result[leftIndex].value === null) {
      leftIndex--;
    }

    // Search RIGHT for the nearest known value
    let rightIndex = i + 1;
    while (rightIndex < length && result[rightIndex].value === null) {
      rightIndex++;
    }

    // Cannot interpolate without known values on BOTH sides
    if (leftIndex < 0 || rightIndex >= length) {
      i++;
      continue;
    }

    // Fill all null slots between leftIndex and rightIndex
    const leftValue = result[leftIndex].value;
    const rightValue = result[rightIndex].value;
    const gap = rightIndex - leftIndex;

    for (let j = leftIndex + 1; j < rightIndex; j++) {
      const position = j - leftIndex;
      result[j].value = leftValue + (rightValue - leftValue) * (position / gap);
    }

    // Jump past the gap we just filled
    i = rightIndex + 1;
  }

  return result;
};

// ─────────────────────────────────────────────────────────────────────────────
// PROCESSOR 1 — processDeviceReadings(readings, date)
// Processes raw device telemetry API response into chart-ready data
//
// Devices report one primary metric (e.g. power_kw) with a status field
// Values can be negative (discharging) or positive (charging)
//
// Input:  raw API array, date string '2026-04-06'
// Output: {
//   metric:    'power_kw',
//   unit:      'kW',
//   raw:       [288 slots, nulls where missing],
//   resampled: [288 slots, interpolated values]
// }
// ─────────────────────────────────────────────────────────────────────────────
const processDeviceReadings = (readings, date) => {
  const allSlots = generateDaySlots(date);

  // Extract primary metric name and unit from the first reading
  const primaryMetric = readings[0]?.metric || 'unknown';
  const unit = readings[0]?.unit || '';

  // Device readings use the 'value' field
  const slotMap = buildSlotMap(readings, 'value');
  const rawSlots = buildRawSlots(allSlots, slotMap);
  const resampledSlots = interpolate(rawSlots);

  return {
    metric: primaryMetric,
    unit,
    raw: rawSlots,
    resampled: resampledSlots,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// PROCESSOR 2 — processMeterReadings(readings, date)
// Processes raw meter readings API response into chart-ready data
//
// Meters report TWO registers:
//   import → electricity consumed from the grid
//   export → electricity pushed back to the grid (from solar panels)
//
// Each register is processed completely independently so both can be
// displayed as separate lines on the same chart
//
// Input:  raw API array, date string '2026-04-06'
// Output: {
//   import: { raw: [288 slots], resampled: [288 slots] },
//   export: { raw: [288 slots], resampled: [288 slots] }
// }
// ─────────────────────────────────────────────────────────────────────────────
const processMeterReadings = (readings, date) => {
  const allSlots = generateDaySlots(date);

  // Separate readings by register
  const importReadings = readings.filter((r) => r.register === 'import');
  const exportReadings = readings.filter((r) => r.register === 'export');

  // Process import register
  // Meter readings use 'value_kwh' field (not 'value' like devices)
  const importSlotMap = buildSlotMap(importReadings, 'value_kwh');
  const importRaw = buildRawSlots(allSlots, importSlotMap);
  const importResampled = interpolate(importRaw);

  // Process export register
  // Export readings only appear when solar panels are generating
  // Early morning slots will be null — this is correct and expected
  const exportSlotMap = buildSlotMap(exportReadings, 'value_kwh');
  const exportRaw = buildRawSlots(allSlots, exportSlotMap);
  const exportResampled = interpolate(exportRaw);

  return {
    import: {
      raw: importRaw,
      resampled: importResampled,
    },
    export: {
      raw: exportRaw,
      resampled: exportResampled,
    },
  };
};

module.exports = {
  generateDaySlots,
  snapToFiveMinuteBoundary,
  buildSlotMap,
  buildRawSlots,
  interpolate,
  processDeviceReadings,
  processMeterReadings,
};