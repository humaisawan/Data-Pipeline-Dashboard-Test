import { useState, useEffect } from 'react'
import { fetchDevices, fetchMeters } from '../api/client.js'

/**
 * Returns yesterday's date as a YYYY-MM-DD string.
 * Default to yesterday because today's data may be incomplete depending
 * on what time the assessors view the dashboard.
 */
function getYesterdayDate() {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/**
 * Returns today's date as YYYY-MM-DD — used as the max date for the date picker.
 */
function getTodayDate() {
  const d = new Date()
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/**
 * DeviceMeterSelector — two-step selector + date picker + Load Chart button.
 *
 * Step 1: Toggle between "Meter" and "Device" using a pill toggle.
 * Step 2: A second dropdown shows only the items for the selected type.
 *
 * On mount, fetches both lists from the API. Defaults to Meter type with the
 * first meter pre-selected. Switching the type toggle resets the item selection
 * to the first item of the newly selected type.
 *
 * @param {Function} onLoad - Called with { type, id, consumerId, date } when user clicks Load Chart
 */
export default function DeviceMeterSelector({ onLoad }) {
  const [devices, setDevices] = useState([])
  const [meters, setMeters] = useState([])
  const [loadingOptions, setLoadingOptions] = useState(true)
  const [optionsError, setOptionsError] = useState(null)

  // Step 1: which type is active — 'meter' or 'device'
  const [activeType, setActiveType] = useState('meter')

  // Step 2: the selected item within the active type list
  // Encoded as "id:consumerId" to keep the two fields together
  const [selectedItem, setSelectedItem] = useState('')

  const [selectedDate, setSelectedDate] = useState(getYesterdayDate())

  useEffect(() => {
    // Fetch both lists concurrently on mount
    Promise.all([fetchDevices(), fetchMeters()])
      .then(([devicesRes, metersRes]) => {
        const devList = devicesRes.devices || []
        const metList = metersRes.meters || []
        setDevices(devList)
        setMeters(metList)
        // Default to the first meter and auto-load its chart immediately
        if (metList.length > 0) {
          const first = metList[0]
          setSelectedItem(`${first.meter_id}:${first.consumer_id}`)
          onLoad({ type: 'meter', id: first.meter_id, consumerId: first.consumer_id, date: getYesterdayDate() })
        }
        setLoadingOptions(false)
      })
      .catch(() => {
        setOptionsError('Failed to load device and meter list')
        setLoadingOptions(false)
      })
  }, [])

  // When the type toggle changes, reset to the first item of the new type
  // and auto-load its chart so the user sees data immediately
  const handleTypeChange = (type) => {
    setActiveType(type)
    if (type === 'meter' && meters.length > 0) {
      const first = meters[0]
      setSelectedItem(`${first.meter_id}:${first.consumer_id}`)
      onLoad({ type: 'meter', id: first.meter_id, consumerId: first.consumer_id, date: selectedDate })
    } else if (type === 'device' && devices.length > 0) {
      const first = devices[0]
      setSelectedItem(`${first.device_id}:${first.consumer_id}`)
      onLoad({ type: 'device', id: first.device_id, consumerId: first.consumer_id, date: selectedDate })
    } else {
      setSelectedItem('')
    }
  }

  const handleLoad = () => {
    if (!selectedItem) return
    const [id, consumerId] = selectedItem.split(':')
    onLoad({ type: activeType, id, consumerId, date: selectedDate })
  }

  if (loadingOptions) {
    return (
      <div className="flex items-center gap-3 animate-pulse">
        <div className="h-10 bg-slate-700 rounded-lg w-36" />
        <div className="h-10 bg-slate-700 rounded-lg w-64" />
        <div className="h-10 bg-slate-700 rounded-lg w-40" />
        <div className="h-10 bg-slate-700 rounded-lg w-28" />
      </div>
    )
  }

  if (optionsError) {
    return (
      <div className="text-red-400 text-sm bg-red-900/30 border border-red-700 rounded-lg px-4 py-3">
        {optionsError}
      </div>
    )
  }

  // The items list shown in the second dropdown depends on which type is active
  const activeList = activeType === 'meter' ? meters : devices

  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-end gap-4 flex-wrap">

      {/* Step 1 — Type toggle: Meter / Device */}
      <div className="flex flex-col gap-1">
        <label className="text-xs text-slate-500 uppercase tracking-wider">Type</label>
        <div className="flex rounded-lg border border-slate-600 overflow-hidden">
          <button
            onClick={() => handleTypeChange('meter')}
            className={`px-4 py-2 text-sm font-medium transition-colors duration-150 focus:outline-none ${
              activeType === 'meter'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-700 text-slate-400 hover:text-slate-200 hover:bg-slate-600'
            }`}
          >
            Meter
          </button>
          <button
            onClick={() => handleTypeChange('device')}
            className={`px-4 py-2 text-sm font-medium transition-colors duration-150 focus:outline-none ${
              activeType === 'device'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-700 text-slate-400 hover:text-slate-200 hover:bg-slate-600'
            }`}
          >
            Device
          </button>
        </div>
      </div>

      {/* Step 2 — Item dropdown filtered to the active type */}
      <div className="flex flex-col gap-1">
        <label className="text-xs text-slate-500 uppercase tracking-wider">
          Select {activeType === 'meter' ? 'Meter' : 'Device'}
        </label>
        <select
          value={selectedItem}
          onChange={(e) => setSelectedItem(e.target.value)}
          className="bg-slate-700 border border-slate-600 text-slate-100 text-sm rounded-lg px-3 py-2 min-w-72 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
        >
          {activeList.length === 0 && (
            <option value="">No {activeType}s available</option>
          )}
          {activeType === 'meter'
            ? meters.map((m) => (
                <option key={m.meter_id} value={`${m.meter_id}:${m.consumer_id}`}>
                  {m.name} ({m.asset_type})
                </option>
              ))
            : devices.map((d) => (
                <option key={d.device_id} value={`${d.device_id}:${d.consumer_id}`}>
                  {d.name} ({d.asset_type})
                </option>
              ))}
        </select>
      </div>

      {/* Date picker */}
      <div className="flex flex-col gap-1">
        <label className="text-xs text-slate-500 uppercase tracking-wider">Date</label>
        <input
          type="date"
          value={selectedDate}
          max={getTodayDate()}
          onChange={(e) => setSelectedDate(e.target.value)}
          className="bg-slate-700 border border-slate-600 text-slate-100 text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
        />
      </div>

      {/* Load Chart button */}
      <div className="flex flex-col gap-1">
        <label className="text-xs text-slate-500 uppercase tracking-wider invisible">
          Action
        </label>
        <button
          onClick={handleLoad}
          disabled={!selectedItem}
          className="bg-blue-600 hover:bg-blue-500 disabled:bg-slate-600 disabled:cursor-not-allowed text-white text-sm font-semibold rounded-lg px-5 py-2 transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-slate-800"
        >
          Load Chart
        </button>
      </div>

    </div>
  )
}
