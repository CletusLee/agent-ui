'use client'

import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { resetEvidence, useStore } from '@/store'
import { testSaved } from '@/control/checks'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useActiveProviderScope } from '@/hooks/useProviders'
import {
  CATEGORY_LABELS,
  OPERATION_LABELS,
  resolveSourcePreferences
} from '@/providers/scope'
import { useProviderStore } from '@/providers/store'
import { PROVIDER_CATEGORIES } from '@/providers/types'
import {
  keys,
  registry,
  statusLabels,
  type CapabilityStatus,
  type Visibility
} from '@/control/capabilities'

const states = Object.keys(statusLabels) as CapabilityStatus[]
const colors: Record<CapabilityStatus, string> = {
  available: 'text-positive',
  checking: 'text-brand',
  unknown: 'text-muted',
  unsupported: 'text-muted',
  notConfigured: 'text-foreground',
  restricted: 'text-destructive',
  error: 'text-destructive'
}

export default function CapabilityInspector() {
  const caps = useCapabilities({ unscoped: true })
  const { scope } = useActiveProviderScope()
  const preferencesMap = useProviderStore((s) => s.preferencesByConnection)
  const diagnosticsMap = useProviderStore((s) => s.diagnosticsByScope)
  const manifestsMap = useProviderStore((s) => s.manifestsByConnection)
  const { connections, activeId, evidence, visibility, evidenceVersion } =
    useStore()
  const profile = connections.find((row) => row.id === activeId)
  const prefs = profile
    ? resolveSourcePreferences(
        profile.extensions ?? [],
        preferencesMap[profile.id]
      )
    : undefined
  const scopeDiagnostics = scope ? diagnosticsMap[scope.scopeKey] ?? {} : {}
  const storedManifest = profile ? manifestsMap[profile.id] : undefined
  const activeManifest =
    profile && storedManifest?.baseUrl === profile.baseUrl
      ? storedManifest.manifest
      : undefined
  const [filter, setFilter] = useState<CapabilityStatus | 'all'>('all')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const enabled = keys.filter(caps.selected)
  const matches = keys.filter((key) => {
    const { title, workspace, extension } = registry[key]
    return (
      (filter === 'all' ||
        (caps.selected(key) && caps.status(key) === filter)) &&
      [title, workspace, extension]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    )
  })

  async function recheck() {
    if (!profile || busy) return
    setMessage('')
    setBusy(true)
    try {
      resetEvidence()
      const checks = await testSaved(profile)
      setMessage(
        checks.config?.ok
          ? 'Connection checked. Open a workspace to verify its current operations.'
          : 'Connection could not be verified. Review Connections.'
      )
    } finally {
      setBusy(false)
    }
  }
  if (!profile) return <p>Select a connection in Control Plane.</p>
  const name =
    profile.token && profile.name.includes(profile.token)
      ? profile.environment
      : profile.name
  return (
    <section
      id="capabilities"
      aria-labelledby="capabilities-heading"
      className="min-w-0 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="capabilities-heading"
            tabIndex={-1}
            className="text-xl font-semibold"
          >
            Capabilities
          </h2>
          <p className="mt-1 break-words text-sm">
            {name} · Agno {evidenceVersion || 'version unknown'}
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={busy} onClick={recheck}>
          <RefreshCw className="size-4" />
          {busy ? 'Checking…' : 'Re-check'}
        </Button>
      </div>
      <p className="text-sm text-muted">
        Each operation shows its latest request on this connection. Re-check
        reads health, version and configuration, then clears prior operation
        results. It never starts a run.
      </p>
      <p role="status" className="text-sm">
        {message}
      </p>
      <details className="rounded-xl border border-border bg-card p-3 text-sm">
        <summary className="cursor-pointer font-medium">
          Provider &amp; metadata sources
        </summary>
        <div className="mt-3 space-y-3 text-xs">
          <p className="text-muted">
            Each capability reads from Native AgentOS, Frontend Derived
            relationships, a bound Manifest v1, a configured Provider, or a
            legacy /factory/* extension.
          </p>
          {prefs && (
            <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {PROVIDER_CATEGORIES.map((category) => (
                <div
                  key={category}
                  className="rounded-lg border border-border bg-background p-2.5"
                >
                  <dt className="text-muted">{CATEGORY_LABELS[category]}</dt>
                  <dd className="mt-1 font-medium capitalize">
                    {prefs[category]}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {activeManifest && (
            <p className="font-mono text-muted">
              Loaded manifest: {activeManifest.deployment_id} · rev{' '}
              {activeManifest.revision} · generated {activeManifest.generated_at}
            </p>
          )}
          {Object.keys(scopeDiagnostics).length > 0 && (
            <ul className="grid gap-2 lg:grid-cols-2">
              {Object.values(scopeDiagnostics).map((entry) =>
                entry ? (
                  <li
                    key={entry.operation}
                    className="rounded-lg border border-border bg-background p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        {OPERATION_LABELS[entry.operation]}
                      </span>
                      <span className={colors[entry.status]}>
                        {statusLabels[entry.status]} · {entry.sourceKind}
                      </span>
                    </div>
                    <p className="mt-1 text-muted">
                      {entry.providerLabel} · coverage: {entry.coverage}
                      {entry.matchStatus ? ` · ${entry.matchStatus}` : ''}
                    </p>
                    <p className="mt-1">{entry.reason}</p>
                    {visibility === 'developer' && (
                      <code className="mt-1 block break-all text-[11px] text-muted">
                        {entry.providerId} · {entry.reasonCode}
                        {entry.evidence?.source
                          ? ` · ${entry.evidence.source}`
                          : ''}
                      </code>
                    )}
                  </li>
                ) : null
              )}
            </ul>
          )}
        </div>
      </details>
      <details className="rounded-xl border border-border bg-card p-3 text-sm">
        <summary className="cursor-pointer font-medium">Settings</summary>
        <label className="mt-3 flex flex-wrap items-center gap-3">
          Feature Visibility
          <select
            value={visibility}
            className="rounded-md border border-border bg-background p-2"
            onChange={(event) =>
              useStore.setState({
                visibility: event.target.value as Visibility
              })
            }
          >
            <option value="automatic">Automatic</option>
            <option value="all">Show all</option>
            <option value="developer">Developer mode</option>
          </select>
        </label>
        <p className="mt-2 text-xs text-muted">
          Applies to this tab. Show all keeps unavailable entries visible.
          Developer mode adds route templates. Extensions are managed in
          Connections.
        </p>
      </details>
      <div
        role="group"
        aria-label="Filter by status"
        className="flex flex-wrap gap-2"
      >
        {(['all', ...states] as const).map((status) => (
          <button
            key={status}
            type="button"
            aria-pressed={status === filter}
            className="rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold aria-pressed:border-brand aria-pressed:text-brand"
            onClick={() => setFilter(status)}
          >
            {status === 'all'
              ? 'All ' + keys.length
              : statusLabels[status] +
                ' ' +
                enabled.filter((key) => caps.status(key) === status).length}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted">
        Status counts exclude {keys.length - enabled.length} operations from
        extensions switched off.
      </p>
      <input
        type="search"
        className="w-full max-w-sm rounded-md border border-border bg-background p-2 text-sm"
        aria-label="Filter capabilities"
        placeholder="Find a feature or workspace"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {!matches.length && <p>No matching operations.</p>}
      <ul className="grid min-w-0 gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {matches.map((key) => {
          const item = registry[key]
          const queueEvidenceKey = (['queue', 'jobs'] as const).find((candidate) =>
            evidence[candidate]?.status === 'notConfigured' &&
            evidence[candidate]?.reason === 'Enable a durable queue in AgentOS.')
          const inheritedQueue = (key === 'queue' || key === 'jobs') && queueEvidenceKey && queueEvidenceKey !== key
          const result = inheritedQueue ? evidence[queueEvidenceKey] : evidence[key]
          const status = caps.status(key)
          return (
            <li
              key={key}
              className="min-w-0 space-y-2 rounded-xl border border-border bg-card p-4 text-xs"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">{item.title}</h3>
                <span className={'font-semibold ' + colors[status]}>
                  {caps.selected(key) ? statusLabels[status] : 'Extension off'}
                </span>
              </div>
              <p className="text-muted">{item.workspace}</p>
              <p>{caps.reason(key)}</p>
              <p className="text-muted">
                {result?.source || 'No evidence'}
                {inheritedQueue ? ` · via ${registry[queueEvidenceKey].path}` : ''}
                {result?.dbScope !== undefined ? ' · Database scoped' : ''}
                {result?.http ? ' · HTTP ' + result.http : ''} ·{' '}
                {result?.time
                  ? new Date(result.time).toLocaleString()
                  : 'Not checked'}
              </p>
              {visibility === 'developer' && (
                <code className="block break-all">
                  {item.method} {item.path}
                </code>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
