'use client'

import { useEffect, useRef, useState } from 'react'
import { Bot, ChevronRight, Search, Users, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { parseAsString, useQueryStates } from 'nuqs'

import { Button } from '@/components/ui/button'
import ComponentDetails from '@/components/factory/ComponentDetails'
import usePrepareChatTransition from '@/hooks/usePrepareChatTransition'
import { getAgentsAPI, getTeamsAPI } from '@/api/os'
import { useStore } from '@/store'
import { useCapabilities } from '@/hooks/useCapabilities'
import { componentSource, workspaceName } from '@/control/workspaceRoutes'

type ComponentKind = 'agent' | 'team'

const kindOptions = [
  { key: 'agent', label: 'Agents', Icon: Bot },
  { key: 'team', label: 'Teams', Icon: Users }
] as const

const AgentExplorer = () => {
  const caps = useCapabilities()
  const { agents, teams, isEndpointActive, scope, selectedEndpoint, authToken, setAgents, setTeams } = useStore()
  const router = useRouter()
  const { prepareForTransition } = usePrepareChatTransition()
  const [query, setQuery] = useQueryStates({
    factory_kind: parseAsString,
    factory_id: parseAsString,
    factory_return_team: parseAsString
  }, { history: 'push' })
  const [searches, setSearches] = useState({ agent: '', team: '' })
  const detailRef = useRef<HTMLElement>(null)
  const focusDetails = useRef(false)
  const kind: ComponentKind = query.factory_kind === 'team' ||
    (!query.factory_kind && !query.factory_id && !caps.allowed('agents')) ? 'team' : 'agent'
  const allowed = caps.allowed(componentSource[kind])
  const visibleKinds = kindOptions.filter(({ key }) => caps.visible(componentSource[key]))
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{kind: ComponentKind; error?: string}>()
  const isEndpointLoading = allowed && isEndpointActive && result?.kind !== kind
  const error = allowed ? result?.kind === kind && result.error : caps.reason(componentSource[kind])
  useEffect(() => {
    setResult(undefined)
    if (!isEndpointActive || !allowed) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, scope.signal])
    async function load() {
      try {
        if (kind === 'agent') {
          const items = await getAgentsAPI(selectedEndpoint, authToken, signal)
          if (!signal.aborted) setAgents(items)
        } else {
          const items = await getTeamsAPI(selectedEndpoint, authToken, signal)
          if (!signal.aborted) setTeams(items)
        }
        if (!signal.aborted) setResult({kind})
      } catch (cause) {
        if (!signal.aborted) setResult({ kind, error: cause instanceof Error ? cause.message : 'Directory unavailable' })
      }
    }
    void load()
    return () => controller.abort()
  }, [kind, scope, selectedEndpoint, authToken, isEndpointActive, allowed, setAgents, setTeams, retry])
  const search = searches[kind]
  const components = kind === 'agent' ? agents : teams
  const summary = useStore(state => state.connections.find(row => row.id === state.activeId)?.checks.config?.config)
  const expected = kind === 'agent' ? summary?.agents : summary?.teams
  const differs = expected && !isEndpointLoading && !error &&
    (expected.length !== components.length || expected.some(item => !components.some(c => c.id === item.id)))
  const searchQuery = search.trim().toLowerCase()
  const filteredComponents = components.filter((component) =>
    [
      component.name,
      component.id,
      component.model?.name,
      component.model?.model,
      component.model?.provider
    ].filter(Boolean).join(' ').toLowerCase().includes(searchQuery)
  )
  const requested = !query.factory_kind || query.factory_kind === kind ? query.factory_id : null
  const selectedId = requested || (!isEndpointLoading && !error && filteredComponents[0]?.id) || ''
  const returnTeam = kind === 'agent' && caps.allowed('teams') ? query.factory_return_team : null

  useEffect(() => {
    const detail = detailRef.current
    if (!detail) return
    if (!allowed && !document.querySelector('[aria-modal=true]')) detail.focus()
    detail.scrollTo(0, 0)
    if (focusDetails.current) {
      focusDetails.current = false
      detail.focus({ preventScroll: true })
    }
  }, [kind, selectedId, allowed])

  const setSearch = (value: string) => setSearches((previous) => ({ ...previous, [kind]: value }))

  const selectKind = (nextKind: ComponentKind) => {
    if (nextKind === kind) return
    void setQuery({ factory_kind: nextKind, factory_id: null, factory_return_team: null })
  }

  const selectMember = (agentId: string) => {
    focusDetails.current = true
    setSearches((previous) => ({ ...previous, agent: '' }))
    void setQuery({
      factory_kind: 'agent',
      factory_id: agentId,
      factory_return_team: kind === 'team' ? selectedId : returnTeam
    })
  }

  const returnToTeam = returnTeam ? () => {
    focusDetails.current = true
    void setQuery({ factory_kind: 'team', factory_id: returnTeam, factory_return_team: null })
  } : undefined

  const openChat = async (href: string) => {
    if (!(await prepareForTransition('opening a new conversation'))) return
    const state = useStore.getState()
    state.setMessages([])
    state.setPausedChatRun(null)
    state.setRecoverableChatRun(null)
    router.push(href)
  }

  return (
    <main className="m-1.5 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background">
      <header className="border-b border-primary/10 px-4 py-4 sm:px-6">
        <h1 className="font-semibold text-primary">{workspaceName('agents', caps)}</h1>
        <p className="mt-1 text-sm text-muted">Inspect registered components, model configuration, and workflow references.</p>
      </header>

      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(8rem,31vh)_minmax(0,1fr)] gap-3 overflow-hidden bg-primaryAccent/50 p-3 lg:grid-cols-[clamp(14rem,28%,20rem)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-4 lg:p-5">
        <aside aria-labelledby="component-directory" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-primary/10 bg-card">
          <div className="space-y-3 border-b border-primary/10 px-3 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="component-directory" className="text-sm font-semibold text-primary">Component directory</h2>
              {isEndpointActive && !isEndpointLoading && !error && (
                <span className="shrink-0 text-xs tabular-nums text-muted" role="status">
                  {searchQuery ? filteredComponents.length + ' / ' : ''}{components.length}
                </span>
              )}
            </div>
            {differs && <p role="status" className="text-xs text-muted">The current /{kind}s list differs from the connection check. Showing the live list.</p>}
            <div role="group" aria-label="Component type" className="grid grid-flow-col auto-cols-fr gap-1 rounded-lg bg-primaryAccent p-1">
              {visibleKinds.map(({ key, label, Icon }) => (
                <Button
                  key={key}
                  type="button"
                  disabled={!caps.allowed(componentSource[key])}
                  title={!caps.allowed(componentSource[key]) ? caps.reason(componentSource[key]) : undefined}
                  variant="ghost"
                  aria-pressed={kind === key}
                  onClick={() => selectKind(key)}
                  className={kind === key
                    ? 'h-8 min-w-0 gap-1 rounded-md bg-white px-2 text-xs font-semibold text-primary shadow-sm hover:!bg-white'
                    : 'h-8 min-w-0 gap-1 rounded-md px-2 text-xs text-muted hover:!bg-white/65 hover:text-primary'}
                >
                  <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                  {label}
                </Button>
              ))}
            </div>
            <div className="flex min-w-0 items-center gap-2 rounded-md border border-input bg-card px-2.5 focus-within:ring-2 focus-within:ring-ring/45">
              <Search aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <input
                disabled={!allowed}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Name, ID or model"
                aria-label={'Search ' + kind + 's by name, ID or model'}
                className="h-8 min-w-0 flex-1 bg-transparent text-sm text-primary outline-none placeholder:text-muted"
              />
              {search && (
                <button type="button" aria-label="Clear search" className="rounded p-0.5 text-muted hover:text-primary" onClick={() => setSearch('')}>
                  <X aria-hidden="true" className="size-4" />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            {isEndpointLoading ? (
              <p role="status" className="px-3 py-4 text-xs text-muted">Loading components…</p>
            ) : !isEndpointActive ? (
              <p className="px-3 py-4 text-xs text-muted">Connect to AgentOS to browse components.</p>
            ) : error ? (
              <p role="alert" className="p-3 text-xs">{error} {allowed && <button className="underline" onClick={() => setRetry(n => n+1)}>Retry</button>}</p>
            ) : filteredComponents.length === 0 ? (
              <p role="status" className="px-3 py-4 text-xs text-muted">
                {components.length === 0 ? 'AgentOS has no registered ' + kind + 's.' : 'No components match this search.'}
              </p>
            ) : (
              <ul className="divide-y divide-primary/10">
                {filteredComponents.map((component) => {
                  const selected = selectedId === component.id
                  const model = [component.model?.provider, component.model?.model].filter(Boolean).join(' · ')
                  return (
                    <li key={component.id}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => void setQuery({ factory_kind: kind, factory_id: component.id, factory_return_team: null })}
                        className={'flex w-full min-w-0 items-center justify-between gap-2 px-3 py-3 text-left ' + (selected
                          ? 'bg-accent shadow-[inset_3px_0_0_var(--agent-ui-blue,#224fc4)]'
                          : 'hover:bg-primaryAccent/70')}
                      >
                        <span className="min-w-0 text-primary">
                          <span className="block break-words text-sm font-semibold [overflow-wrap:anywhere]">{component.name || component.id}</span>
                          <span className="mt-0.5 block break-all font-mono text-[11px] text-muted">{component.id}</span>
                          {model && <span className="mt-1 block break-words text-[11px] text-muted [overflow-wrap:anywhere]">{model}</span>}
                        </span>
                        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </aside>

        <section
          ref={detailRef}
          aria-label="Selected component"
          tabIndex={-1}
          className="min-h-0 min-w-0 overflow-y-auto rounded-xl border border-primary/10 border-t-[3px] border-t-brand bg-card p-4 outline-offset-[-3px] sm:p-6"
        >
          {!allowed ? (
            <p className="text-sm text-muted">This directory is unavailable. Choose another component type or check System → Capabilities.</p>
          ) : selectedId && isEndpointActive ? (
            <ComponentDetails
              key={kind + ':' + selectedId}
              kind={kind}
              id={selectedId}
              showWorkspaceActions
              onOpenChat={openChat}
              onSelectAgent={caps.allowed('agents') ? selectMember : undefined}
              onBack={returnToTeam}
              backLabel={returnTeam ? 'Back to ' + (teams.find((team) => team.id === returnTeam)?.name || returnTeam) : undefined}
            />
          ) : (
            <p className="flex min-h-40 items-center justify-center text-center text-sm text-muted">
              {isEndpointLoading ? 'Loading Agent and Team details…' : isEndpointActive ? 'Select a component from the directory.' : 'Connect to AgentOS to inspect details.'}
            </p>
          )}
        </section>
      </div>
    </main>
  )
}

export default AgentExplorer
