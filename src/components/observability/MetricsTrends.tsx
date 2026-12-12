import { useMemo, useState } from 'react'
import type { DayAggregatedMetrics } from '@/types/os'
import { count, dailyRuns, dailySessions, duration, latencySeries, numeric, records, runColors, tokenColors } from './metricsData'
import styles from './metrics.module.css'

const charts = [
  { id: 'runs', label: 'Runs' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'latency', label: 'Latency P50 · P95' }
] as const

const legends = {
  runs: ['Agent', 'Team', 'Workflow'].map((label, index) => ({ label, color: runColors[index] })),
  tokens: ['Input', 'Output', 'Unattributed total', 'Total not returned'].map((label, index) => ({ label, color: tokenColors[index] ?? '#f4d38c' })),
  latency: latencySeries.map(({ name, color }) => ({ label: name, color }))
}
const MS_PER_DAY = 86_400_000
const PLOT_HEIGHT = 170

type Chart = (typeof charts)[number]['id']
type Point = {
  date: string
  values: (number | null)[]
  total: number | null
}

function chartPoints(
  chart: Chart,
  days: string[],
  daily: Map<string, DayAggregatedMetrics>,
  timings: Map<string, Record<string, unknown>>
): Point[] {
  return days.map((date) => {
    const row = daily.get(date)
    if (chart === 'latency') {
      const measured = timings.get(date)
      const measuredRuns = numeric(measured?.runs_count)
      const values = latencySeries.map(({ key }) => {
        if (measuredRuns === 0 || (measuredRuns === null && row && dailyRuns(row) === 0)) return null
        return numeric(measured?.[key])
      })
      return { date, values, total: null }
    }
    if (chart === 'tokens') {
      const token = row?.token_metrics
      const values = [numeric(token?.input_tokens), numeric(token?.output_tokens)]
      const total = numeric(token?.total_tokens)
      if (total !== null) values.push(Math.max(0, total - (values[0] ?? 0) - (values[1] ?? 0)))
      return { date, values, total }
    }
    return {
      date,
      values: row ? [row.agent_runs_count, row.team_runs_count, row.workflow_runs_count] : [],
      total: row ? dailyRuns(row) : null
    }
  })
}

