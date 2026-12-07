'use client'

import { useEffect, useMemo, useState } from 'react'
import { parseAsString, useQueryState } from 'nuqs'
import { ExternalLink, RefreshCw } from 'lucide-react'

import {
  getFactoryExperimentRunAPI,
  getFactoryExperimentRunsAPI
} from '@/api/os'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import {
  FactoryExperimentCase,
  FactoryExperimentRun,
  FactoryExperimentRunDetail
} from '@/types/os'

type Variant = 'A' | 'B'

type ExperimentScope = {
  key: string
  label: string
  runs: FactoryExperimentRun[]
}

const readString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined

const runVariant = (run: FactoryExperimentRun): Variant | undefined => {
  const metadataVariant = readString(run.metadata.variant)
  if (metadataVariant === 'A' || metadataVariant === 'B') return metadataVariant
  const match = run.name.match(/-(A|B)-/)
  return match?.[1] as Variant | undefined
}

const getRunScope = (run: FactoryExperimentRun) => {
  const target = readString(run.metadata.target) || 'unknown target'
  const dimension = readString(run.metadata.dimension) || 'unknown dimension'
  const split = readString(run.metadata.split) || 'unknown split'
  const agentId = readString(run.metadata.agent_id) || ''
  return {
    key: JSON.stringify([run.dataset_id, target, dimension, split, agentId]),
    label: [run.dataset_name, target, dimension, split, agentId]
      .filter(Boolean)
      .join(' · ')
  }
}

const formatValue = (value: unknown) => {
  if (value === undefined || value === null) return 'Not returned'
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) || 'Not returned'
}

const formatTimestamp = (value?: string | null) => {
  if (!value) return 'Not returned'
  const timestamp = new Date(value)
  return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString()
}

const JsonDisclosure = ({ label, value }: { label: string; value: unknown }) => (
  <details className="min-w-0 rounded-lg border border-primary/10 bg-background">
    <summary className="cursor-pointer break-words px-3 py-2 text-xs font-medium text-primary">
      {label}
    </summary>
    <pre className="max-h-72 min-w-0 overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 p-3 font-mono text-[10px] leading-5 text-muted">
      {formatValue(value)}
    </pre>
  </details>
)

const ErrorPanel = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
  <div className="min-w-0 rounded-xl border border-destructive/20 bg-destructive/5 p-4">
    <p className="break-words text-sm text-destructive">{message}</p>
    <Button type="button" variant="outline" size="sm" onClick={onRetry} className="mt-3">
      <RefreshCw className="size-3.5" /> Retry
    </Button>
  </div>
)

const AgnoRunLink = ({ item }: { item: FactoryExperimentCase }) => {
  if (!item.agno_run_id || !item.session_id || !item.component_type || !item.component_id) {
    return null
  }

  const query = new URLSearchParams({
    view: 'runs',
    session_type: item.component_type,
    component_id: item.component_id,
    session_id: item.session_id,
    run_id: item.agno_run_id
  })

  return (
    <a href={`/?${query.toString()}`} className="text-[10px] font-medium text-primary underline underline-offset-2">
      View AgentOS run
    </a>
  )
}

