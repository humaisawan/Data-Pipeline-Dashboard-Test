import { useState, useEffect } from 'react'
import { fetchSummary } from '../api/client.js'

/**
 * Format an ISO timestamp to a human-readable string.
 * e.g. "2026-04-07T13:15:00.000Z" → "7 Apr 2026, 13:15 UTC"
 */
function formatLastPolled(isoString) {
  if (!isoString) return 'Never'
  const date = new Date(isoString)
  const day = date.getUTCDate()
  const month = date.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })
  const year = date.getUTCFullYear()
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mm = String(date.getUTCMinutes()).padStart(2, '0')
  return `${day} ${month} ${year}, ${hh}:${mm} UTC`
}

/**
 * Determine the colour indicator status based on success ratio.
 * Green  = 100% success
 * Amber  = >80% success
 * Red    = <=80% success
 */
function getStatus(successful, total) {
  if (total === 0) return 'unknown'
  if (successful === total) return 'green'
  if (successful > total * 0.8) return 'amber'
  return 'red'
}

/**
 * A single polling status card for either devices or meters.
 */
function StatusCard({ title, data, icon }) {
  if (!data) {
    // Skeleton loading state
    return (
      <div className="bg-slate-800 rounded-xl p-6 flex flex-col gap-4 border border-slate-700 animate-pulse">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-slate-700 rounded-lg" />
          <div className="h-5 bg-slate-700 rounded w-32" />
        </div>
        <div className="h-8 bg-slate-700 rounded w-24" />
        <div className="h-4 bg-slate-700 rounded w-40" />
      </div>
    )
  }

  const { successful, total, lastPolledAt } = data
  const status = getStatus(successful, total)

  // Colour mappings for the indicator dot and progress bar
  const statusStyles = {
    green: {
      dot: 'bg-green-500',
      bar: 'bg-green-500',
      text: 'text-green-400',
      label: 'All systems nominal',
    },
    amber: {
      dot: 'bg-amber-400',
      bar: 'bg-amber-400',
      text: 'text-amber-400',
      label: 'Partial success',
    },
    red: {
      dot: 'bg-red-500',
      bar: 'bg-red-500',
      text: 'text-red-400',
      label: 'Degraded performance',
    },
    unknown: {
      dot: 'bg-slate-500',
      bar: 'bg-slate-500',
      text: 'text-slate-400',
      label: 'No data',
    },
  }

  const styles = statusStyles[status]
  const percentage = total > 0 ? Math.round((successful / total) * 100) : 0

  return (
    <div className="bg-slate-800 rounded-xl p-6 flex flex-col gap-4 border border-slate-700">
      {/* Header row: icon + title + status dot */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-2xl">{icon}</span>
          <span className="text-slate-300 font-semibold text-sm uppercase tracking-wider">
            {title}
          </span>
        </div>
        {/* Animated status indicator dot */}
        <div className="flex items-center gap-2">
          <span className={`w-3 h-3 rounded-full ${styles.dot} ${status === 'green' ? 'animate-pulse' : ''}`} />
          <span className={`text-xs font-medium ${styles.text}`}>{styles.label}</span>
        </div>
      </div>

      {/* Main count */}
      <div className="flex items-baseline gap-1">
        <span className="text-4xl font-bold text-slate-100">{successful}</span>
        <span className="text-xl text-slate-400">/ {total}</span>
        <span className="text-slate-500 text-sm ml-1">polled successfully</span>
      </div>

      {/* Progress bar */}
      <div className="w-full bg-slate-700 rounded-full h-2">
        <div
          className={`h-2 rounded-full transition-all duration-700 ${styles.bar}`}
          style={{ width: `${percentage}%` }}
        />
      </div>

      {/* Last polled timestamp */}
      <p className="text-xs text-slate-500">
        Last polled:{' '}
        <span className="text-slate-400 font-mono">{formatLastPolled(lastPolledAt)}</span>
      </p>
    </div>
  )
}

/**
 * SummaryCards — two cards showing device and meter polling status.
 * Auto-refreshes every 30 seconds. Shows loading skeleton on first load
 * and an error state if the API call fails.
 */
export default function SummaryCards() {
  const [summary, setSummary] = useState(null)        // null = not yet loaded
  const [error, setError] = useState(null)            // error message string

  const loadSummary = async () => {
    try {
      const data = await fetchSummary()
      setSummary(data.summary)
      setError(null)
    } catch (err) {
      setError('Unable to fetch polling status')
    }
  }

  useEffect(() => {
    // Fetch immediately on mount, then every 30 seconds
    loadSummary()
    const interval = setInterval(loadSummary, 30000)
    // Cleanup interval on unmount to prevent memory leaks
    return () => clearInterval(interval)
  }, [])

  if (error) {
    return (
      <div className="bg-red-900/30 border border-red-700 rounded-xl p-6 text-red-300 text-sm">
        <span className="font-semibold">Error: </span>{error}
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <StatusCard
        title="Devices"
        icon="⚡"
        data={summary?.devices ?? null}
      />
      <StatusCard
        title="Meters"
        icon="📊"
        data={summary?.meters ?? null}
      />
    </div>
  )
}
