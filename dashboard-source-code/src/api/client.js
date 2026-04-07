// API client module — all fetch calls to the Express backend
// Backend runs on port 3001 as defined in the pipeline environment variables

// Vite exposes env vars to browser code via import.meta.env at build time.
// Do not use process.env here — that only exists in Node, not the browser.
const BASE_URL = import.meta.env.VITE_APP_BASE_URL


/**
 * Fetch the latest polling summary for devices and meters.
 * Called every 30 seconds by SummaryCards.
 */
export const fetchSummary = async () => {
  const response = await fetch(`${BASE_URL}/api/summary`)
  if (!response.ok) throw new Error('Failed to fetch summary')
  return response.json()
}

/**
 * Fetch the full list of devices from SQLite.
 * Called once on page load to populate the device/meter dropdown.
 */
export const fetchDevices = async () => {
  const response = await fetch(`${BASE_URL}/api/devices`)
  if (!response.ok) throw new Error('Failed to fetch devices')
  return response.json()
}

/**
 * Fetch the full list of meters from SQLite.
 * Called once on page load to populate the device/meter dropdown.
 */
export const fetchMeters = async () => {
  const response = await fetch(`${BASE_URL}/api/meters`)
  if (!response.ok) throw new Error('Failed to fetch meters')
  return response.json()
}

/**
 * Fetch historical telemetry data for a specific device or meter on a given date.
 * The backend fetches from the Trace Energy API and applies linear interpolation.
 *
 * @param {Object} params
 * @param {'device'|'meter'} params.type - Whether this is a device or meter selection
 * @param {string} params.id - device_id (e.g. 'DEV-74') or meter_id (e.g. 'MET-1')
 * @param {string} params.consumerId - consumer_id (e.g. 'CON-39')
 * @param {string} params.date - Date in YYYY-MM-DD format
 */
export const fetchHistorical = async ({ type, id, consumerId, date }) => {
  const params = new URLSearchParams({ type, id, consumerId, date })
  const response = await fetch(`${BASE_URL}/api/telemetry/historical?${params}`)
  if (!response.ok) throw new Error('Failed to fetch historical data')
  return response.json()
}