const RunSide = ({
  label,
  run,
  item,
  error,
  onRetry
}: {
  label: Variant
  run?: FactoryExperimentRun
  item?: FactoryExperimentCase
  error?: string | null
  onRetry: () => void
}) => (
  <section className="min-w-0 space-y-2 rounded-xl border border-primary/10 bg-background p-3">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <h4 className="text-[10px] font-semibold uppercase tracking-wide text-primary">Variant {label}</h4>
      {item?.trace_url && (
        <a
          href={item.trace_url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[10px] font-medium text-primary underline underline-offset-2"
        >
          Langfuse trace <ExternalLink className="size-3" />
        </a>
      )}
    </div>
    {error ? (
      <ErrorPanel message={error} onRetry={onRetry} />
    ) : !run ? (
      <p className="text-xs text-muted">No {label} run is available for this comparison scope.</p>
    ) : !item ? (
      <p className="text-xs text-muted">This dataset item is missing from the selected {label} run.</p>
    ) : (
      <div className="min-w-0 space-y-2">
        {item.status && <p className="text-[10px] text-muted">Run status: {item.status}</p>}
        {item.scores.length > 0 ? (
          <div className="space-y-2">
            {item.scores.map((score) => (
              <div key={score.id} className="rounded-lg border border-primary/10 bg-primaryAccent/20 p-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                  <span className="font-medium text-primary">{score.name}</span>
                  <span className="font-mono text-primary">{String(score.value)}</span>
                </div>
                {score.comment && <p className="mt-1 whitespace-pre-wrap break-words text-[10px] leading-4 text-muted">{score.comment}</p>}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[10px] text-muted">No score was returned for this item.</p>
        )}
        <JsonDisclosure label={`${label} actual output`} value={item.actual_output} />
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <AgnoRunLink item={item} />
          {item.trace_id && <span className="break-all font-mono text-[9px] text-muted">Trace {item.trace_id}</span>}
        </div>
      </div>
    )}
  </section>
)

const getCaseLabel = (item: FactoryExperimentCase, index: number) => {
  const workId = readString(item.metadata.work_id)
  const scenario = readString(item.metadata.scenario)
  const split = readString(item.metadata.split)
  const label = [workId, scenario, split].filter(Boolean).join(' · ')
  return label || `Dataset item ${index + 1} · ${item.dataset_item_id}`
}

const ExperimentComparePanel = ({ refreshKey }: { refreshKey: number }) => {
  const { selectedEndpoint, authToken, isEndpointActive } = useStore()
  const [selectedRunAQuery, setSelectedRunAQuery] = useQueryState('experiment_a', parseAsString)
  const [selectedRunBQuery, setSelectedRunBQuery] = useQueryState('experiment_b', parseAsString)
  const [runsPage, setRunsPage] = useState<FactoryExperimentRun[]>([])
  const [runsMeta, setRunsMeta] = useState<{ dataset_count: number; truncated: boolean } | null>(null)
  const [runsLoading, setRunsLoading] = useState(false)
  const [runsError, setRunsError] = useState<string | null>(null)
  const [runsRetry, setRunsRetry] = useState(0)
  const [selectedScopeKey, setSelectedScopeKey] = useState('')
  const [runA, setRunA] = useState<FactoryExperimentRunDetail | null>(null)
  const [runB, setRunB] = useState<FactoryExperimentRunDetail | null>(null)
  const [runAError, setRunAError] = useState<string | null>(null)
  const [runBError, setRunBError] = useState<string | null>(null)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailRetry, setDetailRetry] = useState(0)

  useEffect(() => {
    if (!isEndpointActive) {
      setRunsPage([])
      setRunsMeta(null)
      setRunsError(null)
      setRunsLoading(false)
      return
    }

    const controller = new AbortController()
    setRunsLoading(true)
    setRunsError(null)
    getFactoryExperimentRunsAPI(selectedEndpoint, authToken, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return
        setRunsPage(response.data)
        setRunsMeta({
          dataset_count: response.meta.dataset_count,
          truncated: response.meta.truncated
        })
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setRunsError(reason instanceof Error ? reason.message : 'Unable to load Langfuse dataset runs.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setRunsLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, refreshKey, runsRetry])

  const scopes = useMemo<ExperimentScope[]>(() => {
    const scopeMap = new Map<string, ExperimentScope>()
    for (const run of runsPage) {
      const scope = getRunScope(run)
      const current = scopeMap.get(scope.key) || { ...scope, runs: [] }
      current.runs.push(run)
      scopeMap.set(scope.key, current)
    }
    return Array.from(scopeMap.values())
      .map((scope) => ({
        ...scope,
        runs: [...scope.runs].sort((left, right) =>
          new Date(right.created_at).getTime() - new Date(left.created_at).getTime()
        )
      }))
      .sort((left, right) => left.label.localeCompare(right.label))
  }, [runsPage])

  const queriedRunA = runsPage.find((run) => run.id === selectedRunAQuery)
  const queriedRunB = runsPage.find((run) => run.id === selectedRunBQuery)
  const inferredScopeKey =
    (queriedRunA && getRunScope(queriedRunA).key) ||
    (queriedRunB && getRunScope(queriedRunB).key) ||
    scopes[0]?.key ||
    ''
  const scopeKey = selectedScopeKey && scopes.some((scope) => scope.key === selectedScopeKey)
    ? selectedScopeKey
    : inferredScopeKey
  const selectedRunA = queriedRunA && getRunScope(queriedRunA).key === scopeKey && runVariant(queriedRunA) === 'A'
    ? queriedRunA
    : undefined
  const selectedRunB = queriedRunB && getRunScope(queriedRunB).key === scopeKey && runVariant(queriedRunB) === 'B'
    ? queriedRunB
    : undefined
  const availableRunsA = useMemo(
    () => runsPage.filter((run) => getRunScope(run).key === scopeKey && runVariant(run) === 'A'),
    [runsPage, scopeKey]
  )
  const availableRunsB = useMemo(
    () => runsPage.filter((run) => getRunScope(run).key === scopeKey && runVariant(run) === 'B'),
    [runsPage, scopeKey]
  )

  useEffect(() => {
    if (runsLoading || runsError || scopes.length === 0) return
    const scope = scopes.find((item) => item.key === scopeKey) || scopes[0]
    if (!selectedRunAQuery && availableRunsA[0]) void setSelectedRunAQuery(availableRunsA[0].id)
    if (!selectedRunBQuery && availableRunsB[0]) void setSelectedRunBQuery(availableRunsB[0].id)
    if (!selectedScopeKey) setSelectedScopeKey(scope.key)
  }, [
    runsLoading,
    runsError,
    scopes,
    scopeKey,
    availableRunsA,
    availableRunsB,
    selectedRunAQuery,
    selectedRunBQuery,
    selectedScopeKey,
    setSelectedRunAQuery,
    setSelectedRunBQuery
  ])

  useEffect(() => {
    if (!isEndpointActive || (!selectedRunA && !selectedRunB)) {
      setRunA(null)
      setRunB(null)
      setRunAError(null)
      setRunBError(null)
      setDetailsLoading(false)
      return
    }

    const controller = new AbortController()
    setDetailsLoading(true)
    setRunA(null)
    setRunB(null)
    setRunAError(null)
    setRunBError(null)
    Promise.allSettled([
      selectedRunA ? getFactoryExperimentRunAPI(
        selectedEndpoint,
        selectedRunA.dataset_name,
        selectedRunA.name,
        authToken,
        controller.signal
      ) : Promise.resolve(null),
      selectedRunB ? getFactoryExperimentRunAPI(
        selectedEndpoint,
        selectedRunB.dataset_name,
        selectedRunB.name,
        authToken,
        controller.signal
      ) : Promise.resolve(null)
    ])
      .then(([resultA, resultB]) => {
        if (controller.signal.aborted) return
        if (resultA.status === 'fulfilled') setRunA(resultA.value)
        else setRunAError(resultA.reason instanceof Error ? resultA.reason.message : 'Unable to load variant A.')
        if (resultB.status === 'fulfilled') setRunB(resultB.value)
        else setRunBError(resultB.reason instanceof Error ? resultB.reason.message : 'Unable to load variant B.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailsLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, selectedRunA, selectedRunB, detailRetry])

  const chooseScope = (nextKey: string) => {
    const nextScope = scopes.find((scope) => scope.key === nextKey)
    if (!nextScope) return
    setSelectedScopeKey(nextKey)
    const nextA = nextScope.runs.find((run) => runVariant(run) === 'A')
    const nextB = nextScope.runs.find((run) => runVariant(run) === 'B')
    void setSelectedRunAQuery(nextA?.id || 'none')
    void setSelectedRunBQuery(nextB?.id || 'none')
  }

  const changeRun = (variant: Variant, runId: string) => {
    if (variant === 'A') void setSelectedRunAQuery(runId || 'none')
    else void setSelectedRunBQuery(runId || 'none')
  }

  const retryRuns = () => {
    setRunsError(null)
    setRunsLoading(true)
    setRunsRetry((current) => current + 1)
    setDetailRetry((current) => current + 1)
  }

  const itemsA = new Map((runA?.items || []).map((item) => [item.dataset_item_id, item]))
  const itemsB = new Map((runB?.items || []).map((item) => [item.dataset_item_id, item]))
  const itemIds = Array.from(new Set([...itemsA.keys(), ...itemsB.keys()]))
  const pairedItemCount = itemIds.filter((id) => itemsA.has(id) && itemsB.has(id)).length
  const detailBySide = (id: string, variant: Variant) =>
    (variant === 'A' ? itemsA : itemsB).get(id)
  const metadataValue = (run: FactoryExperimentRun | undefined, key: string) => {
    const value = run?.metadata[key]
    if (value === undefined || value === null) return 'Not returned'
    if (typeof value === 'string') return value.trim() || 'Not returned'
    if (Array.isArray(value)) return `${value.length} entries; expand below`
    if (typeof value === 'object') return `${Object.keys(value).length} fields; expand below`
    return String(value)
  }
  const provenanceFields = [
    ['Definition revision', 'definition_revision'],
    ['Case-file revision', 'case_file_revision'],
    ['Runtime code revision', 'runtime_code_revision'],
    ['Configured model', 'model'],
    ['Langfuse server version', 'langfuse_server_version'],
    ['Model parameters', 'model_parameters'],
    ['Runtime versions', 'runtime_versions'],
    ['Scenario revisions', 'scenario_revisions'],
    ['Langfuse image IDs', 'langfuse_image_ids']
  ] as const
  const provenanceDifferences = selectedRunA && selectedRunB
    ? provenanceFields
      .filter(([, key]) => selectedRunA.metadata[key] != null && selectedRunB.metadata[key] != null)
      .filter(([, key]) => JSON.stringify(selectedRunA.metadata[key]) !== JSON.stringify(selectedRunB.metadata[key]))
      .map(([label]) => label)
    : []
  const scoreNames = Array.from(new Set(
    [...itemsA.values(), ...itemsB.values()].flatMap((item) => item.scores.map((score) => score.name))
  )).sort()
  const scoreSummaries = scoreNames.map((name) => {
    const valuesA: number[] = []
    const valuesB: number[] = []
    const categoriesA = new Map<string, number>()
    const categoriesB = new Map<string, number>()
    let pairedValues = 0
    let missingA = 0
    let missingB = 0
    for (const id of itemIds) {
      const scoreA = itemsA.get(id)?.scores.find((score) => score.name === name)?.value
      const scoreB = itemsB.get(id)?.scores.find((score) => score.name === name)?.value
      if (scoreA !== undefined && scoreB !== undefined) pairedValues += 1
      if (typeof scoreA === 'number' && Number.isFinite(scoreA) && typeof scoreB === 'number' && Number.isFinite(scoreB)) {
        valuesA.push(scoreA)
        valuesB.push(scoreB)
      } else {
        if (scoreA === undefined) missingA += 1
        else if (typeof scoreA !== 'number') categoriesA.set(String(scoreA), (categoriesA.get(String(scoreA)) || 0) + 1)
        if (scoreB === undefined) missingB += 1
        else if (typeof scoreB !== 'number') categoriesB.set(String(scoreB), (categoriesB.get(String(scoreB)) || 0) + 1)
      }
    }
    const meanA = valuesA.length ? valuesA.reduce((sum, value) => sum + value, 0) / valuesA.length : null
    const meanB = valuesB.length ? valuesB.reduce((sum, value) => sum + value, 0) / valuesB.length : null
    return {
      name,
      count: valuesA.length,
      pairedValues,
      missingA,
      missingB,
      categoriesA: Array.from(categoriesA.entries()),
      categoriesB: Array.from(categoriesB.entries()),
      meanA,
      meanB,
      delta: meanA === null || meanB === null ? null : meanB - meanA
    }
  })

  return (
    <section className="min-w-0 space-y-4 rounded-xl border border-primary/10 p-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xs font-medium uppercase tracking-wide text-primary">Langfuse dataset A/B comparison</h2>
          <p className="mt-1 break-words text-[10px] leading-4 text-muted">
            Read-only dataset runs. Cases are paired by dataset item ID; inputs, expected outputs, scores, versions and traces come from Langfuse.
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon" aria-label="Refresh Langfuse experiments" onClick={retryRuns}>
          <RefreshCw className="size-4" />
        </Button>
      </div>

      {!isEndpointActive ? (
        <p className="rounded-xl border border-primary/10 p-4 text-sm text-muted">Connect to AgentOS to read Langfuse dataset runs.</p>
      ) : runsLoading ? (
        <div className="py-8 text-center text-sm text-muted">Loading Langfuse dataset runs…</div>
      ) : runsError ? (
        <ErrorPanel message={runsError} onRetry={retryRuns} />
      ) : runsPage.length === 0 ? (
        <div className="space-y-2 rounded-xl border border-primary/10 bg-primaryAccent/10 p-4 text-sm text-muted">
          <p>No Agno POC dataset runs were returned by Langfuse.</p>
          <p className="text-[10px]">The request succeeded with {runsMeta?.dataset_count ?? 0} datasets and 0 matching runs. This page does not seed datasets or start evaluations.</p>
        </div>
      ) : (
        <>
          {runsMeta?.truncated && (
            <p role="status" className="rounded-lg border border-primary/10 p-3 text-[10px] text-muted">
              Langfuse returned a bounded first-page sample. Older dataset runs may not be listed here.
            </p>
          )}
          <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.3fr)]">
            <label className="block min-w-0 text-[10px] font-medium text-muted">
              Dataset, target, dimension and split
              <select
                value={scopeKey}
                onChange={(event) => chooseScope(event.target.value)}
                className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-xs text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {scopes.map((scope) => <option key={scope.key} value={scope.key}>{scope.label}</option>)}
              </select>
            </label>
            {(['A', 'B'] as const).map((variant) => {
              const options = variant === 'A' ? availableRunsA : availableRunsB
              const queryValue = variant === 'A' ? selectedRunAQuery : selectedRunBQuery
              const value = queryValue === 'none' ? '' : queryValue || ''
              const hasStaleSelection = queryValue && queryValue !== 'none' && !options.some((run) => run.id === queryValue)
              return (
                <label key={variant} className="block min-w-0 text-[10px] font-medium text-muted">
                  Variant {variant} run
                  <select
                    value={hasStaleSelection ? '' : value}
                    onChange={(event) => changeRun(variant, event.target.value)}
                    className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-xs text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="">Select variant {variant}</option>
                    {hasStaleSelection && <option value="" disabled>Previous selection is no longer listed</option>}
                    {options.map((run) => (
                      <option key={run.id} value={run.id}>
                        {run.name} · {formatTimestamp(run.created_at)}
                      </option>
                    ))}
                  </select>
                </label>
              )
            })}
          </div>

          {selectedRunAQuery && selectedRunAQuery !== 'none' && !selectedRunA && <p role="status" className="text-[10px] text-muted">Selected variant A is not valid in the current comparison scope.</p>}
          {selectedRunBQuery && selectedRunBQuery !== 'none' && !selectedRunB && <p role="status" className="text-[10px] text-muted">Selected variant B is not valid in the current comparison scope.</p>}
          {provenanceDifferences.length > 0 && (
            <p role="status" className="rounded-lg border border-primary/10 p-3 text-[10px] text-muted">
              The selected runs record different {provenanceDifferences.join(', ').toLowerCase()} values. Items are paired by Langfuse dataset item ID; review the provenance before interpreting score differences.
            </p>
          )}

          <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
            {(['A', 'B'] as const).map((variant) => {
              const run = variant === 'A' ? selectedRunA : selectedRunB
              return (
                <div key={variant} className="min-w-0 rounded-xl border border-primary/10 bg-primaryAccent/10 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">Variant {variant} provenance</div>
                  {run ? (
                    <dl className="mt-2 grid min-w-0 grid-cols-1 gap-2 text-[10px] sm:grid-cols-2">
                      {[
                        ['Run', run.name],
                        ...provenanceFields.map(([label, key]) => [label, metadataValue(run, key)] as const),
                        ['Created', formatTimestamp(run.created_at)]
                      ].map(([label, value]) => (
                        <div key={label} className="min-w-0 rounded-lg border border-primary/10 bg-background p-2">
                          <dt className="text-muted">{label}</dt>
                          <dd className="mt-1 break-all text-primary">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : <p className="mt-2 text-xs text-muted">No run selected for variant {variant}.</p>}
                  {run && ['runtime_versions', 'model_parameters', 'langfuse_image_ids', 'scenario_revisions'].map((key) =>
                    run.metadata[key] !== undefined && (
                      <div key={key} className="mt-2">
                        <JsonDisclosure label={`${variant} ${key.replace(/_/g, ' ')}`} value={run.metadata[key]} />
                      </div>
                    )
                  )}
                </div>
              )
            })}
          </div>

          {!detailsLoading && runA && runB && (
            <section className="min-w-0 space-y-3 rounded-xl border border-primary/10 p-4">
              <div>
                <h3 className="text-xs font-medium uppercase tracking-wide text-primary">Paired score summary</h3>
                <p className="mt-1 text-[10px] text-muted">
                  {pairedItemCount} matched dataset items · {itemIds.length - pairedItemCount} one-sided items. Numeric averages use only items with that score on both sides; Δ is B − A and does not declare a winner.
                </p>
              </div>
              {scoreSummaries.length === 0 ? (
                <p className="rounded-lg border border-primary/10 p-3 text-xs text-muted">No scores are available in the selected run details.</p>
              ) : (
                <div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2">
                  {scoreSummaries.map((score) => (
                    <div key={score.name} className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
                      <h4 className="break-words text-xs font-medium text-primary">{score.name}</h4>
                      <div className="mt-2 grid grid-cols-2 gap-2 text-[10px] text-muted">
                        <span>A mean: <strong className="text-primary">{score.meanA?.toFixed(3) ?? 'N/A'}</strong></span>
                        <span>B mean: <strong className="text-primary">{score.meanB?.toFixed(3) ?? 'N/A'}</strong></span>
                        <span>Δ B − A: <strong className="text-primary">{score.delta?.toFixed(3) ?? 'N/A'}</strong></span>
                        <span>Paired values: <strong className="text-primary">{score.pairedValues}</strong></span>
                        <span>Numeric pairs: <strong className="text-primary">{score.count}</strong></span>
                        <span>Missing A: {score.missingA}</span>
                        <span>Missing B: {score.missingB}</span>
                      </div>
                      {(score.categoriesA.length > 0 || score.categoriesB.length > 0) && (
                        <div className="mt-2 space-y-1 border-t border-primary/10 pt-2 text-[10px] text-muted">
                          {score.categoriesA.length > 0 && <p className="break-words">A categories: {score.categoriesA.map(([value, count]) => `${value} (${count})`).join(', ')}</p>}
                          {score.categoriesB.length > 0 && <p className="break-words">B categories: {score.categoriesB.map(([value, count]) => `${value} (${count})`).join(', ')}</p>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {(runA?.meta.truncated || runB?.meta.truncated) && (
            <p role="status" className="rounded-lg border border-primary/10 p-3 text-[10px] text-muted">
              At least one run contains more than the 100 dataset items loaded here. This comparison shows the first page only.
            </p>
          )}

          {detailsLoading ? (
            <div className="py-8 text-center text-sm text-muted">Loading paired dataset items…</div>
          ) : runAError && runBError && !runA && !runB ? (
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
              {runAError && <ErrorPanel message={`Variant A: ${runAError}`} onRetry={() => setDetailRetry((current) => current + 1)} />}
              {runBError && <ErrorPanel message={`Variant B: ${runBError}`} onRetry={() => setDetailRetry((current) => current + 1)} />}
            </div>
          ) : itemIds.length > 0 ? (
            <div className="space-y-3">
              <div className="text-[10px] text-muted">{itemIds.length} paired or one-sided dataset items</div>
              {itemIds.map((id, index) => {
                const itemA = detailBySide(id, 'A')
                const itemB = detailBySide(id, 'B')
                const exemplar = itemA || itemB
                return (
                  <article key={id} className="min-w-0 space-y-3 rounded-xl border border-primary/10 p-3 sm:p-4">
                    <div className="min-w-0">
                      <h3 className="break-words text-xs font-medium text-primary">{exemplar ? getCaseLabel(exemplar, index) : `Dataset item ${index + 1}`}</h3>
                      <p className="mt-1 break-all font-mono text-[9px] text-muted">{id}</p>
                    </div>
                    {exemplar && (
                      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                        <JsonDisclosure label="Dataset input" value={exemplar.input} />
                        <JsonDisclosure label="Expected output / evaluation reference" value={exemplar.expected_output} />
                      </div>
                    )}
                    <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2">
                      <RunSide label="A" run={selectedRunA} item={itemA} error={runAError} onRetry={() => setDetailRetry((current) => current + 1)} />
                      <RunSide label="B" run={selectedRunB} item={itemB} error={runBError} onRetry={() => setDetailRetry((current) => current + 1)} />
                    </div>
                  </article>
                )
              })}
            </div>
          ) : runAError || runBError ? (
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
              {runAError && <ErrorPanel message={`Variant A: ${runAError}`} onRetry={() => setDetailRetry((current) => current + 1)} />}
              {runBError && <ErrorPanel message={`Variant B: ${runBError}`} onRetry={() => setDetailRetry((current) => current + 1)} />}
            </div>
          ) : (
            <div className="rounded-xl border border-primary/10 p-5 text-sm text-muted">
              Select an A and B run to compare outputs. A missing variant remains visible as a one-sided result.
            </div>
          )}
        </>
      )}
    </section>
  )
}

export default ExperimentComparePanel
