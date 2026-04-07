import { useState, useRef, useEffect } from 'react'
import {
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Brush,
} from 'recharts'
import { fetchHistorical } from '../api/client.js'
import DeviceMeterSelector from './DeviceMeterSelector.jsx'
import LoadingSpinner from './LoadingSpinner.jsx'

// ─────────────────────────────────────────────────────────────────────────────
// Colour palette
//
// The key design rule: bars and their paired line must use CONTRASTING colours,
// not just different shades of the same colour. This makes it immediately obvious
// which series is raw (bars) and which is interpolated (line) without having to
// read the legend.
//
// Device:
//   Raw bars     → indigo-400  (soft blue-purple)
//   Resampled line → amber-400  (gold — completely different hue, pops on dark bg)
//
// Meter import:
//   Raw bars     → sky-400     (light blue)
//   Resampled line → emerald-400 (green — clearly different hue)
//
// Meter export:
//   Raw bars     → orange-400  (warm orange)
//   Resampled line → pink-400   (pink/rose — clearly different hue)
// ─────────────────────────────────────────────────────────────────────────────
const COLORS = {
  deviceRaw:        '#818cf8',  // indigo-400
  deviceResampled:  '#fbbf24',  // amber-400

  importRaw:        '#38bdf8',  // sky-400
  importResampled:  '#4ade80',  // emerald-400

  exportRaw:        '#fb923c',  // orange-400
  exportResampled:  '#f472b6',  // pink-400
}

// ─────────────────────────────────────────────────────────────────────────────
// Data transformation helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Transform a meter API response into the flat array recharts expects.
 * Input: { import: { raw, resampled }, export: { raw, resampled } }
 * Output: [{ slot: 'HH:MM', importRaw, importResampled, exportRaw, exportResampled }]
 */
function transformMeterData(data) {
  const source = data.import?.raw || data.export?.raw || []
  return source.map((item, i) => ({
    slot: item.slot.substring(11, 16),   // "2026-04-06T09:05:00.000Z" → "09:05"
    importRaw:       data.import?.raw[i]?.value       ?? null,
    importResampled: data.import?.resampled[i]?.value ?? null,
    exportRaw:       data.export?.raw[i]?.value       ?? null,
    exportResampled: data.export?.resampled[i]?.value ?? null,
  }))
}

/**
 * Transform a device API response into the flat array recharts expects.
 * Input: { raw, resampled, metric, unit }
 * Output: [{ slot: 'HH:MM', deviceRaw, deviceResampled }]
 */
function transformDeviceData(data) {
  return (data.raw || []).map((item, i) => ({
    slot:            item.slot.substring(11, 16),
    deviceRaw:       data.raw[i]?.value       ?? null,
    deviceResampled: data.resampled[i]?.value ?? null,
  }))
}

