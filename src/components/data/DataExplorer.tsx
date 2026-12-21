'use client'

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import {
  parseAsInteger,
  parseAsString,
  parseAsStringEnum,
  useQueryStates
} from 'nuqs'
import {
  BookOpen,
  Brain,
  ChevronRight,
  FileText,
  GraduationCap,
  RefreshCw,
  Search
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useCapabilities } from '@/hooks/useCapabilities'
import { SourceUnavailable, useDatabaseOptions } from '../control/WorkspaceSource'
import FileSystemExplorer from './FileSystemExplorer'
import {
  isRbac403Message,
  getKnowledgeConfigAPI,
  getKnowledgeContentAPI,
  getLearningsAPI,
  getMemoriesAPI,
  readPageMeta,
  searchKnowledgeAPI,
  type ReadOnlyRecordPage
} from '@/api/os'
import { useStore } from '@/store'
import { recordKnowledgeSearchResult } from '@/control/transport'

const dataSections = ['knowledge', 'memory', 'learnings', 'filesystem'] as const
type DataSection = (typeof dataSections)[number]
const knowledgeViews = ['configuration', 'content', 'search'] as const
type KnowledgeView = (typeof knowledgeViews)[number]
const knowledgeAccess = {
  configuration: 'knowledge',
  content: 'knowledgeContent',
  search: 'knowledgeSearch'
} as const
const dataAccess = {
  memory: ['memories'],
  learnings: ['learnings'],
  knowledge: ['knowledge', 'knowledgeContent'],
  filesystem: ['files', 'fileList', 'fileSearch']
} as const
type KnowledgeSearchType = 'vector' | 'keyword' | 'hybrid'

function checkRecordPage(result: ReadOnlyRecordPage, page: number) {
  if (
    !Array.isArray(result?.data) ||
    !result.data.every((row) => row && typeof row === 'object' && !Array.isArray(row)) ||
    !result.meta
  ) {
    throw new Error('AgentOS returned an invalid record list.')
  }
  readPageMeta(result.meta, page, result.data.length)
}

interface KnowledgeSearchRequest {
  query: string
  searchType: KnowledgeSearchType
  maxResults: number
  dbId: string | null
  vectorDbId: string
  requestId: number
}

const sectionLabels: Record<DataSection, string> = {
  memory: 'Memory',
  learnings: 'Learnings',
  knowledge: 'Knowledge',
  filesystem: 'File System'
}

const sectionIcons = {
  memory: Brain,
  learnings: GraduationCap,
  knowledge: BookOpen,
  filesystem: FileText
}

const formatValue = (value: unknown) => {
  if (value === null || value === undefined || value === '')
    return 'Not returned'
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}

const formatTimestamp = (value: unknown) => {
  if (typeof value !== 'number' && typeof value !== 'string')
    return 'Not returned'
  const date = new Date(
    typeof value === 'number' && value < 1_000_000_000_000
      ? value * 1000
      : value
  )
  return Number.isNaN(date.getTime()) ? 'Not returned' : date.toLocaleString()
}

const JsonDetails = ({ label, value }: { label: string; value: unknown }) => (
  <details className="min-w-0 rounded-lg border border-primary/10 bg-background">
    <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-primary">
      {label}
    </summary>
    <pre className="max-h-80 min-w-0 overflow-auto whitespace-pre-wrap border-t border-primary/10 p-3 font-mono text-xs leading-5 text-muted [overflow-wrap:anywhere]">
      {formatValue(value)}
    </pre>
  </details>
)

const ErrorPanel = ({
  message,
  onRetry
}: {
  message: string
  onRetry: () => void
}) => {
  if (isRbac403Message(message)) {
    return (
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-5">
        <p className="break-words text-sm text-amber-900">
          Your role cannot access these datasets. Sensitive permissions are denied by default. Ask a platform administrator to grant knowledge.read or memory.read under Control Plane → Accounts & Permissions.
        </p>
      </div>
    )
  }
  return (
    <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-5">
      <p className="break-words text-sm text-destructive">{message}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onRetry}
        className="mt-3"
      >
        Retry
      </Button>
    </div>
  )
}

