'use client'

import { useEffect, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ListChecks,
  RefreshCw,
  Search
} from 'lucide-react'
import {
  parseAsString,
  parseAsStringEnum,
  useQueryState
} from 'nuqs'

import { getEvaluationRunAPI, getEvaluationRunsAPI } from '@/api/os'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import { EvaluationRun, EvaluationRunsPage } from '@/types/os'

const EVALUATION_TYPES = ['accuracy', 'agent_as_judge', 'performance', 'reliability'] as const
const COMPONENT_TYPES = ['agent', 'team', 'workflow'] as const
const PAGE_SIZE = 10

const formatTimestamp = (value?: string | null) => {
  if (!value) return 'Not returned'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString()
}

const formatValue = (value: unknown) => {
  if (value === null || value === undefined || value === '') return 'Not returned'
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2) ?? 'Not returned'
}

const ErrorPanel = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
  <div className="min-w-0 rounded-xl border border-destructive/20 bg-destructive/5 p-4">
    <p className="break-words text-sm text-destructive">{message}</p>
    <Button type="button" variant="outline" size="sm" onClick={onRetry} className="mt-3">
      <RefreshCw className="size-3.5" /> Retry
    </Button>
  </div>
)

const JsonDetails = ({ label, value }: { label: string; value: unknown }) => (
  <details className="min-w-0 rounded-lg border border-primary/10 bg-background">
    <summary className="cursor-pointer break-words px-3 py-2 text-xs font-medium text-primary">
      {label}
    </summary>
    <pre className="max-h-80 min-w-0 overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 p-3 font-mono text-[10px] leading-5 text-muted">
      {formatValue(value)}
    </pre>
  </details>
)

const getComponentId = (run: EvaluationRun) =>
  run.agent_id || run.team_id || run.workflow_id || 'Not returned'

const getResultLabel = (run: EvaluationRun) => {
  const values = run.eval_data
  const status = values.eval_status ?? values.status
  const score = values.score ?? values.accuracy ?? values.performance
  const maxScore = values.max_score
  const scoreLabel = typeof values.score === 'number' && Number.isFinite(values.score) && typeof maxScore === 'number' && Number.isFinite(maxScore)
    ? `${values.score} / ${maxScore}`
    : score
  const parts = [
    typeof status === 'string' ? status : undefined,
    typeof scoreLabel === 'number' || typeof scoreLabel === 'string' ? `Score ${scoreLabel}` : undefined
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : 'Not returned'
}

const getRunName = (run: EvaluationRun) => run.name || run.evaluated_component_name || run.eval_type.replaceAll('_', ' ')

const getReportedText = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined

const EvaluationDetails = ({
  run,
  loading,
  error,
  onRetry
}: {
  run: EvaluationRun | null
  loading: boolean
  error: string | null
  onRetry: () => void
}) => (
  <aside aria-label="Evaluation detail" className="min-w-0 space-y-3 rounded-xl border border-border border-t-[3px] border-t-brand bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-muted">Evaluation inspector</h2>
      {run && <span className="rounded bg-accent px-2 py-0.5 text-xs font-medium text-brand">{run.eval_type.replaceAll('_', ' ')}</span>}
    </div>
    {loading ? (
      <div className="py-8 text-center text-sm text-muted">Loading evaluation detail…</div>
    ) : error ? (
      <ErrorPanel message={error} onRetry={onRetry} />
    ) : run ? (
      <div className="min-w-0 space-y-3">
        <div>
          <h3 className="break-words text-lg font-semibold leading-tight text-primary">{getRunName(run)}</h3>
          <p className="mt-1 break-all font-mono text-[11px] text-muted">{run.id}</p>
        </div>
        <dl className="divide-y divide-border border-y border-border text-xs">
          {([
            ['Component', run.evaluated_component_name || getComponentId(run)],
            ['Model', [run.model_provider, run.model_id].filter(Boolean).join(' · ') || 'Not returned'],
            ['Created', formatTimestamp(run.created_at)],
            ['Updated', formatTimestamp(run.updated_at)],
            ['Result', getResultLabel(run)]
          ] as const).map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-3 py-2">
              <dt className="shrink-0 text-muted">{label}</dt>
              <dd className="min-w-0 text-right font-medium text-primary [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        {([
          ['Explanation', getReportedText(run.eval_data.reason ?? run.eval_data.reasoning)],
          ['Expected output', getReportedText(run.eval_data.expected_output ?? run.eval_input?.expected_output)],
          ['Actual output', getReportedText(run.eval_data.actual_output ?? run.eval_input?.actual_output)]
        ] as const).map(([label, value]) => (
          <div key={label}>
            <h4 className="mb-1 text-xs font-semibold text-primary">{label}</h4>
            <p className={value ? 'whitespace-pre-wrap border-l-2 border-brand/40 bg-accent/60 px-3 py-2 text-sm text-primary [overflow-wrap:anywhere]' : 'text-xs text-muted'}>
              {value || 'Not returned'}
            </p>
          </div>
        ))}
        {run.eval_input != null && <JsonDetails label="Evaluation input" value={run.eval_input} />}
        <JsonDetails label="Evaluation result data" value={run.eval_data} />
      </div>
    ) : (
      <div className="rounded-lg border border-primary/10 p-4 text-sm text-muted">
        Select a run to inspect the API fields and result data.
      </div>
    )}
  </aside>
)

