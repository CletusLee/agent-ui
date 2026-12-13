'use client'

import { useEffect, useMemo, useState } from 'react'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useActiveProviderScope } from '@/hooks/useProviders'
import { SourceUnavailable } from '../control/WorkspaceSource'
import { parseAsString, parseAsStringEnum, useQueryState } from 'nuqs'
import { ExternalLink, RefreshCw } from 'lucide-react'

import {
  readExperimentDetailByPreference,
  readExperimentRunsByPreference
} from '@/providers/resolver'
import { Button } from '@/components/ui/button'
import { CASE_CHANGES, compareExperimentCase, summarizeExperimentScores } from '@/components/observability/experimentComparison'
import { useStore } from '@/store'
import {
  FactoryExperimentCase,
  FactoryExperimentRun,
  FactoryExperimentRunDetail
} from '@/types/os'
import styles from './observe.module.css'

type Variant = 'A' | 'B'
const CASE_FILTERS = ['all', ...Object.keys(CASE_CHANGES)] as Array<'all' | keyof typeof CASE_CHANGES>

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

const CaseValue = ({ label, value }: { label: string; value: unknown }) => (
  <div className="min-w-0">
    <h4 className="mb-1 text-xs font-semibold text-primary">{label}</h4>
    <div className="max-h-48 min-w-0 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-card px-3 py-2 text-sm text-primary [overflow-wrap:anywhere]">
      {formatValue(value)}
    </div>
  </div>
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
      View AgentOS run (default DB)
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
  <section className={`min-w-0 space-y-2 rounded-lg border border-border bg-background p-3 ${label === 'B' ? 'border-t-[3px] border-t-brand/60' : ''}`}>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <h4 className="font-mono text-[11px] font-semibold uppercase tracking-wide text-primary">{label === 'A' ? 'A / Baseline' : 'B / Candidate'}</h4>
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
        <CaseValue label="Actual output" value={item.actual_output} />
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

const formatScore = (value: string | number | undefined) =>
  typeof value === 'number' ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value) : value ?? '—'

