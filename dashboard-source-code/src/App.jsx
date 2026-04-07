import SummaryCards from './components/SummaryCards.jsx'
import HistoricalChart from './components/HistoricalChart.jsx'

/**
 * App — root component and layout for the Trace Energy dashboard.
 *
 * Two sections:
 *   1. Summary cards — polling status for devices and meters (auto-refresh 30s)
 *   2. Historical chart — recharts ComposedChart for a selected device/meter + date
 *
 * Single page app — no routing needed.
 * Dark theme throughout using the colour palette from CLAUDE.md Section 10.
 */
export default function App() {
  return (
    // Full-page dark background
    <div className="min-h-screen bg-slate-900 text-slate-100">

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <header className="border-b border-slate-800 bg-slate-900/95 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          {/* Brand */}
          <div className="flex items-center gap-3">
            {/* Logo mark — stylised lightning bolt in a blue square */}
            <div className="w-9 h-9 bg-blue-600 rounded-lg flex items-center justify-center text-white font-bold text-lg select-none">
              ⚡
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-100 leading-none">
                Trace Energy
              </h1>
              <p className="text-xs text-slate-500 leading-none mt-0.5">
                Pipeline Monitoring Dashboard
              </p>
            </div>
          </div>

          {/* Live indicator */}
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
            <span className="text-xs text-slate-400">Live — refreshes every 30s</span>
          </div>
        </div>
      </header>

      {/* ── Main content ────────────────────────────────────────────────────── */}
      <main className="max-w-7xl mx-auto px-6 py-8 flex flex-col gap-10">

        {/* Section 1: Polling summary */}
        <section>
          <div className="flex items-center gap-3 mb-5">
            <div className="w-1 h-6 bg-blue-500 rounded-full" />
            <h2 className="text-base font-semibold text-slate-300 uppercase tracking-wider">
              Polling Status
            </h2>
          </div>
          <SummaryCards />
        </section>

        {/* Section 2: Historical chart */}
        <section>
          <div className="flex items-center gap-3 mb-5">
            <div className="w-1 h-6 bg-purple-500 rounded-full" />
            <h2 className="text-base font-semibold text-slate-300 uppercase tracking-wider">
              Historical Chart
            </h2>
          </div>
          <HistoricalChart />
        </section>

      </main>

      {/* ── Footer ──────────────────────────────────────────────────────────── */}
      <footer className="border-t border-slate-800 mt-10">
        <div className="max-w-7xl mx-auto px-6 py-4 text-xs text-slate-600 flex justify-between">
          <span>Trace Energy — Backend Developer Assessment</span>
          <span>Data pipeline polls every 5 minutes via BullMQ</span>
        </div>
      </footer>

    </div>
  )
}