function LatencyLines({ points, max, selectedDate }: { points: Point[]; max: number; selectedDate: string }) {
  const width = points.length * 62
  const x = (index: number) => (index + 0.5) * 62
  const y = (ms: number) => PLOT_HEIGHT - ms / max * PLOT_HEIGHT
  const marker = x(points.findIndex((point) => point.date === selectedDate))
  return (
    <svg
      className={styles.latencyLines}
      viewBox={`0 0 ${width} ${PLOT_HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line x1={marker} x2={marker} y1="0" y2={PLOT_HEIGHT} stroke="#0f766e" strokeDasharray="3 3" />
      {latencySeries.map(({ key, color }, series) => (
        <g key={key}>
          {points.map(({ date, values }, index) => {
            const value = values[series]
            if (value === null) return null
            const previous = points[index - 1]
            const last = previous?.values[series]
            const adjacent = previous && Date.parse(date) - Date.parse(previous.date) === MS_PER_DAY
            return (
              <g key={date}>
                {adjacent && last != null && (
                  <line x1={x(index - 1)} x2={x(index)} y1={y(last)} y2={y(value)} stroke={color} strokeWidth="2" />
                )}
                <circle cx={x(index)} cy={y(value)} r="3.5" fill={color} />
              </g>
            )
          })}
        </g>
      ))}
    </svg>
  )
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const labelCount = (value: number) => compact.format(value)

function Plot({
  chart, points, selectedDate, onSelect
}: {
  chart: Chart
  points: Point[]
  selectedDate: string
  onSelect: (date: string) => void
}) {
  const isLatency = chart === 'latency'
  const maxValue = points.reduce((max, point) => (
    isLatency ? Math.max(max, ...point.values.map((value) => value ?? 0)) : Math.max(max, point.total ?? 0)
  ), 0)
  const minScale = isLatency ? 1000 : 2
  const max = Math.max(minScale, Math.ceil(maxValue * 1.08 / minScale) * minScale)
  return (
    <>
      <ul className={styles.legend}>
        {legends[chart].map(({ label, color }) => (
          <li key={label}><i aria-hidden="true" style={{ background: color }} />{label}</li>
        ))}
      </ul>
      <div className={styles.plotFrame}>
        <div className={styles.axis} aria-hidden="true">
          {[max, max / 2, 0].map((value) => <span key={value}>{isLatency ? duration(value) : labelCount(value)}</span>)}
        </div>
        <div className={styles.plotViewport}>
          <div className={styles.plotColumns} style={{ minWidth: points.length * 51 }}>
            {isLatency && <LatencyLines points={points} max={max} selectedDate={selectedDate} />}
            {points.map(({ date, values, total }) => {
              const label = isLatency
                ? `P50 ${duration(values[0])}, P95 ${duration(values[1])}`
                : `${count(total)} ${chart}`
              const colors = chart === 'runs' ? runColors : tokenColors
              return (
                <button
                  key={date}
                  type="button"
                  aria-label={`${date}, ${label}`}
                  title={`${date} · ${label}`}
                  aria-pressed={date === selectedDate}
                  className={styles.plotColumn}
                  onClick={() => onSelect(date)}
                >
                  <span className={styles.plotColumnBody} aria-hidden="true">
                    {!isLatency && (
                      <>
                        <span className={total === null ? styles.missingLabel : styles.plotValue}>{total === null ? 'Missing' : labelCount(total)}</span>
                        <span className={total === null ? styles.missingBar : styles.stack} style={{ height: total ? `${total / max * 100}%` : '3px' }}>
                          {total !== null && values.map((value, index) => (
                            <i key={colors[index]} style={{ flexBasis: total ? `${Math.min(100, Math.max(0, value ?? 0) / total * 100)}%` : '0%', background: colors[index] }} />
                          ))}
                        </span>
                      </>
                    )}
                  </span>
                  <span className={styles.plotDate} aria-hidden="true">{date.slice(5)}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </>
  )
}

export default function MetricsTrends({
  rows, latency, latencyLoading, latencyError, selected, onSelect, onTraces
}: {
  rows: DayAggregatedMetrics[]
  latency: Record<string, unknown> | null
  latencyLoading: boolean
  latencyError: string | null
  selected: string | null
  onSelect: (date: string) => void
  onTraces?: () => void
}) {
  const [chart, setChart] = useState<Chart>('runs')
  const daily = useMemo(() => new Map(rows.map((row) => [row.date, row])), [rows])
  const timings = useMemo(() => {
    const items = records(latency?.metrics)
    return new Map(items.flatMap((item) => (typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? [[item.date, item] as const] : [])))
  }, [latency])
  const days = chart === 'latency'
    ? [...new Set([...daily.keys(), ...timings.keys()])].sort()
    : [...daily.keys()]
  const selectedDate = selected && days.includes(selected) ? selected : days.at(-1)
  const row = selectedDate ? daily.get(selectedDate) : undefined
  const points = chartPoints(chart, days, daily, timings)
  const selectedPoint = points.find((point) => point.date === selectedDate)
  const hasLatency = points.some((point) => point.values.some((value) => value !== null))

  return (
    <section className={styles.card}>
      <header>
        <div>
          <h2>Daily trends</h2>
          <small>{chart === 'latency' ? 'GET /os/metrics/latency' : 'GET /metrics'} · UTC inclusive</small>
        </div>
        <div className={styles.quick} role="group" aria-label="Daily trend">
          {charts.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={chart === id} onClick={() => setChart(id)}>{label}</button>
          ))}
        </div>
      </header>
      {chart === 'latency' && latencyLoading ? <p role="status" className={styles.empty}>Loading daily latency…</p>
        : chart === 'latency' && latencyError ? <p className={styles.empty}>Daily latency is unavailable. Retry the latency endpoint below.</p>
        : chart === 'latency' && !hasLatency ? <p className={styles.empty}>No daily P50 or P95 latency was returned.</p>
        : selectedDate ? <Plot chart={chart} points={points} selectedDate={selectedDate} onSelect={onSelect} />
        : <p className={styles.empty}>No daily metrics returned for this range.</p>}
      {selectedDate && (
        <div className={styles.day} aria-live="polite">
          <b>{selectedDate} UTC</b>
          <span>Runs {row ? count(dailyRuns(row)) : 'Not returned'}</span>
          {row && <span>Agent {count(row.agent_runs_count)} · Team {count(row.team_runs_count)} · Workflow {count(row.workflow_runs_count)}</span>}
          <span>Sessions {row ? count(dailySessions(row)) : 'Not returned'}</span>
          <span>Tokens {count(row?.token_metrics?.total_tokens)}</span>
          {chart === 'latency' && <span>P50 {duration(selectedPoint?.values[0])} · P95 {duration(selectedPoint?.values[1])}</span>}
          {onTraces && <button type="button" onClick={onTraces}>Open Traces (existing filters)</button>}
        </div>
      )}
    </section>
  )
}