const ChangeBadge = ({ change, reason }: { change: keyof typeof CASE_CHANGES; reason?: string }) => {
  const tone = change === 'regression' ? 'bg-destructive/10 text-destructive' :
    change === 'improved' ? 'bg-positive/10 text-positive' : 'bg-primaryAccent text-muted'
  return (
    <span title={reason} className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold ${tone}`}>
      {CASE_CHANGES[change]}
    </span>
  )
}

const ExperimentComparePanel = ({ refreshKey }: { refreshKey: number }) => {
  const { isEndpointActive } = useStore()
  const { scope } = useActiveProviderScope()
  const canReadDetail = useCapabilities().allowed('experimentDetail')
  const [sourceLabel, setSourceLabel] = useState('')
  const [selectedRunAQuery, setSelectedRunAQuery] = useQueryState('experiment_a', parseAsString)
  const [selectedRunBQuery, setSelectedRunBQuery] = useQueryState('experiment_b', parseAsString)
  const [scoreQuery, setScoreQuery] = useQueryState('experiment_score', parseAsString)
  const [caseQuery, setCaseQuery] = useQueryState('experiment_case', parseAsString)
  const [caseFilter, setCaseFilter] = useQueryState('experiment_filter', parseAsStringEnum(CASE_FILTERS).withDefault('all'))
  const [runsPage, setRunsPage] = useState<FactoryExperimentRun[]>([])
  const [runsMeta, setRunsMeta] = useState<{ dataset_count: number; truncated: boolean } | null>(null)
  const [runsLoading, setRunsLoading] = useState(true)
  const [runsError, setRunsError] = useState<string | null>(null)
  const [runsRetry, setRunsRetry] = useState(0)
  const [selectedScopeKey, setSelectedScopeKey] = useState('')
  const [loadedRunA, setRunA] = useState<FactoryExperimentRunDetail | null>(null)
  const [loadedRunB, setRunB] = useState<FactoryExperimentRunDetail | null>(null)
  const [runAError, setRunAError] = useState<string | null>(null)
  const [runBError, setRunBError] = useState<string | null>(null)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailRetry, setDetailRetry] = useState(0)

  useEffect(() => {
    if (!isEndpointActive || !scope) {
      setRunsPage([])
      setRunsMeta(null)
      setRunsError(null)
      setRunsLoading(false)
      return
    }

    const controller = new AbortController()
    setRunsLoading(true)
    setRunsError(null)
    readExperimentRunsByPreference(scope, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setSourceLabel(result.providerLabel)
        if (result.status !== 'available' || !result.data) {
          setRunsError(result.reason || 'Unable to load Langfuse dataset runs.')
          return
        }
        setRunsPage(result.data.data)
        setRunsMeta({
          dataset_count: result.data.meta.dataset_count,
          truncated: result.data.meta.truncated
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
  }, [scope, isEndpointActive, refreshKey, runsRetry])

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
  const scopeRun = queriedRunA || queriedRunB
  const scopeKey = scopeRun
    ? getRunScope(scopeRun).key
    : scopes.find((scope) => scope.key === selectedScopeKey)?.key || scopes[0]?.key || ''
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
  const runA = loadedRunA?.id === selectedRunA?.id ? loadedRunA : null
  const runB = loadedRunB?.id === selectedRunB?.id ? loadedRunB : null

  useEffect(() => {
    if (!canReadDetail || runsLoading || runsError || scopes.length === 0) return
    // An explicit bookmark must keep the chosen run pair, even if an older
    // run is no longer in the current sample. Never replace the missing side.
    if (selectedRunAQuery || selectedRunBQuery) return
    const scope = scopes.find((item) => item.key === scopeKey) || scopes[0]
    if (!selectedRunAQuery && availableRunsA[0]) void setSelectedRunAQuery(availableRunsA[0].id)
    if (!selectedRunBQuery && availableRunsB[0]) void setSelectedRunBQuery(availableRunsB[0].id)
    if (!selectedScopeKey) setSelectedScopeKey(scope.key)
  }, [
    canReadDetail,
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
    if (!isEndpointActive || !scope || !canReadDetail || (!selectedRunA && !selectedRunB)) {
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
      selectedRunA
        ? readExperimentDetailByPreference(
            scope,
            selectedRunA.dataset_name,
            selectedRunA.name,
            controller.signal
          )
        : Promise.resolve(null),
      selectedRunB
        ? readExperimentDetailByPreference(
            scope,
            selectedRunB.dataset_name,
            selectedRunB.name,
            controller.signal
          )
        : Promise.resolve(null)
    ])
      .then(([resultA, resultB]) => {
        if (controller.signal.aborted) return
        if (resultA.status === 'fulfilled') {
          if (resultA.value === null) setRunA(null)
          else if (resultA.value.status === 'available' && resultA.value.data) setRunA(resultA.value.data)
          else setRunAError(resultA.value.reason || 'Unable to load variant A.')
        } else {
          setRunAError(resultA.reason instanceof Error ? resultA.reason.message : 'Unable to load variant A.')
        }
        if (resultB.status === 'fulfilled') {
          if (resultB.value === null) setRunB(null)
          else if (resultB.value.status === 'available' && resultB.value.data) setRunB(resultB.value.data)
          else setRunBError(resultB.value.reason || 'Unable to load variant B.')
        } else {
          setRunBError(resultB.reason instanceof Error ? resultB.reason.message : 'Unable to load variant B.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailsLoading(false)
      })

    return () => controller.abort()
  }, [scope, isEndpointActive, canReadDetail, selectedRunA, selectedRunB, detailRetry])

  const chooseScope = (nextKey: string) => {
    const nextScope = scopes.find((scope) => scope.key === nextKey)
    if (!nextScope) return
    setSelectedScopeKey(nextKey)
    const nextA = nextScope.runs.find((run) => runVariant(run) === 'A')
    const nextB = nextScope.runs.find((run) => runVariant(run) === 'B')
    void setSelectedRunAQuery(nextA?.id || 'none')
    void setSelectedRunBQuery(nextB?.id || 'none')
    resetCaseSelection()
  }

  const changeRun = (variant: Variant, runId: string) => {
    if (variant === 'A') void setSelectedRunAQuery(runId || 'none')
    else void setSelectedRunBQuery(runId || 'none')
    resetCaseSelection()
  }

  const resetCaseSelection = () => {
    void setScoreQuery(null)
    void setCaseQuery(null)
    void setCaseFilter('all')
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
  const scoreName = scoreQuery && scoreNames.includes(scoreQuery) ? scoreQuery : scoreNames[0] || ''
  const revisionA = readString(runA?.metadata.runtime_code_revision)
  const revisionB = readString(runB?.metadata.runtime_code_revision)
  const caseComparisons = itemIds.map((id, index) => {
    const pair = { id, a: itemsA.get(id), b: itemsB.get(id) }
    const exemplar = pair.a || pair.b
    return {
      pair,
      name: exemplar ? getCaseLabel(exemplar, index) : `Dataset item ${index + 1}`,
      exemplar,
      result: compareExperimentCase(pair, scoreName, {
        sameEvaluator: revisionA !== undefined && revisionA === revisionB,
        aIncomplete: Boolean(runAError || runA?.meta.truncated),
        bIncomplete: Boolean(runBError || runB?.meta.truncated)
      })
    }
  })
  const score = summarizeExperimentScores(caseComparisons.map(({ result }) => result))
  const visibleCases = caseComparisons.filter(({ result }) => caseFilter === 'all' || result.change === caseFilter)
  const currentCase = visibleCases.find(({ pair }) => pair.id === caseQuery) ?? visibleCases[0]
  const regressions = caseComparisons.filter(({ result }) => result.change === 'regression').length

  return (
    <section className="min-w-0 space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-primary">Langfuse dataset runs</h2>
          {sourceLabel && (
            <p className="mt-0.5 text-[11px] text-muted">Source: {sourceLabel}</p>
          )}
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
          <p>No dataset runs were returned by Langfuse.</p>
          <p className="text-[10px]">The request succeeded with {runsMeta?.dataset_count ?? '—'} datasets and 0 matching runs. This page does not seed datasets or start evaluations.</p>
        </div>
      ) : (
        <>
          {runsMeta?.truncated && (
            <p role="status" className="rounded-lg border border-primary/10 p-3 text-[10px] text-muted">
              Langfuse returned a bounded first-page sample. Older dataset runs may not be listed here.
            </p>
          )}
          <div className={`${styles.experimentFilters} min-w-0 rounded-xl border border-border bg-card p-4`}>
            <label className="block min-w-0 text-[10px] font-medium text-muted">
              Dataset, target, dimension, split and agent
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
                  {variant === 'A' ? 'A / Baseline run' : 'B / Candidate run'}
                  <select
                    value={hasStaleSelection ? '' : value}
                    onChange={(event) => changeRun(variant, event.target.value)}
                    className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-xs text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="">{hasStaleSelection ? 'Previous selection is no longer listed' : `Select variant ${variant}`}</option>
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

          <details className="rounded-xl border border-border bg-card">
            <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-primary">Run provenance</summary>
            <div className="grid min-w-0 grid-cols-1 gap-3 border-t border-border p-3 md:grid-cols-2">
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
          </details>

          {(runA?.meta.truncated || runB?.meta.truncated) && (
            <p role="status" className="rounded-lg border border-primary/10 p-3 text-[10px] text-muted">
              At least one run contains more than the 100 dataset items loaded here. This comparison shows the first page only.
            </p>
          )}

          {!canReadDetail ? <SourceUnavailable source="experimentDetail" /> : detailsLoading ? (
            <div className="py-8 text-center text-sm text-muted">Loading paired dataset items…</div>
          ) : runAError && runBError && !runA && !runB ? (
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
              {runAError && <ErrorPanel message={`Variant A: ${runAError}`} onRetry={() => setDetailRetry((current) => current + 1)} />}
              {runBError && <ErrorPanel message={`Variant B: ${runBError}`} onRetry={() => setDetailRetry((current) => current + 1)} />}
            </div>
          ) : itemIds.length > 0 ? (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="min-w-0 rounded-xl border border-border bg-card p-4">
                  <p className="text-xs font-semibold text-muted">Paired cases</p>
                  <p className="mt-1 font-mono text-2xl font-semibold">{pairedItemCount} / {itemIds.length}</p>
                  <p className="mt-1 text-xs text-muted">Matched by dataset item ID</p>
                </div>
                <div className="min-w-0 rounded-xl border border-border bg-card p-4">
                  <p className="text-xs font-semibold text-muted [overflow-wrap:anywhere]">{scoreName || 'Scores'}</p>
                  <p className="mt-1 font-mono text-xl font-semibold">
                    {score.meanA === null || score.meanB === null ? '—' : `${formatScore(score.meanA)} → ${formatScore(score.meanB)}`}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {score.count > 0 ? `A → B mean · ${score.count} numeric pairs` : 'No comparable numeric scores'}
                  </p>
                </div>
                <div className="min-w-0 rounded-xl border border-border bg-card p-4">
                  <p className="text-xs font-semibold text-muted">Regressions</p>
                  <p className="mt-1 font-mono text-2xl font-semibold">
                    {score.count > 0 && ['finding_correct', 'outcome_correct'].includes(scoreName) ? regressions : '—'}
                  </p>
                  <p className="mt-1 text-xs text-muted">Comparable correctness scores</p>
                </div>
              </div>
              {(score.categoriesA.length > 0 || score.categoriesB.length > 0) && (
                <div className="space-y-1 rounded-xl border border-border bg-card p-4 text-xs text-muted">
                  <h3 className="text-sm font-semibold text-primary">Category distribution</h3>
                  {(['A', 'B'] as const).map((side) => {
                    const distribution = side === 'A' ? score.categoriesA : score.categoriesB
                    const count = distribution.reduce((sum, [, occurrences]) => sum + occurrences, 0)
                    return <p key={side} className="[overflow-wrap:anywhere]">{side} ({count} values) · {distribution.map(([category, occurrences]) => `${category} (${occurrences})`).join(', ') || 'None'}</p>
                  })}
                </div>
              )}
              <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
                <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-4 py-3">
                  <h3 className="text-base font-semibold text-primary">Case comparison</h3>
                  <div className="flex flex-wrap gap-3">
                    {scoreNames.length > 0 && (
                      <label className="grid min-w-0 gap-1 text-xs text-muted">
                        Score
                        <select value={scoreName} onChange={(event) => void setScoreQuery(event.target.value)} className="w-full min-w-0 max-w-48 rounded-md border border-input bg-card px-2 py-1.5 text-xs">
                          {scoreNames.map((name) => <option key={name} value={name}>{name}</option>)}
                        </select>
                      </label>
                    )}
                    <label className="grid gap-1 text-xs text-muted">
                      Show cases
                      <select value={caseFilter} onChange={(event) => void setCaseFilter(event.target.value as typeof caseFilter)} className="rounded-md border border-input bg-card px-2 py-1.5 text-xs">
                        {CASE_FILTERS.map((filter) => <option key={filter} value={filter}>{filter === 'all' ? 'All cases' : CASE_CHANGES[filter]}</option>)}
                      </select>
                    </label>
                  </div>
                </div>
                {visibleCases.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-muted">No cases match this filter.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-background text-muted">
                        <tr>{['Case', 'Baseline A', 'Candidate B', 'Change'].map((label) => (
                          <th key={label} scope="col" className="px-4 py-2.5 font-semibold">{label}</th>
                        ))}</tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {visibleCases.map(({ pair, name, result }) => (
                          <tr key={pair.id} className={currentCase?.pair.id === pair.id ? 'bg-accent/70' : 'hover:bg-background'}>
                            <td className="px-4 py-2.5">
                              <button
                                type="button"
                                aria-pressed={currentCase?.pair.id === pair.id}
                                onClick={() => void setCaseQuery(pair.id)}
                                className="text-left text-sm font-semibold text-brand underline-offset-2 hover:underline [overflow-wrap:anywhere]"
                              >
                                {name}
                              </button>
                            </td>
                            <td className="px-4 py-2.5 font-mono [overflow-wrap:anywhere]">{formatScore(result.a)}</td>
                            <td className="px-4 py-2.5 font-mono [overflow-wrap:anywhere]">{formatScore(result.b)}</td>
                            <td className="px-4 py-2.5">
                              <ChangeBadge change={result.change} reason={result.reason} />
                              {result.delta !== undefined && result.delta !== 0 && (
                                <span className="ml-2 whitespace-nowrap font-mono text-muted">{result.delta > 0 ? '+' : ''}{formatScore(result.delta)}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              {currentCase && (
                <article className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-primary [overflow-wrap:anywhere]">{currentCase.name}</h3>
                      <p className="mt-1 break-all font-mono text-[11px] text-muted">{currentCase.pair.id}</p>
                    </div>
                    <ChangeBadge change={currentCase.result.change} reason={currentCase.result.reason} />
                  </div>
                  <div className="space-y-3 p-4">
                    {currentCase.result.reason && <p className="text-xs text-muted">{currentCase.result.reason}</p>}
                    {currentCase.exemplar && (
                      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                        <CaseValue label="Dataset input" value={currentCase.exemplar.input} />
                        <CaseValue label="Expected output" value={currentCase.exemplar.expected_output} />
                      </div>
                    )}
                    <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
                      <RunSide label="A" run={selectedRunA} item={currentCase.pair.a} error={runAError} onRetry={() => setDetailRetry((current) => current + 1)} />
                      <RunSide label="B" run={selectedRunB} item={currentCase.pair.b} error={runBError} onRetry={() => setDetailRetry((current) => current + 1)} />
                    </div>
                  </div>
                </article>
              )}
            </>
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
