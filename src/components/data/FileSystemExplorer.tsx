'use client'

import { useEffect, useState } from 'react'
import { ArrowUp, File, Folder, RefreshCw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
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
  offset: number
  requestId: number
}

const describeError = (reason: unknown, fallback: string) =>
  reason instanceof Error ? reason.message : fallback

const formatBytes = (value?: number | null) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Not returned'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

const formatUpdatedAt = (value?: number | null) => {
  if (typeof value !== 'number') return 'Not returned'
  const timestamp = new Date(value * 1000)
  return Number.isNaN(timestamp.getTime()) ? 'Not returned' : timestamp.toLocaleString()
}

const parentDirectory = (path: string) => path.replace(/\\/g, '/').split('/').filter(Boolean).slice(0, -1).join('/')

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
  const [agents, setAgents] = useState<AgentOSComponentSummary[]>([])
  const [agentsLoading, setAgentsLoading] = useState(false)
  const [agentsError, setAgentsError] = useState<string | null>(null)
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
  const [contentRequest, setContentRequest] = useState<ContentRequest | null>(null)
  const [content, setContent] = useState<FileSystemContent | null>(null)
  const [contentState, setContentState] = useState<LoadState>('idle')
  const [contentError, setContentError] = useState<string | null>(null)

  useEffect(() => {
    if (!isEndpointActive) {
      setAgents([])
      setAgentsError(null)
      setAgentsLoading(false)
      return
    }
    const controller = new AbortController()
    setAgentsLoading(true)
    setAgentsError(null)
    getAgentOSConfigSummaryAPI(endpoint, authToken, controller.signal)
      .then((config) => {
        if (!controller.signal.aborted) setAgents(config.agents)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setAgentsError(describeError(reason, 'Unable to load AgentOS Agents.'))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setAgentsLoading(false)
      })
    return () => controller.abort()
  }, [endpoint, authToken, isEndpointActive, refreshKey])

  useEffect(() => {
    if (!request || !isEndpointActive) {
      if (!isEndpointActive) {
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
    const load = request.mode === 'entries'
      ? getFileSystemEntriesAPI(endpoint, request.scope, request.directory, request.page, authToken, controller.signal)
      : request.mode === 'files'
        ? getFileSystemFilesAPI(endpoint, request.scope, request.query, request.page, authToken, controller.signal)
        : searchFileSystemAPI(endpoint, request.scope, request.query, request.directory, request.page, authToken, controller.signal)

    load.then((page) => {
      if (!controller.signal.aborted) {
        setResult(page)
        setListState('loaded')
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        setListError(describeError(reason, 'Unable to load AgentOS FileSystem entries.'))
        setListState('error')
      }
    })
    return () => controller.abort()
  }, [request, endpoint, authToken, isEndpointActive, refreshKey])

  useEffect(() => {
    if (!contentRequest || !isEndpointActive) {
      if (!isEndpointActive) {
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
    ).then((response) => {
      if (!controller.signal.aborted) {
        setContent(response)
        setContentState('loaded')
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        setContentError(describeError(reason, 'Unable to load file content.'))
        setContentState('error')
      }
    })
    return () => controller.abort()
  }, [contentRequest, endpoint, authToken, isEndpointActive])

  const currentScope = (): FileSystemScope => scopeMode === 'agent'
    ? { agentId: agentId.trim() }
    : { namespace: namespace.trim() }

  const clearResults = () => {
    setRequest(null)
    setResult(null)
    setListError(null)
    setListState('idle')
    setContentRequest(null)
    setContent(null)
    setContentError(null)
    setContentState('idle')
  }

  const loadList = (
    nextMode: ListingMode,
    nextPage = 1,
    overrideDirectory = directory
  ) => {
    const scope = currentScope()
    if (!(scope.agentId || scope.namespace)) {
      setListError(scopeMode === 'agent' ? 'Select an Agent to choose a FileSystem scope.' : 'Enter a namespace to choose a FileSystem scope.')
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
    setContentRequest(null)
    setContent(null)
    setContentError(null)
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
    setRequest((current) => current ? { ...current, requestId: current.requestId + 1 } : null)
  }

  const openFile = (path: string) => {
    if (!request) return
    setContent(null)
    setContentError(null)
    setContentRequest((current) => ({
      scope: request.scope,
      path,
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
    setRequest((current) => current ? {
      ...current,
      page: nextPage,
      requestId: current.requestId + 1
    } : null)
  }

  const retryContent = () => {
    setContentRequest((current) => current ? { ...current, requestId: current.requestId + 1 } : null)
  }

  const canLoad = scopeMode === 'agent' ? Boolean(agentId.trim()) : Boolean(namespace.trim())
  const totalPages = Math.max(1, result?.meta.total_pages ?? (result?.entries.length ? request?.page ?? 1 : 1))

  if (!isEndpointActive) {
    return <div className="py-10 text-center text-sm text-muted">Connect to AgentOS to browse its FileSystem.</div>
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wide text-primary">AgentOS FileSystem</h2>
          <p className="mt-1 text-[11px] leading-5 text-muted">
            Read-only entries, file listing, search, and on-demand content preview. File content is requested only when you open a listed file and is kept in page memory.
          </p>
        </div>
        <span className="text-[10px] text-muted">No database filter</span>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border border-primary/10 bg-background p-3 sm:grid-cols-2">
        <label className="block text-[10px] font-medium uppercase tracking-wide text-muted">
          Scope type
          <select
            value={scopeMode}
            onChange={(event) => {
              setScopeMode(event.target.value as 'agent' | 'namespace')
              clearResults()
            }}
            className="mt-1 h-10 w-full rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <option value="agent">Agent</option>
            <option value="namespace">Namespace</option>
          </select>
        </label>

        {scopeMode === 'agent' ? (
          <label className="block min-w-0 text-[10px] font-medium uppercase tracking-wide text-muted">
            Agent
            <select
              value={agentId}
              disabled={agentsLoading}
              onChange={(event) => {
                setAgentId(event.target.value)
                clearResults()
              }}
              className="mt-1 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="">Choose an Agent</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>{agent.name || agent.id} · {agent.id}</option>
              ))}
            </select>
          </label>
        ) : (
          <label className="block min-w-0 text-[10px] font-medium uppercase tracking-wide text-muted">
            Namespace
            <input
              value={namespace}
              onChange={(event) => {
                setNamespace(event.target.value)
                clearResults()
              }}
              placeholder="Enter a FileSystem namespace"
              className="mt-1 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </label>
        )}

        <label className="block min-w-0 text-[10px] font-medium uppercase tracking-wide text-muted">
          Directory (optional)
          <input
            value={directory}
            onChange={(event) => setDirectory(event.target.value)}
            placeholder="Filesystem root"
            className="mt-1 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </label>
        <label className="block min-w-0 text-[10px] font-medium uppercase tracking-wide text-muted">
          File filter or search query
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && mode === 'search') loadList('search')
            }}
            placeholder="Optional filter"
            className="mt-1 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </label>
        {agentsError && scopeMode === 'agent' && (
          <p role="status" className="break-words text-[10px] text-muted sm:col-span-2">
            The Agent list could not be loaded. {agentsError}
          </p>
        )}
        {agents.length === 0 && !agentsLoading && !agentsError && scopeMode === 'agent' && (
          <p role="status" className="text-[10px] text-muted sm:col-span-2">AgentOS returned no Agents to select.</p>
        )}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="button" variant={mode === 'entries' ? 'default' : 'outline'} size="sm" disabled={!canLoad} onClick={() => loadList('entries')}>
            <Folder className="size-3.5" /> Browse entries
          </Button>
          <Button type="button" variant={mode === 'files' ? 'default' : 'outline'} size="sm" disabled={!canLoad} onClick={() => loadList('files')}>
            <File className="size-3.5" /> List files
          </Button>
          <Button type="button" variant={mode === 'search' ? 'default' : 'outline'} size="sm" disabled={!canLoad || !query.trim()} onClick={() => loadList('search')}>
            <Search className="size-3.5" /> Search files
          </Button>
        </div>
      </div>

      {listState === 'loading' && <div className="py-8 text-center text-sm text-muted">Loading FileSystem entries…</div>}
      {listState === 'error' && listError && (
        <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-4">
          <p className="break-words text-sm text-destructive">{listError}</p>
          {request && (
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={retryList}>
              <RefreshCw className="size-3.5" /> Retry
            </Button>
          )}
        </div>
      )}

      {result && listState === 'loaded' && request && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 pb-3">
            <div>
              <h3 className="text-xs font-medium text-primary">
                {request.mode === 'entries' ? 'Directory entries' : request.mode === 'files' ? 'Files' : 'Search results'}
              </h3>
              <p className="mt-1 text-[10px] text-muted">
                {result.meta.total_count ?? result.entries.length} total · Page {request.page} of {totalPages}
                {result.meta.search_time_ms !== undefined ? ` · ${result.meta.search_time_ms.toFixed(1)} ms` : ''}
              </p>
            </div>
            {request.mode === 'entries' && request.directory && (
              <Button type="button" variant="ghost" size="sm" onClick={() => openDirectory(parentDirectory(request.directory))}>
                <ArrowUp className="size-3.5" /> Parent directory
              </Button>
            )}
          </div>

          {result.usage && (
            <p className="text-[10px] text-muted">
              Usage: {result.usage.file_count ?? 'Not returned'} files · {formatBytes(result.usage.total_bytes)} used · {formatBytes(result.usage.bytes_limit)} limit
            </p>
          )}

          {result.entries.length === 0 ? (
            <div className="rounded-xl border border-primary/10 p-5 text-sm text-muted">
              No FileSystem entries were returned for this query. The scoped request succeeded with an empty result.
            </div>
          ) : (
            <div className="space-y-2">
              {result.entries.map((entry: FileSystemEntrySummary) => {
                const isDirectory = entry.type === 'directory'
                const Icon = isDirectory ? Folder : File
                return (
                  <article key={`${entry.path}:${entry.line ?? ''}`} className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-2">
                        <Icon className="mt-0.5 size-4 shrink-0 text-muted" />
                        <div className="min-w-0">
                          {isDirectory ? (
                            <button type="button" className="break-all text-left text-xs font-medium text-primary underline-offset-2 hover:underline" onClick={() => openDirectory(entry.path)}>
                              {entry.path}
                            </button>
                          ) : (
                            <button type="button" className="break-all text-left text-xs font-medium text-primary underline-offset-2 hover:underline" onClick={() => openFile(entry.path)}>
                              {entry.path}
                            </button>
                          )}
                          {entry.snippet && <p className="mt-1 whitespace-pre-wrap break-words text-[11px] text-muted">{entry.snippet}</p>}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
                        {entry.type && <span>{entry.type}</span>}
                        {entry.size_bytes !== undefined && <span>{formatBytes(entry.size_bytes)}</span>}
                        {entry.line !== undefined && entry.line !== null && <span>Line {entry.line}</span>}
                        {entry.match_count !== undefined && <span>{entry.match_count} matches</span>}
                        {entry.updated_at !== undefined && <span>Updated {formatUpdatedAt(entry.updated_at)}</span>}
                        {!isDirectory && <Button type="button" variant="outline" size="sm" onClick={() => openFile(entry.path)}>Preview</Button>}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-primary/10 pt-3">
            <Button type="button" variant="ghost" size="sm" disabled={request.page <= 1} onClick={() => changePage(request.page - 1)}>Previous</Button>
            <span className="text-[10px] text-muted">Page {request.page} of {totalPages}</span>
            <Button type="button" variant="ghost" size="sm" disabled={request.page >= totalPages} onClick={() => changePage(request.page + 1)}>Next</Button>
          </div>
        </section>
      )}

      {contentRequest && (
        <section className="space-y-3 rounded-xl border border-primary/10 bg-background p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-xs font-medium text-primary">File preview</h3>
              <p className="mt-1 break-all font-mono text-[10px] text-muted">{contentRequest.path}</p>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => {
              setContentRequest(null)
              setContent(null)
              setContentError(null)
              setContentState('idle')
            }}>Close preview</Button>
          </div>
          {contentState === 'loading' && <p className="text-xs text-muted">Loading selected file content…</p>}
          {contentState === 'error' && contentError && (
            <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
              <p className="break-words text-xs text-destructive">{contentError}</p>
              <Button type="button" variant="outline" size="sm" className="mt-2" onClick={retryContent}>Retry</Button>
            </div>
          )}
          {content && contentState === 'loaded' && (
            <>
              <p className="text-[10px] text-muted">
                {content.line_count ?? 'Not returned'} lines · {formatBytes(content.size_bytes)} · offset {content.offset ?? 0}
                {content.truncated ? ' · more content available' : ''}
              </p>
              <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-primary/10 bg-primaryAccent/20 p-3 font-mono text-[11px] leading-5 text-primary">{content.content}</pre>
              {content.truncated && content.next_offset !== undefined && content.next_offset !== null && (
                <Button type="button" variant="outline" size="sm" onClick={() => setContentRequest((current) => current ? {
                  ...current,
                  offset: content.next_offset as number,
                  requestId: current.requestId + 1
                } : null)}>Load next content section</Button>
              )}
            </>
          )}
        </section>
      )}
    </div>
  )
}

export default FileSystemExplorer