const EvaluationPanel = ({
  dbId,
  refreshKey,
  isEndpointActive,
  pageQuery,
  setPageQuery,
  runIdQuery,
  setRunIdQuery,
  onRetry
}: {
  dbId: string | null
  refreshKey: number
  isEndpointActive: boolean
  pageQuery: number
  setPageQuery: (page: number | null) => Promise<unknown>
  runIdQuery: string | null
  setRunIdQuery: (id: string | null) => Promise<unknown>
  onRetry: () => void
}) => {
  const { selectedEndpoint, authToken } = useStore()
  const [typeQuery, setTypeQuery] = useQueryState(
    'eval_type',
    parseAsStringEnum([...EVALUATION_TYPES])
  )
  const [componentTypeQuery, setComponentTypeQuery] = useQueryState(
    'eval_component_type',
    parseAsStringEnum([...COMPONENT_TYPES])
  )
  const [componentIdQuery, setComponentIdQuery] = useQueryState('eval_component_id', parseAsString)
  const [modelIdQuery, setModelIdQuery] = useQueryState('eval_model_id', parseAsString)
  const [componentIdInput, setComponentIdInput] = useState(componentIdQuery || '')
  const [modelIdInput, setModelIdInput] = useState(modelIdQuery || '')
  const [pageData, setPageData] = useState<EvaluationRunsPage | null>(null)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [detail, setDetail] = useState<EvaluationRun | null>(null)
  const [detailLoading, setDetailLoading] = useState(Boolean(runIdQuery))
  const [detailError, setDetailError] = useState<string | null>(null)
  const page = Math.max(1, pageQuery || 1)

  useEffect(() => {
    setComponentIdInput(componentIdQuery || '')
    setModelIdInput(modelIdQuery || '')
  }, [componentIdQuery, modelIdQuery])

  useEffect(() => {
    if (!isEndpointActive) {
      setPageData(null)
      setListError(null)
      setListLoading(false)
      return
    }
    const controller = new AbortController()
    setListLoading(true)
    setListError(null)
    setPageData(null)
    getEvaluationRunsAPI(
      selectedEndpoint,
      {
        dbId: dbId || undefined,
        page,
        limit: PAGE_SIZE,
        evalType: typeQuery || undefined,
        componentType: componentTypeQuery || undefined,
        componentId: componentIdQuery || undefined,
        modelId: modelIdQuery || undefined
      },
      authToken,
      controller.signal
    )
      .then((response) => {
        if (!controller.signal.aborted) setPageData(response)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setListError(reason instanceof Error ? reason.message : 'Unable to load AgentOS evaluation runs.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false)
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, dbId, page, typeQuery, componentTypeQuery, componentIdQuery, modelIdQuery, refreshKey])

  useEffect(() => {
    if (!isEndpointActive || !runIdQuery) {
      setDetail(null)
      setDetailError(null)
      setDetailLoading(false)
      return
    }
    const controller = new AbortController()
    setDetailLoading(true)
    setDetailError(null)
    setDetail(null)
    getEvaluationRunAPI(selectedEndpoint, runIdQuery, dbId || undefined, authToken, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setDetail(response)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setDetailError(reason instanceof Error ? reason.message : 'Unable to load evaluation detail.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, dbId, runIdQuery, refreshKey])

  const runs = pageData?.data || []
  const totalPages = Math.max(1, pageData?.meta.total_pages || 1)
  const totalCount = pageData?.meta.total_count ?? runs.length
  const applyFilters = () => {
    void setComponentIdQuery(componentIdInput.trim() || null)
    void setModelIdQuery(modelIdInput.trim() || null)
    void setPageQuery(1)
    void setRunIdQuery(null)
  }

  const clearFilters = () => {
    setComponentIdInput('')
    setModelIdInput('')
    void setTypeQuery(null)
    void setComponentTypeQuery(null)
    void setComponentIdQuery(null)
    void setModelIdQuery(null)
    void setPageQuery(1)
    void setRunIdQuery(null)
  }

  return (
    <div className="min-w-0 space-y-4">
      <form
        className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-4"
        onSubmit={(event) => {
          event.preventDefault()
          applyFilters()
        }}
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-[minmax(8rem,0.6fr)_minmax(8rem,0.8fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] xl:items-end">
          <label className="block min-w-0 text-[11px] font-medium text-muted">
            Evaluation type
            <select
              value={typeQuery || ''}
              onChange={(event) => {
                void setTypeQuery(event.target.value ? event.target.value as (typeof EVALUATION_TYPES)[number] : null)
                void setPageQuery(1)
                void setRunIdQuery(null)
              }}
              className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-xs text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="">Any type</option>
              {EVALUATION_TYPES.map((type) => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}
            </select>
          </label>
          <label className="block min-w-0 text-[11px] font-medium text-muted">
            Component type
            <select
              value={componentTypeQuery || ''}
              onChange={(event) => {
                const nextType = event.target.value ? event.target.value as (typeof COMPONENT_TYPES)[number] : null
                void setComponentTypeQuery(nextType)
                if (!nextType) {
                  setComponentIdInput('')
                  void setComponentIdQuery(null)
                }
                void setPageQuery(1)
                void setRunIdQuery(null)
              }}
              className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-xs text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="">Any component</option>
              {COMPONENT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
          <label className="block min-w-0 text-[11px] font-medium text-muted">
            Component ID
            <input
              value={componentIdInput}
              onChange={(event) => setComponentIdInput(event.target.value)}
              placeholder="Choose a component type"
              disabled={!componentTypeQuery}
              className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-xs font-normal text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
            />
          </label>
          <label className="block min-w-0 text-[11px] font-medium text-muted">
            Model ID
            <input
              value={modelIdInput}
              onChange={(event) => setModelIdInput(event.target.value)}
              placeholder="Filter by model"
              className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-xs font-normal text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </label>
          <div className="flex min-w-0 gap-2">
            <Button type="submit" variant="outline" className="h-10 min-w-0 flex-1 xl:flex-none">
              <Search className="size-3.5" /> Filter
            </Button>
            <Button type="button" variant="outline" className="h-10" onClick={clearFilters}>Clear</Button>
          </div>
        </div>
      </form>

      <div className="grid min-w-0 grid-cols-1 items-start gap-4 min-[1000px]:grid-cols-[minmax(0,1fr)_clamp(235px,22vw,314px)]">
        <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-primary">Evaluation runs</h2>
              {pageData && <p className="mt-0.5 text-xs text-muted">{totalCount} {totalCount === 1 ? 'run' : 'runs'}</p>}
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label="Refresh evaluation runs" onClick={onRetry}>
              <RefreshCw className="size-4" />
            </Button>
          </div>

          {listLoading ? (
            <div className="py-10 text-center text-sm text-muted">Loading evaluation runs…</div>
          ) : listError ? (
            <div className="p-4"><ErrorPanel message={listError} onRetry={onRetry} /></div>
          ) : runs.length === 0 ? (
            <div className="space-y-2 px-5 py-9 text-center text-sm text-muted">
              <ListChecks aria-hidden="true" className="mx-auto size-9 rounded-md bg-accent p-2 text-brand" />
              <p className="font-semibold text-primary">{typeQuery || componentTypeQuery || componentIdQuery || modelIdQuery ? 'No evaluation runs match these filters.' : 'No native evaluation runs for this database.'}</p>
              <p>AgentOS returned an empty result.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-background text-muted">
                  <tr>
                    {['Evaluation / Component', 'Type', 'Result', 'Created'].map((label) => (
                      <th key={label} scope="col" className="px-3 py-2.5 font-semibold">{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {runs.map((run) => (
                    <tr key={run.id} className={runIdQuery === run.id ? 'bg-accent/70' : 'hover:bg-background'}>
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          aria-pressed={runIdQuery === run.id}
                          onClick={() => void setRunIdQuery(run.id)}
                          className="text-left text-sm font-semibold text-brand underline-offset-2 hover:underline [overflow-wrap:anywhere]"
                        >
                          {getRunName(run)}
                        </button>
                        <p className="mt-0.5 text-muted [overflow-wrap:anywhere]">{run.evaluated_component_name || getComponentId(run)}</p>
                      </td>
                      <td className="px-3 py-2.5">{run.eval_type.replaceAll('_', ' ')}</td>
                      <td className="px-3 py-2.5 font-mono">{getResultLabel(run)}</td>
                      <td className="px-3 py-2.5 text-muted">{formatTimestamp(run.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pageData && !listError && (
            <div className="flex min-w-0 items-center justify-between gap-2 border-t border-border p-2">
              <Button type="button" variant="ghost" size="sm" disabled={page <= 1} onClick={() => void setPageQuery(Math.max(1, page - 1))}>
                <ChevronLeft className="size-3.5" /> Previous
              </Button>
              <span className="text-[10px] text-muted">Page {pageData.meta.page || page} of {totalPages}</span>
              <Button type="button" variant="ghost" size="sm" disabled={page >= totalPages} onClick={() => void setPageQuery(page + 1)}>
                Next <ChevronRight className="size-3.5" />
              </Button>
            </div>
          )}
        </section>

        {(runs.length > 0 || runIdQuery) && <EvaluationDetails run={detail} loading={detailLoading} error={detailError} onRetry={onRetry} />}
      </div>
    </div>
  )
}

export default EvaluationPanel
