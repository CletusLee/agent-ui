'use client'

import { useState } from 'react'
import { FileCode2, Link2, RefreshCw, ShieldCheck, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { Connection } from '@/control/connections'
import { refreshManifestFromUrl } from '@/providers/manifestProvider'
import {
  evaluateManifestMatch,
  ManifestValidationError,
  parseMetadataManifestText
} from '@/providers/manifestSchema'
import {
  ALLOWED_MODES_BY_CATEGORY,
  CATEGORY_LABELS,
  CATEGORY_TO_EXTENSION,
  computeScopeKey,
  resolveSourcePreferences
} from '@/providers/scope'
import {
  removeConnectionLocalWorkItems,
  removeConnectionManifest,
  setConnectionCategorySource,
  setConnectionManifest,
  setConnectionProviderBinding,
  useProviderStore
} from '@/providers/store'
import { loadManifestFromGitProvider } from '@/providers/thirdPartyProvider'
import {
  PROVIDER_CATEGORIES,
  type ProviderCategory,
  type ProviderSourceMode,
  type WorkItemProviderKind
} from '@/providers/types'
import { importConnectionWorkItems } from '@/providers/workItemsProvider'
import { commitConnections, useStore } from '@/store'

const MODE_LABELS: Record<ProviderSourceMode, string> = {
  native: 'Native / Derived only',
  manifest: 'Metadata Manifest v1',
  provider: 'Configured Provider',
  legacy: 'Legacy /factory/*'
}

const MATCH_BADGES = {
  matched: { label: 'Matched', tone: 'good' },
  outdated: { label: 'Outdated', tone: 'warn' },
  unverified: { label: 'Unverified', tone: 'neutral' },
  missing: { label: 'Missing', tone: 'neutral' }
} as const

export default function MetadataSourcesPanel({
  connection
}: {
  connection: Connection
}) {
  const preferencesMap = useProviderStore((s) => s.preferencesByConnection)
  const bindingsMap = useProviderStore((s) => s.bindingsByConnection)
  const manifestsMap = useProviderStore((s) => s.manifestsByConnection)
  const workItemsMap = useProviderStore((s) => s.workItemsByConnection)
  const verifiedMap = useProviderStore((s) => s.verifiedDeploymentByScope)

  const prefs = resolveSourcePreferences(
    connection.extensions ?? [],
    preferencesMap[connection.id]
  )
  const binding = bindingsMap[connection.id] ?? {}
  const storedManifest = manifestsMap[connection.id]
  const activeManifest =
    storedManifest && storedManifest.baseUrl === connection.baseUrl
      ? storedManifest
      : undefined
  const localWorkItems = workItemsMap[connection.id]
  const activeWorkItems =
    localWorkItems && localWorkItems.baseUrl === connection.baseUrl
      ? localWorkItems
      : undefined

  const scopeKey = computeScopeKey({
    connectionId: connection.id,
    baseUrl: connection.baseUrl,
    credentialVersion: connection.revision,
    dataVersion: connection.checks.info?.version,
    deploymentId: binding.deploymentId ?? connection.checks.info?.osId,
    projectId: binding.langfuseProjectId,
    extensions: connection.extensions ?? []
  })
  const verified = verifiedMap[scopeKey]
  const match = evaluateManifestMatch(
    activeManifest?.manifest,
    binding.deploymentId,
    verified
  )
  const badge = MATCH_BADGES[match.status]

  const [manifestUrlInput, setManifestUrlInput] = useState(
    binding.manifestUrl ?? ''
  )
  const [gitSource, setGitSource] = useState<'github' | 'gitlab'>('github')
  const [gitRepo, setGitRepo] = useState(binding.manifestRepo ?? '')
  const [gitPath, setGitPath] = useState(
    binding.manifestPath ?? 'manifest-v1.json'
  )
  const [gitRef, setGitRef] = useState(binding.manifestRef ?? 'main')
  const [manifestError, setManifestError] = useState('')
  const [workItemsError, setWorkItemsError] = useState('')
  const [busy, setBusy] = useState(false)

  function handleCategoryChange(
    category: ProviderCategory,
    nextMode: ProviderSourceMode
  ) {
    setConnectionCategorySource(connection.id, category, nextMode)
    const ext = CATEGORY_TO_EXTENSION[category]
    const currentExts = connection.extensions ?? []
    const shouldHaveExt = nextMode === 'legacy'
    if (shouldHaveExt !== currentExts.includes(ext)) {
      const nextExts = shouldHaveExt
        ? [...currentExts, ext]
        : currentExts.filter((item) => item !== ext)
      const state = useStore.getState()
      const rows = state.connections.map((row) =>
        row.id === connection.id
          ? { ...row, extensions: nextExts, revision: row.revision + 1 }
          : row
      )
      commitConnections(rows, state.activeId, state.selectedId, true)
    }
  }

  async function handleManifestFile(file?: File) {
    if (!file) return
    setManifestError('')
    try {
      const text = await file.text()
      const parsed = parseMetadataManifestText(text)
      setConnectionManifest(connection.id, {
        baseUrl: connection.baseUrl,
        manifest: parsed,
        origin: 'file',
        sourceLocation: file.name,
        loadedAt: Date.now()
      })
      toast.success('Manifest imported', {
        description: `${parsed.deployment_id} @ ${parsed.revision}`
      })
    } catch (error) {
      setManifestError(
        error instanceof ManifestValidationError || error instanceof Error
          ? error.message
          : 'Manifest file could not be imported.'
      )
    }
  }

  async function handleManifestUrlLoad() {
    if (!manifestUrlInput.trim()) return
    setBusy(true)
    setManifestError('')
    try {
      const parsed = await refreshManifestFromUrl({
        connectionId: connection.id,
        baseUrl: connection.baseUrl,
        environment: connection.environment,
        url: manifestUrlInput
      })
      setConnectionProviderBinding(connection.id, {
        ...binding,
        manifestSourceKind: 'url',
        manifestUrl: manifestUrlInput.trim()
      })
      toast.success('Manifest loaded from URL', {
        description: `${parsed.deployment_id} @ ${parsed.revision}`
      })
    } catch (error) {
      setManifestError(
        error instanceof Error ? error.message : 'Unable to fetch manifest URL.'
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleGitManifestLoad() {
    if (!gitRepo.trim() || !gitPath.trim()) {
      setManifestError('Enter repository/project and JSON path.')
      return
    }
    setBusy(true)
    setManifestError('')
    try {
      const parsed = await loadManifestFromGitProvider({
        connectionId: connection.id,
        baseUrl: connection.baseUrl,
        source: gitSource,
        target: gitRepo,
        path: gitPath,
        ref: gitRef
      })
      setConnectionProviderBinding(connection.id, {
        ...binding,
        manifestSourceKind: gitSource,
        manifestRepo: gitRepo.trim(),
        manifestPath: gitPath.trim(),
        manifestRef: gitRef.trim() || 'main'
      })
      toast.success(`Manifest loaded from ${gitSource}`, {
        description: `${parsed.deployment_id} @ ${parsed.revision}`
      })
    } catch (error) {
      setManifestError(
        error instanceof Error
          ? error.message
          : `Unable to load manifest from ${gitSource}.`
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleWorkItemsFile(file?: File) {
    if (!file) return
    setWorkItemsError('')
    try {
      const text = await file.text()
      const items = importConnectionWorkItems({
        connectionId: connection.id,
        baseUrl: connection.baseUrl,
        rawText: text,
        sourceLabel: file.name
      })
      setConnectionProviderBinding(connection.id, {
        ...binding,
        workItemProvider: 'local-json'
      })
      setConnectionCategorySource(connection.id, 'workItems', 'provider')
      toast.success('Work items imported', {
        description: `${items.length} read-only items loaded.`
      })
    } catch (error) {
      setWorkItemsError(
        error instanceof Error ? error.message : 'Invalid work items JSON.'
      )
    }
  }

  return (
    <section className="cp-panel" aria-label="Metadata and external providers">
      <div className="cp-head">
        <h2>
          <FileCode2 />
          Metadata &amp; Provider Sources
        </h2>
        <span className={'cp-tag ' + badge.tone}>
          Manifest: {badge.label}
        </span>
      </div>
      <div className="cp-note">
        <ShieldCheck />
        Choose supplementary sources per capability for{' '}
        <strong>{connection.name}</strong>. Native AgentOS works with all
        sources set to Native-only. Switching never falls back silently or
        mutates AgentOS.
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {PROVIDER_CATEGORIES.map((category) => (
          <label key={category} className="grid gap-1 text-xs font-medium">
            {CATEGORY_LABELS[category]}
            <select
              aria-label={`Source for ${CATEGORY_LABELS[category]}`}
              value={prefs[category]}
              onChange={(event) =>
                handleCategoryChange(
                  category,
                  event.target.value as ProviderSourceMode
                )
              }
              className="rounded-md border border-border bg-background p-2 text-xs font-normal"
            >
              {ALLOWED_MODES_BY_CATEGORY[category].map((mode) => (
                <option key={mode} value={mode}>
                  {MODE_LABELS[mode]}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-border bg-background p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Metadata Manifest v1</h3>
            {activeManifest && (
              <button
                type="button"
                className="cp-btn"
                onClick={() => {
                  removeConnectionManifest(connection.id)
                  toast.success('Manifest removed')
                }}
              >
                <Trash2 /> Remove
              </button>
            )}
          </div>
          <p className="text-muted">{match.reason}</p>
          {activeManifest && (
            <dl className="grid gap-1 rounded-lg border border-border bg-card p-3 sm:grid-cols-2">
              <div>
                <dt className="text-muted">Deployment ID</dt>
                <dd className="font-mono">{activeManifest.manifest.deployment_id}</dd>
              </div>
              <div>
                <dt className="text-muted">Revision</dt>
                <dd className="font-mono">{activeManifest.manifest.revision}</dd>
              </div>
              <div>
                <dt className="text-muted">Generated at</dt>
                <dd>{activeManifest.manifest.generated_at}</dd>
              </div>
              <div>
                <dt className="text-muted">Collections</dt>
                <dd>
                  {[
                    activeManifest.manifest.agents !== undefined
                      ? `${activeManifest.manifest.agents.length} agents`
                      : null,
                    activeManifest.manifest.teams !== undefined
                      ? `${activeManifest.manifest.teams.length} teams`
                      : null,
                    activeManifest.manifest.workflows !== undefined
                      ? `${activeManifest.manifest.workflows.length} workflows`
                      : null,
                    activeManifest.manifest.skills !== undefined
                      ? `${activeManifest.manifest.skills.length} skills`
                      : null
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'None'}
                </dd>
              </div>
            </dl>
          )}
          <label className="grid gap-1 font-medium">
            Bound Deployment ID (optional)
            <input
              type="text"
              placeholder={connection.checks.info?.osId || 'e.g. demo-local'}
              value={binding.deploymentId ?? ''}
              onChange={(event) =>
                setConnectionProviderBinding(connection.id, {
                  ...binding,
                  deploymentId: event.target.value.trim() || undefined
                })
              }
              className="rounded-md border border-border bg-card p-2 font-mono text-xs font-normal"
            />
          </label>
          <label className="grid gap-1 font-medium">
            <span className="inline-flex items-center gap-1.5">
              <Upload className="size-3.5" /> Import Manifest JSON file
            </span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={(event) => void handleManifestFile(event.target.files?.[0])}
              className="text-xs"
            />
          </label>
          <div className="grid gap-2">
            <label className="grid gap-1 font-medium">
              <span className="inline-flex items-center gap-1.5">
                <Link2 className="size-3.5" /> Controlled Manifest URL
              </span>
              <div className="flex flex-wrap gap-2">
                <input
                  type="url"
                  value={manifestUrlInput}
                  placeholder="https://example.org/manifest-v1.json"
                  onChange={(event) => setManifestUrlInput(event.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-border bg-card p-2 text-xs font-normal"
                />
                <button
                  type="button"
                  disabled={busy || !manifestUrlInput.trim()}
                  className="cp-btn"
                  onClick={() => void handleManifestUrlLoad()}
                >
                  <RefreshCw /> Fetch URL
                </button>
              </div>
            </label>
          </div>
          <details className="rounded-lg border border-border bg-card p-2.5">
            <summary className="cursor-pointer font-medium">
              Load Manifest from GitHub / GitLab (Server Provider)
            </summary>
            <div className="mt-2 grid gap-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  aria-label="Git manifest provider"
                  value={gitSource}
                  onChange={(e) =>
                    setGitSource(e.target.value as 'github' | 'gitlab')
                  }
                  className="rounded-md border border-border bg-background p-2 text-xs"
                >
                  <option value="github">GitHub</option>
                  <option value="gitlab">GitLab</option>
                </select>
                <input
                  type="text"
                  placeholder={
                    gitSource === 'github' ? 'owner/repo' : 'group/project'
                  }
                  value={gitRepo}
                  onChange={(e) => setGitRepo(e.target.value)}
                  className="rounded-md border border-border bg-background p-2 text-xs"
                />
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  placeholder="docs/manifest-v1.json"
                  value={gitPath}
                  onChange={(e) => setGitPath(e.target.value)}
                  className="rounded-md border border-border bg-background p-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="main"
                  value={gitRef}
                  onChange={(e) => setGitRef(e.target.value)}
                  className="rounded-md border border-border bg-background p-2 text-xs"
                />
              </div>
              <button
                type="button"
                disabled={busy}
                className="cp-btn"
                onClick={() => void handleGitManifestLoad()}
              >
                Load from {gitSource}
              </button>
            </div>
          </details>
          {manifestError && (
            <p role="alert" className="bad">
              {manifestError}
            </p>
          )}
        </div>

        <div className="space-y-3 rounded-xl border border-border bg-background p-4 text-xs">
          <h3 className="text-sm font-semibold">
            Work Item &amp; Langfuse Provider Bindings
          </h3>
          <label className="grid gap-1 font-medium">
            Work Item Provider source
            <select
              value={binding.workItemProvider ?? 'local-json'}
              onChange={(event) =>
                setConnectionProviderBinding(connection.id, {
                  ...binding,
                  workItemProvider: event.target.value as WorkItemProviderKind
                })
              }
              className="rounded-md border border-border bg-card p-2 text-xs font-normal"
            >
              <option value="local-json">Local Work Items JSON</option>
              <option value="server">UI Server Work Items (/api/providers/work-items)</option>
              <option value="github">GitHub Issues (Server)</option>
              <option value="gitlab">GitLab Issues (Server)</option>
              <option value="jira">Jira Issues (Server)</option>
              <option value="none">Disabled</option>
            </select>
          </label>
          {(binding.workItemProvider === 'github' ||
            binding.workItemProvider === 'gitlab' ||
            binding.workItemProvider === 'jira') && (
            <label className="grid gap-1 font-medium">
              {binding.workItemProvider === 'github'
                ? 'GitHub Repository (owner/repo)'
                : binding.workItemProvider === 'gitlab'
                  ? 'GitLab Project (id or path)'
                  : 'Jira Project Key'}
              <input
                type="text"
                value={binding.workItemTarget ?? ''}
                placeholder={
                  binding.workItemProvider === 'jira' ? 'PAY' : 'org/repo'
                }
                onChange={(event) =>
                  setConnectionProviderBinding(connection.id, {
                    ...binding,
                    workItemTarget: event.target.value.trim() || undefined
                  })
                }
                className="rounded-md border border-border bg-card p-2 text-xs font-normal"
              />
            </label>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="grid gap-1 font-medium">
              Import Local Work Items JSON
              <input
                type="file"
                accept=".json,application/json"
                onChange={(event) =>
                  void handleWorkItemsFile(event.target.files?.[0])
                }
                className="text-xs font-normal"
              />
            </label>
            {activeWorkItems && (
              <button
                type="button"
                className="cp-btn"
                onClick={() => removeConnectionLocalWorkItems(connection.id)}
              >
                <Trash2 /> Clear ({activeWorkItems.items.length})
              </button>
            )}
          </div>
          {workItemsError && (
            <p role="alert" className="bad">
              {workItemsError}
            </p>
          )}
          <label className="cp-checkbox">
            <input
              type="checkbox"
              checked={Boolean(binding.sendWorkItemHeaders)}
              onChange={(event) =>
                setConnectionProviderBinding(connection.id, {
                  ...binding,
                  sendWorkItemHeaders: event.target.checked
                })
              }
            />
            Send Factory context headers (X-Agno-Work-Id / X-Agno-Scenario-Id) on workflow runs
          </label>
          <p className="text-muted">
            Keep unchecked for vanilla AgentOS deployments; work items still
            populate the standard message input.
          </p>
          <label className="grid gap-1 font-medium">
            Langfuse Project Binding (optional)
            <input
              type="text"
              placeholder="e.g. agno-poc"
              value={binding.langfuseProjectId ?? ''}
              onChange={(event) =>
                setConnectionProviderBinding(connection.id, {
                  ...binding,
                  langfuseProjectId: event.target.value.trim() || undefined
                })
              }
              className="rounded-md border border-border bg-card p-2 text-xs font-normal"
            />
          </label>
        </div>
      </div>
    </section>
  )
}
