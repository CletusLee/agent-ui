import type { DayAggregatedMetrics } from '@/types/os'

export const runColors = ['#0f766e', '#6d4ec2', '#b8731e']
export const tokenColors = ['#224fc4', '#7aa2f7', '#d6dfe6']
export const latencySeries = [
  { key: 'median_duration_ms', name: 'P50', color: '#0f766e' },
  { key: 'p95_duration_ms', name: 'P95', color: '#b8731e' }
] as const

export function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function count(value: unknown) {
  return numeric(value)?.toLocaleString() ?? 'Not returned'
}

export function duration(value: unknown) {
  const ms = numeric(value)
  if (ms === null) return 'Not returned'
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`
}

export function dailyRuns(row: DayAggregatedMetrics) {
  return row.agent_runs_count + row.team_runs_count + row.workflow_runs_count
}

export function dailySessions(row: DayAggregatedMetrics) {
  return row.agent_sessions_count + row.team_sessions_count + row.workflow_sessions_count
}

export function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)) : []
}

export function getFailureRateMetric(result: Record<string, unknown> | null) {
  const runs = numeric(result?.total_runs)
  const success = numeric(result?.success_rate)
  if (runs === 0) return { success: 'N/A', failure: 'N/A', detail: 'No runs were reported for this range.', highFailure: false }
  if (runs === null || runs < 0 || success === null || success < 0 || success > 100) {
    return { success: 'Not available', failure: 'Not available', detail: 'Requires a valid API success rate and run count.', highFailure: false }
  }
  const failure = 100 - success
  return { success: `${success.toFixed(1)}%`, failure: `${failure.toFixed(1)}%`, detail: `Based on ${count(runs)} operational runs.`, highFailure: failure >= 20 }
}