const RecordCollection = ({
  title,
  count,
  description,
  empty,
  entries,
  children
}: {
  title: string
  count?: number
  description?: string
  empty: string
  entries: Array<{
    id: string
    title: string
    subtitle?: string
    label?: string
  }>
  children: (index: number) => ReactNode
}) => {
  const [selectedId, setSelectedId] = useState('')
  const activeIndex = entries.findIndex((entry) => entry.id === selectedId)
  const index = activeIndex === -1 ? 0 : activeIndex
  const selected = entries[index]

  return (
    <div className="grid min-w-0 items-start gap-4 min-[980px]:grid-cols-[minmax(0,1fr)_minmax(18rem,0.75fr)]">
      <section
        className="min-w-0 rounded-xl border border-primary/10 bg-card"
        aria-label={title}
      >
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b border-primary/10 px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-primary">{title}</h2>
            {description && (
              <p className="mt-0.5 text-xs text-muted [overflow-wrap:anywhere]">
                {description}
              </p>
            )}
          </div>
          {count !== undefined && (
            <span className="rounded bg-primaryAccent px-2 py-0.5 font-mono text-[11px] text-muted">
              {count} total
            </span>
          )}
        </div>
        {entries.length === 0 ? (
          <p className="px-4 py-5 text-sm text-muted">{empty}</p>
        ) : (
          <ul className="max-h-[34rem] divide-y divide-primary/10 overflow-y-auto">
            {entries.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-pressed={entry.id === selected.id}
                  aria-controls="data-record-details"
                  onClick={() => setSelectedId(entry.id)}
                  className={
                    'flex w-full min-w-0 items-center justify-between gap-3 border-l-2 px-3 py-2.5 text-left ' +
                    (entry.id === selected.id
                      ? 'border-brand bg-accent'
                      : 'border-transparent hover:bg-primaryAccent/50')
                  }
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="block text-sm font-semibold text-brand">
                      {entry.title}
                    </span>
                    {entry.subtitle && (
                      <span className="mt-0.5 line-clamp-2 text-xs text-muted">
                        {entry.subtitle}
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {entry.label && (
                      <span className="max-w-32 rounded bg-primaryAccent px-1.5 py-0.5 text-[11px] text-muted [overflow-wrap:anywhere]">
                        {entry.label}
                      </span>
                    )}
                    <ChevronRight
                      className="size-4 text-muted"
                      aria-hidden="true"
                    />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {selected && (
        <aside
          key={selected.id}
          id="data-record-details"
          className="min-w-0 rounded-xl border border-t-[3px] border-primary/10 border-t-brand bg-card"
          aria-label="Record details"
        >
          <h2 className="border-b border-primary/10 px-4 py-3 text-lg font-semibold text-primary [overflow-wrap:anywhere]">
            {selected.title}
          </h2>
          <div className="space-y-4 p-4">{children(index)}</div>
        </aside>
      )}
    </div>
  )
}

const RecordFields = ({
  fields
}: {
  fields: ReadonlyArray<readonly [string, unknown]>
}) => (
  <dl className="divide-y divide-primary/10 text-xs">
    {fields.map(([label, value]) => (
      <div
        key={label}
        className="grid min-w-0 grid-cols-[minmax(6rem,0.6fr)_minmax(0,1fr)] gap-2 py-1.5"
      >
        <dt className="text-muted">{label}</dt>
        <dd className="whitespace-pre-wrap text-primary [overflow-wrap:anywhere]">
          {formatValue(value)}
        </dd>
      </div>
    ))}
  </dl>
)

const RecordPagination = ({
  page,
  totalPages,
  onPageChange
}: {
  page: number
  totalPages: number
  onPageChange: (page: number) => void
}) => (
  <nav
    className="flex items-center justify-between gap-3 rounded-xl border border-primary/10 bg-card px-3 py-2"
    aria-label="Record pagination"
  >
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={page <= 1}
      onClick={() => onPageChange(page - 1)}
    >
      Previous
    </Button>
    <span className="text-xs text-muted">
      Page {page} of {totalPages}
    </span>
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={page >= totalPages}
      onClick={() => onPageChange(page + 1)}
    >
      Next
    </Button>
  </nav>
)

const RecordPage = ({
  section,
  result,
  page,
  onPageChange
}: {
  section: 'memory' | 'learnings'
  result: ReadOnlyRecordPage
  page: number
  onPageChange: (page: number) => void
}) => {
  const memory = section === 'memory'
  const title = memory ? 'Memory records' : 'Learning records'
  const records = result.data.map((record, index) => {
    const id = formatValue(memory ? record.memory_id : record.learning_id)
    return {
      record,
      id,
      key: id + ':' + index,
      title: memory
        ? (typeof record.memory === 'string' &&
            record.memory.trim().slice(0, 120)) ||
          'Memory record'
        : (typeof record.learning_type === 'string' && record.learning_type) ||
          'Learning record'
    }
  })
  const totalPages = Math.max(1, result.meta.total_pages ?? 1)

  return (
    <div className="space-y-4">
      <RecordCollection
        key={page}
        title={title}
        count={result.meta.total_count ?? result.data.length}
        description="Most recently updated first"
        empty={
          'No ' +
          (memory ? 'Memory' : 'Learning') +
          ' records were returned for this database.'
        }
        entries={records.map(({ record, key, title, id }) => ({
          id: key,
          title,
          subtitle:
            memory && Array.isArray(record.topics) && record.topics.length
              ? record.topics
                  .filter((topic) => typeof topic === 'string')
                  .join(', ')
              : id,
          label: formatTimestamp(record.updated_at)
        }))}
      >
        {(index) => {
          const { record, id } = records[index]
          return (
            <>
              {memory && (
                <p className="whitespace-pre-wrap text-sm leading-6 text-primary [overflow-wrap:anywhere]">
                  {formatValue(record.memory)}
                </p>
              )}
              <RecordFields
                fields={[
                  ['Record ID', id],
                  ['Updated', formatTimestamp(record.updated_at)],
                  ...(memory
                    ? [
                        [
                          'Topics',
                          Array.isArray(record.topics)
                            ? record.topics.join(', ')
                            : undefined
                        ] as const
                      ]
                    : [
                        ['Namespace', record.namespace] as const,
                        ['Entity', record.entity_id] as const,
                        ['Session', record.session_id] as const
                      ]),
                  ['Agent', record.agent_id],
                  ['Team', record.team_id],
                  ['User', record.user_id]
                ]}
              />
              {!memory && record.content !== undefined && (
                <JsonDetails label="Learning content" value={record.content} />
              )}
              <JsonDetails
                label={'Full ' + sectionLabels[section] + ' record'}
                value={record}
              />
            </>
          )
        }}
      </RecordCollection>
      {totalPages > 1 && (
        <RecordPagination
          page={page}
          totalPages={totalPages}
          onPageChange={onPageChange}
        />
      )}
    </div>
  )
}

const KnowledgePanel = ({
  config,
  configLoading,
  configError,
  onRetryConfig,
  view,
  onViewChange,
  content,
  contentLoading,
  contentError,
  page,
  onPageChange,
  onRetryContent,
  searchQuery,
  onSearchQueryChange,
  searchType,
  onSearchTypeChange,
  maxResults,
  onMaxResultsChange,
  vectorDbId,
  onVectorDbChange,
  searchResult,
  searchLoading,
  searchError,
  onSearch,
  onRetrySearch
}: {
  config: Record<string, unknown> | null
  configLoading: boolean
  configError: string | null
  onRetryConfig: () => void
  view: KnowledgeView
  onViewChange: (view: KnowledgeView) => void
  content: ReadOnlyRecordPage | null
  contentLoading: boolean
  contentError: string | null
  page: number
  onPageChange: (page: number) => void
  onRetryContent: () => void
  searchQuery: string
  onSearchQueryChange: (query: string) => void
  searchType: KnowledgeSearchType
  onSearchTypeChange: (type: KnowledgeSearchType) => void
  maxResults: number
  onMaxResultsChange: (count: number) => void
  vectorDbId: string
  onVectorDbChange: (id: string) => void
  searchResult: ReadOnlyRecordPage | null
  searchLoading: boolean
  searchError: string | null
  onSearch: (type: KnowledgeSearchType) => void
  onRetrySearch: () => void
}) => {
  const caps = useCapabilities()
  const available = caps.allowed(knowledgeAccess[view]) && (view !== 'search' || caps.allowed('knowledge'))
  const entries = config
    ? ([
        ['Vector databases', config.vector_dbs],
        ['Readers', config.readers],
        ['Chunkers', config.chunkers],
        ['Remote content sources', config.remote_content_sources],
        ['Filters', config.filters]
      ] as const)
    : []
  const vectorDbs =
    config && Array.isArray(config.vector_dbs)
      ? config.vector_dbs.filter(
          (item): item is Record<string, unknown> =>
            item !== null && typeof item === 'object'
        )
      : []
  const selectedVectorDb = vectorDbs.find(
    (database) => database.id === vectorDbId
  )
  const configuredSearchTypes = Array.from(
    new Set(
      (selectedVectorDb ? [selectedVectorDb] : vectorDbs).flatMap((database) =>
        Array.isArray(database.search_types)
          ? database.search_types.filter(
              (type): type is KnowledgeSearchType =>
                type === 'vector' || type === 'keyword' || type === 'hybrid'
            )
          : []
      )
    )
  )
  const searchTypes: KnowledgeSearchType[] = configuredSearchTypes.length
    ? configuredSearchTypes
    : ['vector', 'keyword', 'hybrid']
  const effectiveSearchType = searchTypes.includes(searchType)
    ? searchType
    : searchTypes[0]
  const totalPages = Math.max(1, content?.meta.total_pages ?? 1)
  const instanceName =
    config && (config.name || config.knowledge_id || config.id)
  const configurationNotice = caps.status('knowledge') === 'notConfigured'
    ? caps.reason('knowledge')
    : 'Knowledge configuration is unavailable.'
  const hasNoVectorDatabases = Boolean(
    config && Array.isArray(config.vector_dbs) && vectorDbs.length === 0
  )

  return (
    <div className="space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-primary">Knowledge</h2>
          {typeof instanceName === 'string' && (
            <p className="mt-0.5 text-xs text-muted [overflow-wrap:anywhere]">
              Instance {instanceName}
            </p>
          )}
        </div>
        <nav
          aria-label="Knowledge views"
          className="flex max-w-full flex-wrap gap-1 rounded-lg bg-primaryAccent p-1"
        >
          {knowledgeViews.filter((item) => item === view || (caps.visible(knowledgeAccess[item]) &&
            (item !== 'search' || caps.visible('knowledge')))).map((item) => (
            <Button
              key={item}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={view === item}
              disabled={item !== view && (!caps.allowed(knowledgeAccess[item]) || (item === 'search' && !caps.allowed('knowledge')))}
              title={!caps.allowed(knowledgeAccess[item]) ? caps.reason(knowledgeAccess[item]) : undefined}
              onClick={() => onViewChange(item)}
              className={
                'capitalize ' +
                (view === item ? 'bg-card text-brand shadow-sm' : 'text-muted')
              }
            >
              {item}
            </Button>
          ))}
        </nav>
      </div>

      {!available && <SourceUnavailable source={view === 'search' && !caps.allowed('knowledge') ? 'knowledge' : knowledgeAccess[view]} />}
      {available && view === 'configuration' &&
        (configLoading ? (
          <p
            role="status"
            className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted"
          >
            Loading Knowledge configuration…
          </p>
        ) : config ? (
          <>
            <RecordCollection
              title="Configuration"
              description="AgentOS Knowledge sources and indexing settings"
              empty="No configuration fields were returned."
              entries={entries.map(([label, value]) => ({
                id: label,
                title: label,
                label: Array.isArray(value)
                  ? value.length + ' configured'
                  : value && typeof value === 'object'
                    ? Object.keys(value).length + ' configured'
                    : 'Not returned'
              }))}
            >
              {(index) => (
                <JsonDetails
                  label={'View ' + entries[index][0].toLowerCase()}
                  value={entries[index][1]}
                />
              )}
            </RecordCollection>
            <JsonDetails label="Full Knowledge configuration" value={config} />
          </>
        ) : caps.status('knowledge') === 'notConfigured' ? (
          <div className="rounded-xl border border-primary/10 bg-card p-5">
            <h3 className="text-base font-semibold text-primary">
              Knowledge is not configured
            </h3>
            <p className="mt-1 text-sm text-muted">{configurationNotice}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={onRetryConfig}
            >
              Retry
            </Button>
          </div>
        ) : (
          <ErrorPanel
            message={configError || 'No Knowledge configuration was returned.'}
            onRetry={onRetryConfig}
          />
        ))}

      {available && view === 'content' &&
        (contentLoading ? (
          <div
            role="status"
            className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted"
          >
            Loading Knowledge content…
          </div>
        ) : contentError ? (
          <ErrorPanel message={contentError} onRetry={onRetryContent} />
        ) : content ? (
          <>
            <RecordCollection
              key={page}
              title="Indexed content"
              count={content.meta.total_count ?? content.data.length}
              description="Most recently updated first"
              empty="No indexed content was returned for this database."
              entries={content.data.map((record, index) => ({
                id: String(record.id ?? '') + ':' + index,
                title: String(record.name || 'Knowledge content'),
                subtitle:
                  typeof record.description === 'string'
                    ? record.description
                    : String(record.id ?? ''),
                label: String(record.status || 'Status unavailable')
              }))}
            >
              {(index) => {
                const record = content.data[index]
                return (
                  <>
                    {typeof record.description === 'string' && (
                      <p className="whitespace-pre-wrap text-sm leading-6 text-primary [overflow-wrap:anywhere]">
                        {record.description}
                      </p>
                    )}
                    <RecordFields
                      fields={[
                        ['Content ID', record.id],
                        ['Status', record.status],
                        ['Type', record.type],
                        ['Size', record.size],
                        ['Linked to', record.linked_to],
                        ['Access count', record.access_count],
                        ['Created', formatTimestamp(record.created_at)],
                        ['Updated', formatTimestamp(record.updated_at)]
                      ]}
                    />
                    {typeof record.status_message === 'string' && (
                      <p className="text-xs text-muted [overflow-wrap:anywhere]">
                        {record.status_message}
                      </p>
                    )}
                    {record.metadata !== undefined && (
                      <JsonDetails
                        label="Content metadata"
                        value={record.metadata}
                      />
                    )}
                    <JsonDetails
                      label="Full Knowledge content record"
                      value={record}
                    />
                  </>
                )
              }}
            </RecordCollection>
            {totalPages > 1 && (
              <RecordPagination
                page={page}
                totalPages={totalPages}
                onPageChange={onPageChange}
              />
            )}
          </>
        ) : null)}

      {available && view === 'search' && (
        <div className="space-y-4">
          {configLoading ? (
            <p
              role="status"
              className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted"
            >
              Checking Knowledge search availability…
            </p>
          ) : !config ? (
            <div className="rounded-xl border border-primary/10 bg-card p-5">
              <h3 className="text-base font-semibold text-primary">
                {configurationNotice}
              </h3>
              {configError && (
                <p className="mt-1 text-sm text-muted">{configError}</p>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={onRetryConfig}
              >
                Retry configuration
              </Button>
            </div>
          ) : hasNoVectorDatabases ? (
            <p className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted">
              This Knowledge instance has no configured vector databases to
              search.
            </p>
          ) : (
            <form
              className="space-y-3 rounded-xl border border-primary/10 bg-card p-4"
              onSubmit={(event) => {
                event.preventDefault()
                onSearch(effectiveSearchType)
              }}
            >
              <label className="block text-xs font-medium text-primary">
                Search query
                <input
                  value={searchQuery}
                  onChange={(event) => onSearchQueryChange(event.target.value)}
                  placeholder="Ask a question about indexed knowledge"
                  className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm font-normal text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
              </label>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                <label className="block text-[11px] font-medium text-muted">
                  Search type
                  <select
                    value={effectiveSearchType}
                    onChange={(event) =>
                      onSearchTypeChange(
                        event.target.value as KnowledgeSearchType
                      )
                    }
                    className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {searchTypes.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[11px] font-medium text-muted">
                  Maximum results
                  <select
                    value={maxResults}
                    onChange={(event) =>
                      onMaxResultsChange(Number(event.target.value))
                    }
                    className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {[5, 10, 20, 50].map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  type="submit"
                  variant="outline"
                  disabled={!searchQuery.trim() || searchLoading}
                  className="h-10"
                >
                  <Search className="size-3.5" />
                  {searchLoading ? 'Searching…' : 'Search knowledge'}
                </Button>
              </div>
              {vectorDbs.length > 0 && (
                <label className="block max-w-full text-[11px] font-medium text-muted sm:max-w-sm">
                  Vector database
                  <select
                    value={vectorDbId}
                    onChange={(event) => onVectorDbChange(event.target.value)}
                    className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="">All configured vector databases</option>
                    {vectorDbs.map((database, index) => (
                      <option
                        key={String(database.id ?? index)}
                        value={String(database.id ?? '')}
                      >
                        {String(
                          database.name ||
                            database.id ||
                            `Vector DB ${index + 1}`
                        )}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </form>
          )}
          {searchError && (
            <ErrorPanel message={searchError} onRetry={onRetrySearch} />
          )}
          {searchLoading ? (
            <div className="py-8 text-center text-sm text-muted">
              Searching configured Knowledge…
            </div>
          ) : searchResult ? (
            <RecordCollection
              title="Search results"
              count={searchResult.meta.total_count ?? searchResult.data.length}
              description={
                searchResult.meta.search_time_ms === undefined
                  ? undefined
                  : searchResult.meta.search_time_ms + ' ms'
              }
              empty="No matching Knowledge results were returned."
              entries={searchResult.data.map((record, index) => ({
                id: String(record.id ?? '') + ':' + index,
                title: String(record.name || 'Result ' + (index + 1)),
                subtitle:
                  typeof record.content_origin === 'string'
                    ? record.content_origin
                    : undefined,
                label:
                  typeof record.reranking_score === 'number'
                    ? 'Score ' + record.reranking_score
                    : undefined
              }))}
            >
              {(index) => {
                const record = searchResult.data[index]
                return (
                  <>
                    <p className="max-h-96 overflow-y-auto whitespace-pre-wrap text-sm leading-6 text-primary [overflow-wrap:anywhere]">
                      {formatValue(record.content)}
                    </p>
                    <RecordFields
                      fields={[
                        ['Content ID', record.content_id],
                        ['Source', record.content_origin],
                        ['Size', record.size],
                        ['Score', record.reranking_score]
                      ]}
                    />
                    {record.meta_data !== undefined && (
                      <JsonDetails
                        label="Result source metadata"
                        value={record.meta_data}
                      />
                    )}
                    <JsonDetails
                      label="Full Knowledge search result"
                      value={record}
                    />
                  </>
                )
              }}
            </RecordCollection>
          ) : null}
        </div>
      )}
    </div>
  )
}

const DataExplorer = () => {
  const { selectedEndpoint, authToken, isEndpointActive } = useStore()
  const caps = useCapabilities()
  const canOpen = (section: DataSection) => dataAccess[section].some((key) => caps.allowed(key))
  const [defaultSection] = useState(() => canOpen('memory') ? 'memory' : dataSections.find(canOpen) ?? 'memory')
  const [defaultKnowledgeView] = useState<KnowledgeView>(() => caps.allowed('knowledge') ? 'configuration' : 'content')
  const [
    {
      data_type: sectionQuery,
      db_id: dbId,
      data_page: dataPage,
      knowledge_view: knowledgeViewQuery
    },
    setScope
  ] = useQueryStates(
    {
      data_type: parseAsStringEnum([...dataSections]),
      db_id: parseAsString,
      data_page: parseAsInteger.withDefault(1),
      knowledge_view: parseAsStringEnum([...knowledgeViews])
    },
    { history: 'push' }
  )
  const sectionValue = sectionQuery || defaultSection
  const knowledgeViewValue = knowledgeViewQuery || defaultKnowledgeView
  const enabled = isEndpointActive && canOpen(sectionValue)
  const canReadConfig = caps.allowed('knowledge') && knowledgeViewValue !== 'content'
  const canReadContent = caps.allowed('knowledgeContent')
  const canSearchKnowledge = caps.allowed('knowledgeSearch') && canReadConfig
  const page = Math.max(1, dataPage)
  const configurationPage = sectionValue === 'knowledge' ? 1 : page
  const [result, setResult] = useState<ReadOnlyRecordPage | null>(null)
  const [knowledgeConfig, setKnowledgeConfig] = useState<Record<
    string,
    unknown
  > | null>(null)
  const [knowledgeContent, setKnowledgeContent] =
    useState<ReadOnlyRecordPage | null>(null)
  const [knowledgeContentLoading, setKnowledgeContentLoading] = useState(false)
  const [knowledgeContentError, setKnowledgeContentError] = useState<
    string | null
  >(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchType, setSearchType] = useState<KnowledgeSearchType>('vector')
  const [maxResults, setMaxResults] = useState(10)
  const [vectorDbId, setVectorDbId] = useState('')
  const [searchRequest, setSearchRequest] =
    useState<KnowledgeSearchRequest | null>(null)
  const [searchResult, setSearchResult] = useState<ReadOnlyRecordPage | null>(
    null
  )
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [contentRetry, setContentRetry] = useState(0)
  const [loadedScope, setLoadedScope] = useState('')
  const [loadedContentScope, setLoadedContentScope] = useState('')
  const scopeKey = JSON.stringify([
    sectionValue,
    dbId,
    configurationPage,
    refreshKey
  ])
  const contentScopeKey = JSON.stringify([dbId, page, refreshKey, contentRetry])
  const showDatabase = sectionValue !== 'filesystem'
  const databases = useDatabaseOptions(enabled && showDatabase, refreshKey)

  useEffect(() => {
    if (!enabled || (sectionValue === 'knowledge' && !canReadConfig)) {
      setLoading(false)
      setError(null)
      setResult(null)
      setKnowledgeConfig(null)
      setSearchResult(null)
      setSearchError(null)
      return
    }
    if (sectionValue === 'filesystem') {
      setLoading(false)
      setError(null)
      setResult(null)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setResult(null)
    setKnowledgeConfig(null)
    const request =
      sectionValue === 'knowledge'
        ? getKnowledgeConfigAPI(
            selectedEndpoint,
            dbId || undefined,
            authToken,
            controller.signal
          ).then((config) => {
            if (!config || typeof config !== 'object' || Array.isArray(config))
              throw new Error('AgentOS returned an invalid Knowledge configuration.')
            if (!controller.signal.aborted) setKnowledgeConfig(config)
          })
        : (sectionValue === 'memory'
            ? getMemoriesAPI(
                selectedEndpoint,
                dbId || undefined,
                configurationPage,
                authToken,
                controller.signal
              )
            : getLearningsAPI(
                selectedEndpoint,
                dbId || undefined,
                configurationPage,
                authToken,
                controller.signal
              )
          ).then((pageResult) => {
            checkRecordPage(pageResult, configurationPage)
            if (!controller.signal.aborted) setResult(pageResult)
          })

    request
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            reason instanceof Error
              ? reason.message
              : `Unable to load ${sectionLabels[sectionValue]}.`
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedScope(scopeKey)
          setLoading(false)
        }
      })

    return () => controller.abort()
  }, [
    selectedEndpoint,
    authToken,
    enabled,
    canReadConfig,
    sectionValue,
    dbId,
    configurationPage,
    scopeKey
  ])

  useEffect(() => {
    if (
      !enabled ||
      !canReadContent ||
      sectionValue !== 'knowledge' ||
      knowledgeViewValue !== 'content'
    ) {
      setKnowledgeContentLoading(false)
      return
    }

    const controller = new AbortController()
    setKnowledgeContentLoading(true)
    setKnowledgeContentError(null)
    setKnowledgeContent(null)
    getKnowledgeContentAPI(
      selectedEndpoint,
      dbId || undefined,
      page,
      authToken,
      controller.signal
    )
      .then((pageResult) => {
        checkRecordPage(pageResult, page)
        if (!controller.signal.aborted) setKnowledgeContent(pageResult)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setKnowledgeContentError(
            reason instanceof Error
              ? reason.message
              : 'Unable to load Knowledge content.'
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedContentScope(contentScopeKey)
          setKnowledgeContentLoading(false)
        }
      })

    return () => controller.abort()
  }, [
    selectedEndpoint,
    authToken,
    enabled,
    canReadContent,
    sectionValue,
    knowledgeViewValue,
    dbId,
    page,
    contentScopeKey
  ])

  useEffect(() => {
    setVectorDbId('')
    setSearchRequest(null)
    setSearchResult(null)
    setSearchError(null)
  }, [dbId, sectionValue, knowledgeViewValue, canSearchKnowledge])

  useEffect(() => {
    if (
      !enabled ||
      !canSearchKnowledge ||
      sectionValue !== 'knowledge' ||
      knowledgeViewValue !== 'search' ||
      !searchRequest ||
      searchRequest.dbId !== dbId
    ) {
      setSearchLoading(false)
      return
    }

    const controller = new AbortController()
    const evidenceScope = useStore.getState().evidenceScope.signal
    setSearchLoading(true)
    setSearchError(null)
    setSearchResult(null)
    searchKnowledgeAPI(
      selectedEndpoint,
      {
        query: searchRequest.query,
        dbId: searchRequest.dbId || undefined,
        vectorDbId: searchRequest.vectorDbId || undefined,
        searchType: searchRequest.searchType,
        maxResults: searchRequest.maxResults
      },
      authToken,
      controller.signal
    )
      .then((pageResult) => {
        try {
          checkRecordPage(pageResult, 1)
        } catch (error) {
          if (!controller.signal.aborted) recordKnowledgeSearchResult(evidenceScope, false)
          throw error
        }
        if (!controller.signal.aborted) recordKnowledgeSearchResult(evidenceScope, true)
        if (!controller.signal.aborted) setSearchResult(pageResult)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setSearchError(
            reason instanceof Error
              ? reason.message
              : 'Unable to search Knowledge.'
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearchLoading(false)
      })

    return () => controller.abort()
  }, [
    selectedEndpoint,
    authToken,
    enabled,
    canSearchKnowledge,
    sectionValue,
    knowledgeViewValue,
    dbId,
    searchRequest
  ])

  const chooseSection = (next: DataSection) => {
    if (next !== sectionValue) void setScope({ data_type: next, data_page: 1 })
  }

  const chooseDatabase = (next: string) => {
    void setScope({ db_id: next || null, data_page: 1 })
  }

  const chooseKnowledgeView = (next: KnowledgeView) => {
    if (next !== knowledgeViewValue)
      void setScope({ knowledge_view: next, data_page: 1 })
  }

  const submitKnowledgeSearch = (effectiveType: KnowledgeSearchType) => {
    const query = searchQuery.trim()
    if (!query) return
    setSearchRequest((current) => ({
      query,
      searchType: effectiveType,
      maxResults,
      dbId,
      vectorDbId,
      requestId: (current?.requestId ?? 0) + 1
    }))
  }

  const retryKnowledgeSearch = () => {
    setSearchRequest((current) =>
      current ? { ...current, requestId: current.requestId + 1 } : null
    )
  }

  const changePage = (next: number) => void setScope({ data_page: next })

  const refresh = () => setRefreshKey((current) => current + 1)
  const primaryLoading = loading || loadedScope !== scopeKey
  const scopedSearch = searchRequest?.dbId === dbId
  const dbOptions = [...new Set([...(dbId ? [dbId] : []), ...databases.ids])]

  return (
    <main className="min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="mx-auto max-w-[100rem] space-y-4 px-3 py-4 sm:px-6 sm:py-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-3xl font-semibold tracking-tight text-primary sm:text-4xl">
              AgentOS data &amp; files
            </h1>
            <p className="mt-1.5 text-sm text-muted">
              Browse Knowledge, Memory, Learnings and scoped files.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={!enabled}>
            <RefreshCw className="size-3.5" /> Refresh
          </Button>
        </header>

        <nav
          className="flex flex-wrap gap-x-5 border-b border-primary/10"
          aria-label="Data type"
        >
          {dataSections.filter((item) => dataAccess[item].some((key) => caps.visible(key))).map((item) => {
            const Icon = sectionIcons[item]
            return (
              <button
                key={item}
                type="button"
                aria-pressed={sectionValue === item}
                disabled={!canOpen(item)}
                title={!canOpen(item) ? caps.reason(dataAccess[item][0]) : undefined}
                onClick={() => chooseSection(item)}
                className={
                  'inline-flex items-center gap-2 border-b-2 px-0.5 pb-3 pt-2 text-sm font-semibold ' +
                  (sectionValue === item
                    ? 'border-brand text-brand'
                    : 'border-transparent text-muted hover:text-primary disabled:opacity-50')
                }
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />{' '}
                {sectionLabels[item]}
              </button>
            )
          })}
        </nav>

        {!isEndpointActive ? (
          <p className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted">
            Connect to AgentOS to browse data and files.
          </p>
        ) : !enabled ? (
          <SourceUnavailable source={dataAccess[sectionValue][0]} />
        ) : (
          <>
            {showDatabase && (
              <div className="flex flex-wrap items-end justify-between gap-3">
                <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs font-medium text-muted">
                  Database
                  <select
                    value={dbId || ''}
                    disabled={databases.loading}
                    onChange={(event) => chooseDatabase(event.target.value)}
                    className="h-9 min-w-0 max-w-full rounded-md border border-input bg-card px-2 text-sm font-normal text-primary"
                  >
                    <option value="">AgentOS default</option>
                    {dbOptions.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                </label>
                {databases.error && (
                  <div className="basis-full">
                    <ErrorPanel
                      message={
                        'Database list unavailable. AgentOS default remains usable. ' +
                        databases.error
                      }
                      onRetry={databases.retry}
                    />
                  </div>
                )}
              </div>
            )}
            {sectionValue === 'filesystem' ? (
              <FileSystemExplorer
                endpoint={selectedEndpoint}
                authToken={authToken}
                isEndpointActive={isEndpointActive}
                refreshKey={refreshKey}
              />
            ) : sectionValue === 'knowledge' ? (
              <KnowledgePanel
                config={primaryLoading ? null : knowledgeConfig}
                configLoading={primaryLoading}
                configError={primaryLoading ? null : error}
                onRetryConfig={refresh}
                view={knowledgeViewValue}
                onViewChange={chooseKnowledgeView}
                content={
                  loadedContentScope === contentScopeKey
                    ? knowledgeContent
                    : null
                }
                contentLoading={
                  knowledgeContentLoading ||
                  loadedContentScope !== contentScopeKey
                }
                contentError={
                  loadedContentScope === contentScopeKey
                    ? knowledgeContentError
                    : null
                }
                page={page}
                onPageChange={changePage}
                onRetryContent={() => setContentRetry((current) => current + 1)}
                searchQuery={searchQuery}
                onSearchQueryChange={setSearchQuery}
                searchType={searchType}
                onSearchTypeChange={setSearchType}
                maxResults={maxResults}
                onMaxResultsChange={setMaxResults}
                vectorDbId={vectorDbId}
                onVectorDbChange={setVectorDbId}
                searchResult={scopedSearch ? searchResult : null}
                searchLoading={scopedSearch && searchLoading}
                searchError={scopedSearch ? searchError : null}
                onSearch={submitKnowledgeSearch}
                onRetrySearch={retryKnowledgeSearch}
              />
            ) : primaryLoading ? (
              <div
                role="status"
                className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted"
              >
                Loading {sectionLabels[sectionValue]}…
              </div>
            ) : error ? (
              <ErrorPanel message={error} onRetry={refresh} />
            ) : result ? (
              <RecordPage
                section={sectionValue}
                result={result}
                page={page}
                onPageChange={changePage}
              />
            ) : (
              <div className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted">
                No {sectionLabels[sectionValue]} records were returned.
              </div>
            )}
          </>
        )}
      </div>
    </main>
  )
}

export default DataExplorer
