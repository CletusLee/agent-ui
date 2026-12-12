'use client'

import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ChevronRight,
  File,
  Folder,
  RefreshCw,
  Search
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useStore } from '@/store'
import { SourceUnavailable } from '../control/WorkspaceSource'
import {
  getAgentOSConfigSummaryAPI,
  getFileSystemContentAPI,
  getFileSystemEntriesAPI,
  getFileSystemFilesAPI,
  searchFileSystemAPI
} from '@/api/os'
import type {
  AgentOSComponentSummary,
  FileSystemContent,
  FileSystemEntrySummary,
  FileSystemPage,
  FileSystemScope
} from '@/types/os'

type ListingMode = 'entries' | 'files' | 'search'
const listingAccess = { entries: 'files', files: 'fileList', search: 'fileSearch' } as const
type LoadState = 'idle' | 'loading' | 'loaded' | 'error'

interface ListRequest {
  mode: ListingMode
  scope: FileSystemScope
  directory: string
  query: string
  page: number
  requestId: number
}

interface ContentRequest {
  scope: FileSystemScope
  path: string
  entryKey: string
  offset: number
  requestId: number
}

const describeError = (reason: unknown, fallback: string) =>
  reason instanceof Error ? reason.message : fallback

const formatBytes = (value?: number | null) => {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return 'Not returned'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

const formatUpdatedAt = (value?: number | null) => {
  if (typeof value !== 'number') return 'Not returned'
  const timestamp = new Date(value * 1000)
  return Number.isNaN(timestamp.getTime())
    ? 'Not returned'
    : timestamp.toLocaleString()
}

const parentDirectory = (path: string) =>
  path.replace(/\\/g, '/').split('/').filter(Boolean).slice(0, -1).join('/')

const FileSystemExplorer = ({
  endpoint,
  authToken,
  isEndpointActive,
  refreshKey
}: {
  endpoint: string
  authToken?: string
  isEndpointActive: boolean
  refreshKey: number
}) => {
  const caps = useCapabilities()
  const initial = useStore((state) => state.connections.find((c) => c.id === state.activeId)?.checks.config?.config)
  const [agents, setAgents] = useState<AgentOSComponentSummary[]>([])
  const [agentsLoading, setAgentsLoading] = useState(true)
  const [agentsError, setAgentsError] = useState<string | null>(null)
  const [agentRetry, setAgentRetry] = useState(0)
  const [scopeMode, setScopeMode] = useState<'agent' | 'namespace'>('agent')
  const [agentId, setAgentId] = useState('')
  const [namespace, setNamespace] = useState('')
  const [directory, setDirectory] = useState('')
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<ListingMode>('entries')
  const [request, setRequest] = useState<ListRequest | null>(null)
  const [result, setResult] = useState<FileSystemPage | null>(null)
  const [listState, setListState] = useState<LoadState>('idle')
  const [listError, setListError] = useState<string | null>(null)
  const [contentRequest, setContentRequest] = useState<ContentRequest | null>(
    null
  )
  const [content, setContent] = useState<FileSystemContent | null>(null)
  const [contentState, setContentState] = useState<LoadState>('idle')
  const [contentError, setContentError] = useState<string | null>(null)
  const previewRef = useRef<HTMLElement>(null)
  const previewOpener = useRef<HTMLButtonElement | null>(null)
  const focusPreview = useRef(false)
  const canList = !request || caps.allowed(listingAccess[request.mode])
  const canPreview = caps.allowed('fileContent')

  useEffect(() => {
    if (!isEndpointActive) {
      setAgents([])
      setAgentsError(null)
      setAgentsLoading(false)
      return
    }
    if (initial && !refreshKey && !agentRetry) {
      setAgents(initial.agents)
      setAgentsLoading(false)
      setAgentsError(initial.incomplete?.includes('agents') ? 'The configuration omitted some Agent records.' : null)
      return
    }
    const controller = new AbortController()
    setAgentsLoading(true)
    setAgentsError(null)
    getAgentOSConfigSummaryAPI(endpoint, authToken, controller.signal)
      .then((config) => {
        if (controller.signal.aborted) return
        setAgents(config.agents)
        if (config.incomplete?.includes('agents')) setAgentsError('The configuration omitted some Agent records.')
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setAgentsError(
            describeError(reason, 'Unable to load AgentOS Agents.')
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setAgentsLoading(false)
      })
    return () => controller.abort()
  }, [endpoint, authToken, isEndpointActive, refreshKey, agentRetry, initial])

  useEffect(() => {
    if (!request || !isEndpointActive || !canList) {
      if (!isEndpointActive || !canList) {
        setResult(null)
        setListError(null)
        setListState('idle')
      }
      return
    }
    const controller = new AbortController()
    setListState('loading')
    setListError(null)
    setResult(null)
    const load =
      request.mode === 'entries'
        ? getFileSystemEntriesAPI(
            endpoint,
            request.scope,
            request.directory,
            request.page,
            authToken,
            controller.signal
          )
        : request.mode === 'files'
          ? getFileSystemFilesAPI(
              endpoint,
              request.scope,
              request.query,
              request.page,
              authToken,
              controller.signal
            )
          : searchFileSystemAPI(
              endpoint,
              request.scope,
              request.query,
              request.directory,
              request.page,
              authToken,
              controller.signal
            )

    load
      .then((page) => {
        if (!controller.signal.aborted) {
          setResult(page)
          setListState('loaded')
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setListError(
            describeError(reason, 'Unable to load AgentOS FileSystem entries.')
          )
          setListState('error')
        }
      })
    return () => controller.abort()
  }, [request, endpoint, authToken, isEndpointActive, refreshKey, canList])

  useEffect(() => {
    if (!contentRequest || !isEndpointActive || !canPreview) {
      if (!isEndpointActive || !canPreview) {
        setContent(null)
        setContentError(null)
        setContentState('idle')
      }
      return
    }
    const controller = new AbortController()
    setContentState('loading')
    setContentError(null)
    getFileSystemContentAPI(
      endpoint,
      contentRequest.scope,
      contentRequest.path,
      contentRequest.offset,
      200,
      authToken,
      controller.signal
    )
      .then((response) => {
        if (!controller.signal.aborted) {
          setContent(response)
          setContentState('loaded')
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setContentError(describeError(reason, 'Unable to load file content.'))
          setContentState('error')
        }
      })
    return () => controller.abort()
  }, [contentRequest, endpoint, authToken, isEndpointActive, canPreview])

  useEffect(() => {
    if (contentRequest && focusPreview.current) {
      previewRef.current?.focus()
      focusPreview.current = false
    }
  }, [contentRequest])

  const currentScope = (): FileSystemScope =>
    scopeMode === 'agent'
      ? { agentId: agentId.trim() }
      : { namespace: namespace.trim() }

  const clearPreview = () => {
    setContentRequest(null)
    setContent(null)
    setContentError(null)
    setContentState('idle')
  }

  const clearScope = () => {
    setDirectory('')
    setQuery('')
    setMode('entries')
    setRequest(null)
    setResult(null)
    setListError(null)
    setListState('idle')
    clearPreview()
  }

  const loadList = (
    nextMode: ListingMode,
    nextPage = 1,
    overrideDirectory = directory
  ) => {
    if (!caps.allowed(listingAccess[nextMode])) return
    const scope = currentScope()
    if (!(scope.agentId || scope.namespace)) {
      setListError(
        scopeMode === 'agent'
          ? 'Select an Agent to choose a FileSystem scope.'
          : 'Enter a namespace to choose a FileSystem scope.'
      )
      setListState('error')
      return
    }
    const nextQuery = query.trim()
    if (nextMode === 'search' && !nextQuery) {
      setListError('Enter a search query before searching the FileSystem.')
      setListState('error')
      return
    }
    setMode(nextMode)
    setListError(null)
    setListState('loading')
    setResult(null)
    clearPreview()
    setRequest((current) => ({
      mode: nextMode,
      scope,
      directory: overrideDirectory.trim(),
      query: nextQuery,
      page: nextPage,
      requestId: (current?.requestId ?? 0) + 1
    }))
  }

  const retryList = () => {
    setRequest((current) =>
      current ? { ...current, requestId: current.requestId + 1 } : null
    )
  }

  const openFile = (
    path: string,
    entryKey: string,
    opener: HTMLButtonElement
  ) => {
    if (!request) return
    previewOpener.current = opener
    focusPreview.current = true
    setContent(null)
    setContentError(null)
    setContentState('loading')
    setContentRequest((current) => ({
      scope: request.scope,
      path,
      entryKey,
      offset: 0,
      requestId: (current?.requestId ?? 0) + 1
    }))
  }

  const openDirectory = (path: string) => {
    setDirectory(path)
    loadList('entries', 1, path)
  }

  const changePage = (nextPage: number) => {
    if (!request || nextPage < 1) return
    clearPreview()
    setListState('loading')
    setResult(null)
    setRequest((current) =>
      current
        ? {
            ...current,
            page: nextPage,
            requestId: current.requestId + 1
          }
        : null
    )
  }

  const retryContent = () => {
    setContentRequest((current) =>
      current ? { ...current, requestId: current.requestId + 1 } : null
    )
  }

  const canLoad =
    scopeMode === 'agent' ? Boolean(agentId.trim()) : Boolean(namespace.trim())
  const totalPages = Math.max(
    1,
    result?.meta.total_pages ??
      (result?.entries.length ? (request?.page ?? 1) : 1)
  )

  if (!isEndpointActive) {
    return (
      <div className="py-10 text-center text-sm text-muted">
        Connect to AgentOS to browse its FileSystem.
      </div>
    )
  }

  const scopeLabel = request?.scope.agentId || request?.scope.namespace
  const isUnconfigured = request && caps.status(listingAccess[request.mode]) === 'notConfigured'
  const actionLabels = {
    entries: 'Directory entries',
    files: 'Files',
    search: 'Search results'
  }
  const fieldClass =
    'mt-1.5 h-9 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm font-normal text-primary'

  return (
    <div className="space-y-4">
      <section
        className="min-w-0 rounded-xl border border-primary/10 bg-card"
        aria-label="File System scope and filters"
      >
        <header className="border-b border-primary/10 px-4 py-3">
          <h2 className="text-base font-semibold text-primary">
            File System scope
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            Choose an Agent or namespace, then browse or search its files.
          </p>
        </header>
        <div className="grid min-w-0 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="min-w-0 text-xs font-medium text-muted">
            Scope type
            <select
              value={scopeMode}
              onChange={(event) => {
                setScopeMode(event.target.value as 'agent' | 'namespace')
                clearScope()
              }}
              className={fieldClass}
            >
              <option value="agent">Agent</option>
              <option value="namespace">Namespace</option>
            </select>
          </label>
          {scopeMode === 'agent' ? (
            <label className="min-w-0 text-xs font-medium text-muted">
              Agent
              <select
                value={agentId}
                disabled={agentsLoading}
                onChange={(event) => {
                  setAgentId(event.target.value)
                  clearScope()
                }}
                className={fieldClass}
              >
                <option value="">
                  {agentsLoading ? 'Loading Agents…' : 'Choose an Agent'}
                </option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name || agent.id} · {agent.id}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="min-w-0 text-xs font-medium text-muted">
              Namespace
              <input
                value={namespace}
                onChange={(event) => {
                  setNamespace(event.target.value)
                  clearScope()
                }}
                placeholder="File System namespace"
                className={fieldClass}
              />
            </label>
          )}
          <label className="min-w-0 text-xs font-medium text-muted">
            Directory
            <input
              value={directory}
              onChange={(event) => setDirectory(event.target.value)}
              placeholder="Root directory"
              className={fieldClass}
            />
          </label>
          <label className="min-w-0 text-xs font-medium text-muted">
            File filter or search query
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && canLoad)
                  loadList(query.trim() ? 'search' : 'entries')
              }}
              placeholder="Optional filter"
              className={fieldClass}
            />
          </label>
          {agentsError && scopeMode === 'agent' && (
            <div
              role="status"
              className="col-span-full flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2"
            >
              <p className="text-xs text-destructive [overflow-wrap:anywhere]">
                The Agent list could not be loaded. {agentsError}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAgentRetry((current) => current + 1)}
              >
                Retry Agent list
              </Button>
            </div>
          )}
          {agents.length === 0 &&
            !agentsLoading &&
            !agentsError &&
            scopeMode === 'agent' && (
              <p role="status" className="col-span-full text-xs text-muted">
                AgentOS returned no Agents to select.
              </p>
            )}
          <div className="col-span-full flex flex-wrap items-center gap-2">
            {caps.visible('files') && <Button
              type="button"
              variant={mode === 'entries' ? 'default' : 'outline'}
              size="sm"
              disabled={!canLoad || !caps.allowed('files')}
              title={!caps.allowed('files') ? caps.reason('files') : undefined}
              onClick={() => loadList('entries')}
            >
              <Folder className="size-3.5" /> Browse entries
            </Button>}
            {caps.visible('fileList') && <Button
              type="button"
              variant={mode === 'files' ? 'default' : 'outline'}
              size="sm"
              disabled={!canLoad || !caps.allowed('fileList')}
              title={!caps.allowed('fileList') ? caps.reason('fileList') : undefined}
              onClick={() => loadList('files')}
            >
              <File className="size-3.5" /> List files
            </Button>}
            {caps.visible('fileSearch') && <Button
              type="button"
              variant={mode === 'search' ? 'default' : 'outline'}
              size="sm"
              disabled={!canLoad || !query.trim() || !caps.allowed('fileSearch')}
              title={!caps.allowed('fileSearch') ? caps.reason('fileSearch') : undefined}
              onClick={() => loadList('search')}
            >
              <Search className="size-3.5" /> Search files
            </Button>}
          </div>
        </div>
      </section>

      {!canList && request && <SourceUnavailable source={listingAccess[request.mode]} />}
      {canList && listState === 'idle' && (
        <p className="rounded-xl border border-primary/10 bg-card px-4 py-5 text-sm text-muted">
          {canLoad
            ? 'Choose a file operation to load this scope.'
            : 'Select an Agent or enter a namespace to get started.'}
        </p>
      )}
      {listState === 'loading' && (
        <p
          role="status"
          className="rounded-xl border border-primary/10 bg-card px-4 py-5 text-sm text-muted"
        >
          Loading{' '}
          {request
            ? actionLabels[request.mode].toLowerCase()
            : 'File System results'}
          …
        </p>
      )}
      {listState === 'error' && listError && (
        <div
          role="status"
          className={
            'min-w-0 rounded-xl border p-4 ' +
            (isUnconfigured
              ? 'border-primary/10 bg-card text-muted'
              : 'border-destructive/20 bg-destructive/5 text-destructive')
          }
        >
          <h3 className="text-base font-semibold">
            {isUnconfigured
              ? 'File System is not configured for this scope'
              : 'Could not load File System results'}
          </h3>
          <p className="mt-1 text-sm [overflow-wrap:anywhere]">{listError}</p>
          {request && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={retryList}
            >
              <RefreshCw className="size-3.5" /> Retry
            </Button>
          )}
        </div>
      )}

      {result && listState === 'loaded' && request && (
        <div
          className={
            'grid min-w-0 items-start gap-4 ' +
            (result.entries.length && canPreview
              ? 'min-[980px]:grid-cols-[minmax(0,1fr)_minmax(18rem,0.75fr)]'
              : '')
          }
        >
          <section
            className="min-w-0 rounded-xl border border-primary/10 bg-card"
            aria-label={actionLabels[request.mode]}
          >
            <header className="flex flex-wrap items-start justify-between gap-2 border-b border-primary/10 px-4 py-3">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-primary">
                  {actionLabels[request.mode]}
                </h3>
                <p className="mt-0.5 text-xs text-muted [overflow-wrap:anywhere]">
                  {request.scope.agentId ? 'Agent' : 'Namespace'} {scopeLabel}
                  {request.mode !== 'files' &&
                    (request.directory
                      ? ' · ' + request.directory
                      : ' · Root directory')}
                  {request.mode !== 'entries' &&
                    request.query &&
                    ' · ' + request.query}
                </p>
              </div>
              <span className="rounded bg-primaryAccent px-2 py-0.5 font-mono text-[11px] text-muted">
                {result.meta.total_count ?? result.entries.length} total
                {result.meta.search_time_ms !== undefined &&
                  ' · ' + result.meta.search_time_ms.toFixed(1) + ' ms'}
              </span>
              {request.mode === 'entries' && request.directory && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    openDirectory(parentDirectory(request.directory))
                  }
                >
                  <ArrowUp className="size-3.5" /> Parent directory
                </Button>
              )}
            </header>
            {result.usage && (
              <p className="border-b border-primary/10 px-4 py-2 text-xs text-muted">
                {result.usage.file_count ?? 'Not returned'} files ·{' '}
                {formatBytes(result.usage.total_bytes)} used ·{' '}
                {formatBytes(result.usage.bytes_limit)} limit
              </p>
            )}
            {result.entries.length === 0 ? (
              <p className="px-4 py-5 text-sm text-muted">
                {request.mode === 'search' ||
                (request.mode === 'files' && request.query)
                  ? 'No files matched this query.'
                  : 'No entries were returned for this scope.'}
              </p>
            ) : (
              <ul className="max-h-[32rem] divide-y divide-primary/10 overflow-y-auto">
                {result.entries.map((entry: FileSystemEntrySummary, index) => {
                  const isDirectory = entry.type === 'directory'
                  const Icon = isDirectory ? Folder : File
                  const entryKey = [entry.path, entry.line, index].join(':')
                  const selected =
                    !isDirectory && contentRequest?.entryKey === entryKey
                  return (
                    <li key={entryKey}>
                      <button
                        type="button"
                        disabled={isDirectory ? !caps.allowed('files') : !canPreview}
                        aria-pressed={isDirectory ? undefined : selected}
                        onClick={(event) => {
                          if (isDirectory) openDirectory(entry.path)
                          else
                            openFile(entry.path, entryKey, event.currentTarget)
                        }}
                        className={
                          'flex w-full min-w-0 items-start gap-2 border-l-2 px-3 py-2.5 text-left ' +
                          (selected
                            ? 'border-brand bg-accent'
                            : 'border-transparent hover:bg-primaryAccent/50')
                        }
                      >
                        <Icon
                          className="mt-0.5 size-4 shrink-0 text-muted"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          <span className="block text-sm font-semibold text-brand">
                            {entry.path}
                          </span>
                          {entry.snippet && (
                            <span className="mt-0.5 line-clamp-2 whitespace-pre-wrap text-xs text-muted">
                              {entry.snippet}
                            </span>
                          )}
                          <span className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-muted">
                            {entry.type && (
                              <span className="capitalize">{entry.type}</span>
                            )}
                            {entry.size_bytes !== undefined && (
                              <span>{formatBytes(entry.size_bytes)}</span>
                            )}
                            {entry.line != null && (
                              <span>Line {entry.line}</span>
                            )}
                            {entry.match_count !== undefined && (
                              <span>{entry.match_count} matches</span>
                            )}
                            {entry.updated_at != null && (
                              <span>
                                Updated {formatUpdatedAt(entry.updated_at)}
                              </span>
                            )}
                          </span>
                        </span>
                        <ChevronRight
                          className="mt-0.5 size-4 shrink-0 text-muted"
                          aria-hidden="true"
                        />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
            {totalPages > 1 && (
              <nav
                className="flex items-center justify-between gap-3 border-t border-primary/10 px-3 py-2"
                aria-label="File System pagination"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={request.page <= 1}
                  onClick={() => changePage(request.page - 1)}
                >
                  Previous
                </Button>
                <span className="text-xs text-muted">
                  Page {request.page} of {totalPages}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={request.page >= totalPages}
                  onClick={() => changePage(request.page + 1)}
                >
                  Next
                </Button>
              </nav>
            )}
          </section>

          {!canPreview && (contentRequest || caps.visible('fileContent')) && <SourceUnavailable source="fileContent" />}
          {result.entries.length > 0 && canPreview && (
            <aside
              ref={previewRef}
              tabIndex={-1}
              className="min-w-0 rounded-xl border border-t-[3px] border-primary/10 border-t-brand bg-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              aria-label="File preview"
            >
              <header className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b border-primary/10 px-4 py-3">
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-primary">
                    File preview
                  </h3>
                  {contentRequest && (
                    <p className="mt-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">
                      {contentRequest.path}
                    </p>
                  )}
                </div>
                {contentRequest && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      clearPreview()
                      previewOpener.current?.focus()
                    }}
                  >
                    Close preview
                  </Button>
                )}
              </header>
              <div className="space-y-3 p-4">
                {!contentRequest && (
                  <p className="text-sm text-muted">
                    Open a file from the results to load its contents.
                  </p>
                )}
                {contentState === 'loading' && (
                  <p role="status" className="text-sm text-muted">
                    Loading selected file content…
                  </p>
                )}
                {contentState === 'error' && contentError && (
                  <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
                    <p className="text-sm text-destructive [overflow-wrap:anywhere]">
                      {contentError}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={retryContent}
                    >
                      Retry preview
                    </Button>
                  </div>
                )}
                {content && contentState === 'loaded' && (
                  <>
                    <p className="text-xs text-muted">
                      {content.line_count ?? 'Line count unavailable'} lines ·{' '}
                      {formatBytes(content.size_bytes)} · offset{' '}
                      {content.offset ?? 0}
                      {content.truncated ? ' · more content available' : ''}
                    </p>
                    <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-lg border border-primary/10 bg-background p-3 font-mono text-xs leading-5 text-primary [overflow-wrap:anywhere]">
                      {content.content}
                    </pre>
                    {content.truncated && content.next_offset != null && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setContentRequest((current) =>
                            current
                              ? {
                                  ...current,
                                  offset: content.next_offset as number,
                                  requestId: current.requestId + 1
                                }
                              : null
                          )
                        }
                      >
                        Load next content section
                      </Button>
                    )}
                  </>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  )
}

export default FileSystemExplorer