// ─────────────────────────────────────────────────────────────────────────────
// Custom tooltip — shows time slot and all non-null series values
// ─────────────────────────────────────────────────────────────────────────────
function CustomTooltip({ active, payload, label, yUnit }) {
  if (!active || !payload || payload.length === 0) return null
  const valid = payload.filter((p) => p.value !== null && p.value !== undefined)
  if (valid.length === 0) return null

  return (
    <div className="bg-slate-900 border border-slate-600 rounded-lg px-4 py-3 text-sm shadow-xl min-w-48">
      <p className="text-slate-400 font-mono text-xs mb-2">{label}</p>
      {valid.map((entry) => (
        <div key={entry.dataKey} className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            {/* Square swatch for bars, line swatch for lines */}
            <span
              className="inline-block w-3 h-3 rounded-sm flex-shrink-0"
              style={{ backgroundColor: entry.color }}
            />
            <span className="text-slate-400 text-xs">{entry.name}</span>
          </div>
          <span className="text-slate-100 font-mono font-semibold text-xs">
            {typeof entry.value === 'number' ? entry.value.toFixed(4) : entry.value}
            <span className="text-slate-500 font-normal ml-1">{yUnit}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// X-axis tick formatter — only shows a label every 12th slot (once per hour)
// to prevent 288 overlapping labels.
// ─────────────────────────────────────────────────────────────────────────────
function xAxisTickFormatter(value, index) {
  if (index % 12 === 0) return value
  return ''
}

// ─────────────────────────────────────────────────────────────────────────────
// ChartArea — the actual recharts chart.
//
// Zoom works two ways:
//   1. Drag the Brush handles at the bottom (recharts built-in)
//   2. Scroll wheel / touchpad pinch over the chart area (custom)
//
// Both methods control the same brushRange state, so they stay in sync.
// When chartKey changes (new data or Reset Zoom) this component re-mounts,
// resetting brushRange to the full 288-slot range.
// ─────────────────────────────────────────────────────────────────────────────
function ChartArea({ chartData, type, yLabel }) {
  const totalSlots = chartData?.length ?? 0

  // brushRange drives both the Brush component and wheel zoom
  const [brushRange, setBrushRange] = useState({
    startIndex: 0,
    endIndex: totalSlots - 1,
  })

  // Ref mirror of brushRange so the wheel handler always reads the latest value
  // without needing to be re-registered every time the state changes
  const brushRangeRef = useRef(brushRange)
  brushRangeRef.current = brushRange

  // Ref for the chart wrapper div — the wheel listener is attached here so
  // scrolling only zooms when the mouse is over the chart, not the whole page
  const containerRef = useRef(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const handleWheel = (e) => {
      // Prevent the page from scrolling while the user zooms the chart
      e.preventDefault()

      const { startIndex, endIndex } = brushRangeRef.current
      const currentRange = endIndex - startIndex

      // Zoom step = 12% of the currently visible range, minimum 1 slot
      const step = Math.max(1, Math.round(currentRange * 0.12))

      if (e.deltaY < 0) {
        // ── Scroll up / pinch out → zoom in (shrink visible window) ──
        const newStart = startIndex + step
        const newEnd   = endIndex   - step
        // Don't zoom in past 12 slots (1 hour) so the chart remains readable
        if (newEnd - newStart >= 11) {
          setBrushRange({ startIndex: newStart, endIndex: newEnd })
        }
      } else {
        // ── Scroll down / pinch in → zoom out (expand visible window) ──
        setBrushRange({
          startIndex: Math.max(0, startIndex - step),
          endIndex:   Math.min(totalSlots - 1, endIndex + step),
        })
      }
    }

    // { passive: false } is required so we can call e.preventDefault()
    container.addEventListener('wheel', handleWheel, { passive: false })
    return () => container.removeEventListener('wheel', handleWheel)
  }, [totalSlots])   // re-register only if the dataset size changes

  if (!chartData || totalSlots === 0) {
    return (
      <div className="flex items-center justify-center h-72 text-slate-500 text-sm">
        No data available for this date
      </div>
    )
  }

  return (
    // containerRef captures wheel events; the div also provides a stable DOM target
    <div ref={containerRef}>
    <ResponsiveContainer width="100%" height={440}>
      <ComposedChart
        data={chartData}
        margin={{ top: 10, right: 24, left: 10, bottom: 40 }}
      >
        <CartesianGrid strokeDasharray="3 3" stroke="#1e3a5f" opacity={0.6} />

        {/* X axis: HH:MM — only every 12th label (hourly) */}
        <XAxis
          dataKey="slot"
          tickFormatter={xAxisTickFormatter}
          tick={{ fill: '#94a3b8', fontSize: 11 }}
          axisLine={{ stroke: '#475569' }}
          tickLine={{ stroke: '#475569' }}
          interval={0}
        />

        {/* Y axis with unit */}
        <YAxis
          tick={{ fill: '#94a3b8', fontSize: 11 }}
          axisLine={{ stroke: '#475569' }}
          tickLine={{ stroke: '#475569' }}
          label={{
            value: yLabel,
            angle: -90,
            position: 'insideLeft',
            fill: '#64748b',
            fontSize: 12,
            dx: -4,
          }}
        />

        <Tooltip content={<CustomTooltip yUnit={yLabel} />} />

        <Legend
          wrapperStyle={{ paddingTop: '8px', fontSize: '12px', color: '#94a3b8' }}
          formatter={(value, entry) => (
            // Append a type badge to the legend label so raw vs interpolated
            // is obvious even before looking at the chart
            <span style={{ color: entry.color }}>
              {value}
            </span>
          )}
        />

        {type === 'meter' ? (
          <>
            {/* ── Import ── */}
            {/* Raw bars: sky-blue, semi-transparent so lines remain visible on top */}
            <Bar
              dataKey="importRaw"
              name="Import — Raw (bars)"
              fill={COLORS.importRaw}
              opacity={0.45}
              isAnimationActive={false}
              maxBarSize={4}
            />
            {/* Resampled line: emerald-green — contrasts strongly with sky-blue bars */}
            <Line
              dataKey="importResampled"
              name="Import — Interpolated (line)"
              stroke={COLORS.importResampled}
              strokeWidth={2.5}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />

            {/* ── Export ── */}
            {/* Raw bars: orange */}
            <Bar
              dataKey="exportRaw"
              name="Export — Raw (bars)"
              fill={COLORS.exportRaw}
              opacity={0.45}
              isAnimationActive={false}
              maxBarSize={4}
            />
            {/* Resampled line: pink — contrasts strongly with orange bars */}
            <Line
              dataKey="exportResampled"
              name="Export — Interpolated (line)"
              stroke={COLORS.exportResampled}
              strokeWidth={2.5}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          </>
        ) : (
          <>
            {/* Raw bars: indigo */}
            <Bar
              dataKey="deviceRaw"
              name="Raw Readings (bars)"
              fill={COLORS.deviceRaw}
              opacity={0.45}
              isAnimationActive={false}
              maxBarSize={4}
            />
            {/* Resampled line: amber/gold — contrasts strongly with indigo bars */}
            <Line
              dataKey="deviceResampled"
              name="Interpolated (line)"
              stroke={COLORS.deviceResampled}
              strokeWidth={2.5}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          </>
        )}

        {/*
          Brush — zoom scrubber at the bottom of the chart.
          startIndex / endIndex are controlled by brushRange state, so drag
          handles and scroll wheel both update the same window.
          onChange keeps the state in sync when the user drags the handles.
        */}
        <Brush
          dataKey="slot"
          height={28}
          stroke="#475569"
          fill="#0f172a"
          travellerWidth={8}
          tickFormatter={xAxisTickFormatter}
          startIndex={brushRange.startIndex}
          endIndex={brushRange.endIndex}
          onChange={({ startIndex, endIndex }) =>
            setBrushRange({ startIndex, endIndex })
          }
        />
      </ComposedChart>
    </ResponsiveContainer>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// HistoricalChart — main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * HistoricalChart — contains the DeviceMeterSelector controls and the chart.
 *
 * chartKey increments on every new data load AND on manual Reset Zoom click.
 * This causes ChartArea to re-mount, which resets the Brush scrubber back to
 * the full 288-slot range.
 */
export default function HistoricalChart() {
  const [chartState, setChartState] = useState({
    status: 'idle',   // 'idle' | 'loading' | 'success' | 'error' | 'nodata'
    chartData: null,
    type: null,
    yLabel: '',
    meta: null,
    errorMessage: '',
  })

  // Incremented on new load or Reset Zoom — causes ChartArea to re-mount
  const [chartKey, setChartKey] = useState(0)

  const handleLoad = async ({ type, id, consumerId, date }) => {
    setChartState({
      status: 'loading',
      chartData: null,
      type,
      yLabel: '',
      meta: null,
      errorMessage: '',
    })

    try {
      const response = await fetchHistorical({ type, id, consumerId, date })

      if (!response.data) {
        setChartState((prev) => ({ ...prev, status: 'nodata' }))
        return
      }

      let chartData, yLabel
      if (type === 'meter') {
        chartData = transformMeterData(response.data)
        yLabel = 'kWh'
      } else {
        chartData = transformDeviceData(response.data)
        yLabel = response.data.unit || 'kW'
      }

      // Increment chartKey so ChartArea re-mounts with Brush reset to full range
      setChartKey((k) => k + 1)
      setChartState({
        status: 'success',
        chartData,
        type,
        yLabel,
        meta: response.meta || null,
        errorMessage: '',
      })
    } catch (err) {
      setChartState((prev) => ({
        ...prev,
        status: 'error',
        errorMessage: 'Failed to load historical data. Please try again.',
      }))
    }
  }

  const { status, chartData, type, yLabel, meta, errorMessage } = chartState

  return (
    <div className="bg-slate-800 rounded-xl border border-slate-700 p-6 flex flex-col gap-6">
      {/* Section header */}
      <div>
        <h2 className="text-lg font-semibold text-slate-100">Historical Data</h2>
        <p className="text-sm text-slate-500 mt-1">
          Select a device or meter and a date. Drag the scrubber handles at the bottom of the chart to zoom in.
        </p>
      </div>

      {/* Controls */}
      <DeviceMeterSelector onLoad={handleLoad} />

      {/* Meta info + Reset Zoom button row */}
      {status === 'success' && (
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-700 pt-4">
          {/* Meta info */}
          <div className="flex flex-wrap gap-4 text-xs text-slate-500">
            {meta && (
              <>
                <span>
                  Type: <span className="text-slate-300 font-medium capitalize">{meta.type}</span>
                </span>
                <span>
                  ID: <span className="text-slate-300 font-mono">{meta.id}</span>
                </span>
                <span>
                  Date: <span className="text-slate-300 font-mono">{meta.date}</span>
                </span>
                {meta.rawReadingsCount !== undefined && (
                  <span>
                    Raw readings:{' '}
                    <span className="text-slate-300 font-medium">{meta.rawReadingsCount}</span>
                    <span className="text-slate-600"> / 288 slots</span>
                  </span>
                )}
              </>
            )}
          </div>

          {/* Reset Zoom — increments chartKey, causing ChartArea to re-mount */}
          <button
            onClick={() => setChartKey((k) => k + 1)}
            className="text-xs text-slate-400 hover:text-slate-100 border border-slate-600 hover:border-slate-400 rounded-lg px-3 py-1.5 transition-colors duration-150"
          >
            Reset Zoom
          </button>
        </div>
      )}

      {/* Chart area */}
      <div className="min-h-72">
        {status === 'idle' && (
          <div className="flex items-center justify-center h-72 text-slate-600 text-sm border-2 border-dashed border-slate-700 rounded-lg">
            Select a device or meter above — chart will load automatically
          </div>
        )}

        {status === 'loading' && (
          <LoadingSpinner message="Fetching historical data..." />
        )}

        {status === 'error' && (
          <div className="flex items-center justify-center h-72 text-red-400 text-sm">
            {errorMessage}
          </div>
        )}

        {status === 'nodata' && (
          <div className="flex items-center justify-center h-72 text-slate-500 text-sm border-2 border-dashed border-slate-700 rounded-lg">
            No data available for this date
          </div>
        )}

        {status === 'success' && (
          // key={chartKey} causes a full re-mount on new data load or Reset Zoom,
          // which resets the Brush scrubber back to the full 288-slot range
          <ChartArea key={chartKey} chartData={chartData} type={type} yLabel={yLabel} />
        )}
      </div>

      {/* Zoom hint — only shown when chart is visible */}
      {status === 'success' && (
        <p className="text-xs text-slate-600 text-center -mt-2">
          Drag the handles on the scrubber below the chart to zoom into a time range
        </p>
      )}
    </div>
  )
}
