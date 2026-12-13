'use client'

import { useExtension } from '@/hooks/useExtension'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useActiveProviderScope } from '@/hooks/useProviders'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bot,
  ChevronRight,
  Database,
  RefreshCw,
  Search,
  Sparkles,
  Wrench
} from 'lucide-react'
import {
  parseAsString,
  parseAsStringEnum,
  useQueryState,
  useQueryStates
} from 'nuqs'

import {
  getAgentOSConfigSummaryAPI,
  getAgentOSModelsAPI,
  getAgentRuntimeDetailsAPI,
  getTeamRuntimeDetailsAPI
} from '@/api/os'
import { runWithConcurrency } from '@/providers/derivedMetadataProvider'
import { readSkillsCatalogByPreference } from '@/providers/resolver'
import { Button } from '@/components/ui/button'
import { sourceStatus } from '@/search/useActivityIndex'
import { modelCatalogId, useSearchIndex } from '@/search/useSearchIndex'
import { useStore } from '@/store'
import {
  AgentOSModelSummary,
  FactoryCatalogSkill,
  RuntimeTool,
  TeamRuntimeDetails,
  AgentRuntimeDetails
} from '@/types/os'

type DirectoryTab = 'tools' | 'skills' | 'models'
type SourceStatus = 'loading' | 'success' | 'partial' | 'error'
type ComponentKind = 'agent' | 'team'

type CatalogTool = {
  key: string
  id?: string
  kind: ComponentKind
  componentId: string
  componentName: string
  name: string
  description?: string
  parameters?: unknown
  source: string
}

type ComponentReference = {
  kind: ComponentKind
  id: string
  name: string
}

type SourceState = {
  status: SourceStatus
  message?: string
}

type ComponentFailure = ComponentReference & { error: string }
type DirectorySkill = Omit<FactoryCatalogSkill, 'agents'> & {
  agents?: FactoryCatalogSkill['agents']
}

const directoryTabs = [
  { id: 'tools', label: 'Tools', icon: Wrench },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'models', label: 'Models', icon: Database }
] as const

const modelName = (model: AgentOSModelSummary) =>
  model.name || model.model || model.id || 'Unnamed model'

const modelLabel = (value: unknown) =>
  typeof value === 'string' ? value.trim().toLowerCase() : ''

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'AgentOS request failed.'

const readSkill = (skill: FactoryCatalogSkill): DirectorySkill => {
  if (!skill || typeof skill.id !== 'string' || !skill.id.trim()) {
    throw new Error('Factory returned a skill without an ID.')
  }
  const agents =
    Array.isArray(skill.agents) &&
    skill.agents.every(
      (agent) => agent && typeof agent.id === 'string' && agent.id.trim()
    )
      ? skill.agents.map((agent) => ({
          id: agent.id,
          name:
            typeof agent.name === 'string' && agent.name.trim()
              ? agent.name
              : agent.id
        }))
      : undefined

  return {
    id: skill.id,
    description: typeof skill.description === 'string' ? skill.description : '',
    instructions:
      typeof skill.instructions === 'string' ? skill.instructions : '',
    agents
  }
}

const readRuntimeTools = (
  value: AgentRuntimeDetails['tools'] | TeamRuntimeDetails['tools']
): RuntimeTool[] => {
  const tools = Array.isArray(value) ? value : value?.tools
  return Array.isArray(tools)
    ? tools.filter((tool) => tool && typeof tool === 'object')
    : []
}

const componentEndpoint = (kind: ComponentKind, id: string) =>
  `GET /${kind === 'agent' ? 'agents' : 'teams'}/${encodeURIComponent(id)}`

const modelsMatch = (
  catalogModel: AgentOSModelSummary,
  runtimeModel?: AgentRuntimeDetails['model']
) => {
  if (!runtimeModel) return false
  const catalogProvider = modelLabel(catalogModel.provider)
  const runtimeProvider = modelLabel(runtimeModel.provider)
  if (
    catalogProvider &&
    runtimeProvider &&
    catalogProvider !== runtimeProvider
  ) {
    return false
  }
  const catalogNames = [catalogModel.id, catalogModel.name, catalogModel.model]
    .map(modelLabel)
    .filter(Boolean)
  const runtimeNames = [runtimeModel.name, runtimeModel.model]
    .map(modelLabel)
    .filter(Boolean)
  return catalogNames.some((name) => runtimeNames.includes(name))
}

const SourceError = ({
  message,
  onRetry
}: {
  message: string
  onRetry: () => void
}) => (
  <div
    role="status"
    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/20 bg-destructive/5 p-3"
  >
    <p className="min-w-0 break-words text-xs text-destructive">{message}</p>
    <Button type="button" variant="outline" size="sm" onClick={onRetry}>
      <RefreshCw className="size-3.5" /> Retry
    </Button>
  </div>
)

const ToolsExplorer = () => {
  const hasCatalog = useExtension('catalog')
  const caps = useCapabilities()
  const { scope } = useActiveProviderScope()
  const readAgents = caps.allowed('agentDetail')
  const readTeams = caps.allowed('teamDetail')
  const readModelEndpoint = caps.status('models') !== 'unsupported'
  const { selectedEndpoint, authToken, isEndpointActive, setActiveView } =
    useStore()
  const [, setComponentQuery] = useQueryStates(
    {
      view: parseAsString,
      factory_kind: parseAsString,
      factory_id: parseAsString
    },
    { history: 'push' }
  )
  const [activeTab, setTab] = useQueryState(
    'catalog',
    parseAsStringEnum<DirectoryTab>(['tools', 'skills', 'models']).withDefault(
      'tools'
    )
  )
  const [target, setTarget] = useQueryState('catalog_item')
  const [searches, setSearches] = useState<
    Partial<Record<DirectoryTab, string>>
  >({})
  const [selections, setSelections] = useState<
    Partial<Record<DirectoryTab, string>>
  >({})
  const [skillRetry, setSkillRetry] = useState(0)
  const [runtimeRetry, setRuntimeRetry] = useState(0)
  const [skills, setSkills] = useState<DirectorySkill[]>([])
  const [skillRevision, setSkillRevision] = useState('')
  const [skillState, setSkillState] = useState<SourceState>({
    status: 'loading'
  })
  const [tools, setTools] = useState<CatalogTool[]>([])
  const [runtimeState, setRuntimeState] = useState<SourceState>({
    status: 'loading'
  })
  const [runtimeCoverage, setRuntimeCoverage] = useState({
    checked: 0,
    total: 0
  })
  const [runtimeFailures, setRuntimeFailures] = useState<ComponentFailure[]>([])
  const [models, setModels] = useState<AgentOSModelSummary[]>([])
  const [modelUsers, setModelUsers] = useState<
    Record<string, ComponentReference[]>
  >({})
  const [modelState, setModelState] = useState<SourceState>({
    status: 'loading'
  })

  const [skillSourceLabel, setSkillSourceLabel] = useState('Factory snapshot')

  const loadSkills = useCallback(
    async (signal?: AbortSignal) => {
      if (!scope) {
        setSkillState({ status: 'error', message: 'Connect to AgentOS to load skills.' })
        return
      }
      setSkillState({ status: 'loading' })
      try {
        const result = await readSkillsCatalogByPreference(scope, signal)
        if (signal?.aborted) return
        if (result.status !== 'available' || !result.data) {
          setSkillState({
            status: 'error',
            message: result.reason || 'Skills directory is unavailable.'
          })
          return
        }
        const catalog = result.data
        if (!Array.isArray(catalog?.skills)) {
          throw new Error('Skills source did not return a skills list.')
        }
        setSkills(catalog.skills.map(readSkill))
        setSkillRevision(
          typeof catalog.revision === 'string' ? catalog.revision : ''
        )
        setSkillSourceLabel(result.providerLabel)
        setSkillState({ status: 'success' })
      } catch (error) {
        if (signal?.aborted) return
        setSkillState({ status: 'error', message: getErrorMessage(error) })
      }
    },
    [scope]
  )

  const loadRuntimeCatalog = useCallback(
    async (signal?: AbortSignal) => {
      setRuntimeState({ status: 'loading' })
      setModelState({ status: 'loading' })
      setTools([])
      setRuntimeFailures([])
      setRuntimeCoverage({ checked: 0, total: 0 })
      setModelUsers({})
      setModels([])

      try {
        const config = await getAgentOSConfigSummaryAPI(
          selectedEndpoint,
          authToken,
          signal
        )
        if (signal?.aborted) return
        let availableModels = config.available_models
        let modelMessage = 'GET /config.available_models'
        if (availableModels === undefined && readModelEndpoint) {
          try {
            availableModels = await getAgentOSModelsAPI(selectedEndpoint, authToken, signal)
            modelMessage = 'GET /models'
          } catch (error) {
            if (signal?.aborted) return
            setModelState({status: 'error', message: getErrorMessage(error)})
          }
        } else if (availableModels === undefined) {
          setModelState({status: 'error', message: 'Model list is unavailable. Check System → Capabilities.'})
        }
        if (signal?.aborted) return
        const modelList = availableModels ?? []
        setModels(modelList)
        if (availableModels !== undefined) setModelState({
          status: 'success', message: `${modelList.length} model summaries from ${modelMessage}`
        })

        const components: ComponentReference[] = [
          ...(readAgents ? config.agents : []).map((component) => ({
            kind: 'agent' as const,
            id: component.id,
            name: component.name || component.id
          })),
          ...(readTeams ? config.teams : []).map((component) => ({
            kind: 'team' as const,
            id: component.id,
            name: component.name || component.id
          }))
        ]
        setRuntimeCoverage({ checked: 0, total: components.length })

        const settled = await runWithConcurrency(
          components,
          4,
          async (component) => {
            const runtime =
              component.kind === 'agent'
                ? await getAgentRuntimeDetailsAPI(
                    selectedEndpoint,
                    component.id,
                    authToken,
                    signal
                  )
                : await getTeamRuntimeDetailsAPI(
                    selectedEndpoint,
                    component.id,
                    authToken,
                    signal
                  )
            return { component, runtime }
          },
          signal
        )
        if (signal?.aborted) return

        const nextTools: CatalogTool[] = []
        const nextFailures: ComponentFailure[] = []
        const loadedModels: Array<{
          component: ComponentReference
          model?: AgentRuntimeDetails['model']
        }> = []
        let checked = 0

        settled.forEach((result, index) => {
          const component = components[index]
          if (result.status === 'rejected') {
            nextFailures.push({
              ...component,
              error: getErrorMessage(result.reason)
            })
            return
          }

          const { runtime } = result.value
          if (
            !runtime ||
            typeof runtime !== 'object' ||
            Array.isArray(runtime)
          ) {
            nextFailures.push({
              ...component,
              error: 'AgentOS did not return runtime details.'
            })
            return
          }
          checked += 1
          const componentName =
            typeof runtime.name === 'string' && runtime.name.trim()
              ? runtime.name
              : component.name
          loadedModels.push({
            component: { ...component, name: componentName },
            model: runtime.model
          })
          readRuntimeTools(runtime.tools).forEach((tool, toolIndex) => {
            const name =
              (typeof tool.name === 'string' && tool.name.trim()) ||
              'Unnamed tool'
            const id = [tool.id, tool.tool_id]
              .find((v) => typeof v === 'string' && v.trim())
              ?.trim()
            nextTools.push({
              key: JSON.stringify([
                component.kind,
                component.id,
                id || null,
                id ? null : name,
                id ? null : toolIndex
              ]),
              id,
              kind: component.kind,
              componentId: component.id,
              componentName,
              name,
              description:
                typeof tool.description === 'string'
                  ? tool.description
                  : undefined,
              parameters: tool.parameters,
              source: componentEndpoint(component.kind, component.id)
            })
          })
        })

        const nextModelUsers: Record<string, ComponentReference[]> = {}
        modelList.forEach((model, index) => {
          nextModelUsers[String(index)] = loadedModels
            .filter(({ model: runtimeModel }) =>
              modelsMatch(model, runtimeModel)
            )
            .map(({ component }) => component)
        })

        setTools(nextTools)
        setRuntimeCoverage({ checked, total: components.length })
        setRuntimeFailures(nextFailures)
        setModelUsers(nextModelUsers)
        setRuntimeState({
          status:
            nextFailures.length === 0
              ? 'success'
              : checked === 0
                ? 'error'
                : 'partial',
          message: `${checked}/${components.length} AgentOS /config Agents and Teams were checked; tools came from their runtime detail endpoints.`
        })
      } catch (error) {
        if (signal?.aborted) return
        const message = getErrorMessage(error)
        setRuntimeState({ status: 'error', message })
        setModelState({ status: 'error', message })
      }
    },
    [authToken, selectedEndpoint, readAgents, readTeams, readModelEndpoint]
  )

  useEffect(() => {
    if (!isEndpointActive) return
    const controller = new AbortController()
    if (!hasCatalog) {
      setSkillState({status:'error',message:'Skills directory requires the optional /factory/catalog endpoint.'})
      return
    }
    void loadSkills(controller.signal)
    return () => controller.abort()
  }, [isEndpointActive, loadSkills, hasCatalog, skillRetry])

  useEffect(() => {
    if (!isEndpointActive) return
    const controller = new AbortController()
    void loadRuntimeCatalog(controller.signal)
    return () => controller.abort()
  }, [isEndpointActive, loadRuntimeCatalog, runtimeRetry])

  const openComponent = async (component: ComponentReference) => {
    await setComponentQuery({
      view: 'agents',
      factory_kind: component.kind,
      factory_id: component.id
    })
    setActiveView('agents')
  }

  const search = searches[activeTab] || ''
  const normalizedSearch = search.trim().toLowerCase()
  const filteredTools = useMemo(
    () =>
      tools.filter((tool) =>
        [
          tool.name,
          tool.id,
          tool.description,
          tool.kind,
          tool.componentName,
          tool.componentId,
          tool.source
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedSearch)
      ),
    [normalizedSearch, tools]
  )
  const filteredSkills = useMemo(
    () =>
      skills.filter((skill) =>
        [
          skill.id,
          skill.description,
          skill.instructions,
          ...(skill.agents ?? []).flatMap((agent) => [agent.name, agent.id])
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedSearch)
      ),
    [normalizedSearch, skills]
  )
  const filteredModels = useMemo(
    () =>
      models
        .map((model, index) => ({
          model,
          index,
          key: modelCatalogId(model)
        }))
        .filter(({ model, index }) =>
          [
            model.id,
            model.name,
            model.model,
            model.provider,
            ...(modelUsers[index] ?? []).flatMap((component) => [
              component.name,
              component.id
            ])
          ]
            .join(' ')
            .toLowerCase()
            .includes(normalizedSearch)
        ),
    [models, modelUsers, normalizedSearch]
  )

  const rows =
    activeTab === 'tools'
      ? filteredTools.map((tool) => ({
          key: tool.key,
          name: tool.name,
          source: tool.componentName,
          description: [tool.componentId, tool.id].filter(Boolean).join(' · '),
          category: tool.kind
        }))
      : activeTab === 'skills'
        ? filteredSkills.map((skill) => ({
            key: skill.id,
            name: skill.id,
            source: skill.description || 'Description unavailable',
            description: '',
            category: skill.agents
              ? skill.agents.length + ' Agents'
              : 'References unavailable'
          }))
        : filteredModels.map(({ model, key }) => ({
            key,
            name: modelName(model),
            source: model.provider || 'Provider unavailable',
            description: model.id || '',
            category: ''
          }))
  const selectedRow =
    target !== null
      ? rows.find((row) => row.key === target)
      : (rows.find((row) => row.key === selections[activeTab]) ?? rows[0])
  const selectedTool =
    activeTab === 'tools' &&
    filteredTools.find((tool) => tool.key === selectedRow?.key)
  const selectedSkill =
    activeTab === 'skills' &&
    filteredSkills.find((skill) => skill.id === selectedRow?.key)
  const selectedModel =
    activeTab === 'models' &&
    filteredModels.find((entry) => entry.key === selectedRow?.key)
  const activeDirectory =
    directoryTabs.find((tab) => tab.id === activeTab) ?? directoryTabs[0]
  const InspectorIcon = activeDirectory.icon
  const status =
    activeTab === 'skills'
      ? skillState
      : activeTab === 'tools'
        ? runtimeState
        : modelState
  const indexStatus = (source: SourceState) =>
    sourceStatus(
      source.status === 'loading',
      source.status === 'error' ? source.message || 'error' : null
    )
  useSearchIndex(
    'tool',
    tools.map((t) => ({
      id: t.id || t.name,
      name: t.name,
      component: t.componentId,
      componentType: t.kind,
      catalogId: t.key
    })),
    {
      currentId: selectedTool ? selectedTool.key : undefined,
      status:
        runtimeState.status === 'error' &&
        runtimeFailures.some((f) => /\b403\b/.test(f.error))
          ? 'restricted'
          : indexStatus(runtimeState)
    }
  )
  useSearchIndex(
    'skill',
    skills.map((skill) => ({ id: skill.id, catalogId: skill.id })),
    {
      currentId: selectedSkill ? selectedSkill.id : undefined,
      status: indexStatus(skillState)
    }
  )
  useSearchIndex(
    'model',
    models.map((m) => ({
      id: m.id || m.model || m.name || '',
      name: m.name || m.model,
      component: m.provider,
      catalogId: modelCatalogId(m)
    })),
    {
      currentId: selectedModel ? selectedModel.key : undefined,
      status: indexStatus(modelState)
    }
  )
  const retrySkills = () => setSkillRetry((value) => value + 1)
  const retryRuntime = () => setRuntimeRetry((value) => value + 1)
  const componentLinks = (components: ComponentReference[]) => (
    <ul className="space-y-1">
      {components.map((component) => (
        <li key={component.kind + ':' + component.id}>
          <button
            type="button"
            onClick={() => void openComponent(component)}
            className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1.5 text-left text-xs font-medium text-brand hover:bg-accent"
          >
            <Bot className="size-4 shrink-0" aria-hidden="true" />
            <span className="[overflow-wrap:anywhere]">
              {component.name} · {component.id}
            </span>
            <ChevronRight
              className="ml-auto size-3.5 shrink-0"
              aria-hidden="true"
            />
          </button>
        </li>
      ))}
    </ul>
  )

  return (
    <main className="min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="mx-auto max-w-[100rem] space-y-4 px-3 py-4 sm:px-6 sm:py-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-3xl font-semibold tracking-tight text-primary sm:text-4xl">
              Tools, Skills &amp; Models
            </h1>
            <p className="mt-1.5 text-sm text-muted">
              Inspect capabilities and find the components that use them.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              retrySkills()
              retryRuntime()
            }}
          >
            <RefreshCw className="size-3.5" /> Refresh directory
          </Button>
        </header>

        <nav
          className="flex flex-wrap gap-x-5 border-b border-primary/10"
          aria-label="Catalog type"
        >
          {directoryTabs.filter(tab => caps.visible('catalog') || tab.id !== "skills").map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={activeTab === id}
              disabled={id === 'skills' && !hasCatalog}
              onClick={() => {
                if (id !== activeTab) {
                  void setTarget(null)
                  void setTab(id, { history: 'push' })
                }
              }}
              className={
                'inline-flex items-center gap-2 border-b-2 px-0.5 pb-3 pt-2 text-sm font-semibold ' +
                (activeTab === id
                  ? 'border-brand text-brand'
                  : 'border-transparent text-muted hover:text-primary')
              }
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>

        {activeTab === 'skills' && !hasCatalog ? (
          <p role="status" className="p-4 text-sm text-muted">Skills · {caps.reason('catalog')}</p>
        ) : activeTab === 'tools' && !readAgents && !readTeams ? (
          <p role="status" className="p-4 text-sm text-muted">Tool details are unavailable. Check Models or System → Capabilities.</p>
        ) : !isEndpointActive ? (
          <p className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted">
            Connect to AgentOS to browse this directory.
          </p>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
              <label className="flex min-w-0 max-w-md flex-1 items-center gap-2 rounded-md border border-input bg-card px-3 focus-within:ring-2 focus-within:ring-ring">
                <Search
                  className="size-4 shrink-0 text-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => {
                    void setTarget(null)
                    setSearches((current) => ({
                      ...current,
                      [activeTab]: event.target.value
                    }))
                  }}
                  placeholder={'Search ' + activeTab}
                  aria-label={'Search ' + activeTab}
                  className="h-10 min-w-0 flex-1 bg-transparent text-sm text-primary placeholder:text-muted"
                />
              </label>
              {status.status !== 'loading' && status.status !== 'error' && (
                <p className="min-w-0 text-xs text-muted [overflow-wrap:anywhere]">
                  {activeTab === 'tools'
                    ? runtimeCoverage.checked +
                      '/' +
                      runtimeCoverage.total +
                      ' runtime components checked'
                    : activeTab === 'skills'
                      ? skillSourceLabel +
                        (skillRevision ? ' · ' + skillRevision : '')
                      : 'AgentOS model summaries'}
                </p>
              )}
            </div>

            {(activeTab === 'tools' || activeTab === 'models') &&
              runtimeFailures.length > 0 && (
                <div className="min-w-0 rounded-xl border border-amber-600/25 bg-amber-50/65 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p role="status" className="text-sm text-primary">
                      {runtimeCoverage.checked > 0
                        ? 'Partial runtime coverage'
                        : 'Runtime component details unavailable'}
                      {' · '}
                      {runtimeCoverage.checked}/{runtimeCoverage.total}{' '}
                      components loaded
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={retryRuntime}
                    >
                      Retry runtime details
                    </Button>
                  </div>
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-medium text-muted">
                      {runtimeFailures.length} failed component requests
                    </summary>
                    <ul className="mt-2 space-y-1 text-xs text-muted">
                      {runtimeFailures.map((failure) => (
                        <li
                          key={failure.kind + ':' + failure.id}
                          className="[overflow-wrap:anywhere]"
                        >
                          <span className="font-mono text-primary">
                            {failure.kind} · {failure.id}
                          </span>{' '}
                          — {failure.error}
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}

            {status.status === 'loading' ? (
              <p
                role="status"
                className="rounded-xl border border-primary/10 bg-card p-5 text-sm text-muted"
              >
                Loading {activeTab}…
              </p>
            ) : status.status === 'error' ? (
              runtimeFailures.length === 0 || activeTab === 'skills' ? (
                <SourceError
                  message={
                    status.message || 'The directory could not be loaded.'
                  }
                  onRetry={activeTab === 'skills' ? retrySkills : retryRuntime}
                />
              ) : null
            ) : (
              <div className="grid min-w-0 items-start gap-4 min-[980px]:grid-cols-[minmax(0,1fr)_minmax(17rem,0.6fr)]">
                <section
                  className="min-w-0 rounded-xl border border-primary/10 bg-card"
                  aria-labelledby="catalog-list-title"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 px-4 py-3">
                    <h2
                      id="catalog-list-title"
                      className="text-base font-semibold text-primary"
                    >
                      {activeDirectory.label}
                    </h2>
                    <span className="rounded bg-primaryAccent px-2 py-0.5 font-mono text-[11px] text-muted">
                      {rows.length} {normalizedSearch ? 'matched' : 'total'}
                    </span>
                  </div>
                  {rows.length === 0 ? (
                    <p className="p-5 text-sm text-muted">
                      {normalizedSearch
                        ? 'No ' + activeTab + ' match this search.'
                        : activeTab === 'models'
                          ? modelState.message ||
                            'No model summaries were returned.'
                          : activeTab === 'tools'
                            ? 'No runtime tools were returned by the checked components.'
                            : 'The Factory snapshot contains no skills.'}
                    </p>
                  ) : (
                    <ul className="max-h-[34rem] divide-y divide-primary/10 overflow-y-auto">
                      {rows.map((row) => (
                        <li key={row.key}>
                          <button
                            type="button"
                            aria-controls="catalog-inspector"
                            aria-pressed={selectedRow?.key === row.key}
                            onClick={() => {
                              void setTarget(null)
                              setSelections((current) => ({
                                ...current,
                                [activeTab]: row.key
                              }))
                            }}
                            className={
                              'grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-l-2 px-3 py-2.5 text-left lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)_auto] ' +
                              (selectedRow?.key === row.key
                                ? 'border-brand bg-accent'
                                : 'border-transparent hover:bg-primaryAccent/50')
                            }
                          >
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                              <span className="block text-sm font-semibold text-brand">
                                {row.name}
                              </span>
                              <span className="mt-0.5 line-clamp-2 text-xs text-muted lg:hidden">
                                {row.source}
                              </span>
                            </span>
                            <span className="hidden min-w-0 lg:block">
                              <span className="line-clamp-2 text-xs text-primary [overflow-wrap:anywhere]">
                                {row.source}
                              </span>
                              {row.description && (
                                <span className="mt-0.5 block break-all font-mono text-[10px] text-muted">
                                  {row.description}
                                </span>
                              )}
                            </span>
                            <span className="inline-flex items-center gap-2">
                              {row.category && (
                                <span className="rounded bg-primaryAccent px-1.5 py-0.5 text-[11px] capitalize text-muted">
                                  {row.category}
                                </span>
                              )}
                              <ChevronRight
                                className="size-4 shrink-0 text-muted"
                                aria-hidden="true"
                              />
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                {target !== null && !selectedRow && (
                  <p role="status" className="p-4 text-sm text-muted">
                    This catalog item is no longer available. Choose an item
                    from the list.
                  </p>
                )}
                {selectedRow && (
                  <aside
                    id="catalog-inspector"
                    key={activeTab + ':' + selectedRow.key}
                    className="min-w-0 rounded-xl border border-t-[3px] border-primary/10 border-t-brand bg-card"
                    aria-labelledby="catalog-inspector-title"
                  >
                    <header className="flex items-center gap-3 border-b border-primary/10 p-4">
                      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-brand">
                        <InspectorIcon className="size-5" aria-hidden="true" />
                      </span>
                      <h2
                        id="catalog-inspector-title"
                        className="min-w-0 text-lg font-semibold text-primary [overflow-wrap:anywhere]"
                      >
                        {selectedRow.name}
                      </h2>
                    </header>
                    <div className="space-y-4 p-4">
                      {selectedTool && (
                        <>
                          {selectedTool.id && (
                            <p className="font-mono text-xs text-muted [overflow-wrap:anywhere]">
                              {selectedTool.id}
                            </p>
                          )}
                          <p className="text-sm leading-6 text-primary [overflow-wrap:anywhere]">
                            {selectedTool.description ||
                              'AgentOS did not return a tool description.'}
                          </p>
                          <div>
                            <h3 className="mb-1 text-xs font-semibold text-primary">
                              Source component
                            </h3>
                            {componentLinks([
                              {
                                kind: selectedTool.kind,
                                id: selectedTool.componentId,
                                name: selectedTool.componentName
                              }
                            ])}
                            <p className="mt-1 font-mono text-xs text-muted [overflow-wrap:anywhere]">
                              {selectedTool.source}
                            </p>
                          </div>
                          {selectedTool.parameters != null ? (
                            <details className="rounded-lg border border-primary/10 bg-background">
                              <summary className="cursor-pointer p-3 text-sm font-semibold text-primary">
                                Parameter schema
                              </summary>
                              <pre className="max-h-72 overflow-auto whitespace-pre-wrap border-t border-primary/10 p-3 font-mono text-xs leading-5 text-primary [overflow-wrap:anywhere]">
                                {JSON.stringify(
                                  selectedTool.parameters,
                                  null,
                                  2
                                )}
                              </pre>
                            </details>
                          ) : (
                            <p className="text-xs text-muted">
                              No parameter schema was returned by this runtime
                              tool.
                            </p>
                          )}
                        </>
                      )}
                      {selectedSkill && (
                        <>
                          <p className="text-sm leading-6 text-primary [overflow-wrap:anywhere]">
                            {selectedSkill.description ||
                              'No description returned.'}
                          </p>
                          <details className="rounded-lg border border-primary/10 bg-background">
                            <summary className="cursor-pointer p-3 text-sm font-semibold text-primary">
                              Instructions
                            </summary>
                            <pre className="max-h-96 overflow-auto whitespace-pre-wrap border-t border-primary/10 p-3 font-sans text-sm leading-6 text-primary [overflow-wrap:anywhere]">
                              {selectedSkill.instructions ||
                                'No instructions returned.'}
                            </pre>
                          </details>
                          <div>
                            <h3 className="mb-1 text-xs font-semibold text-primary">
                              {selectedSkill.agents
                                ? 'Used by ' +
                                  selectedSkill.agents.length +
                                  ' Agents'
                                : 'Agent references'}
                            </h3>
                            {!selectedSkill.agents ? (
                              <p className="text-xs text-muted">
                                Factory did not return Agent references for this
                                skill.
                              </p>
                            ) : selectedSkill.agents.length ? (
                              componentLinks(
                                selectedSkill.agents.map((agent) => ({
                                  ...agent,
                                  kind: 'agent'
                                }))
                              )
                            ) : (
                              <p className="text-xs text-muted">
                                No Agents reference this skill in the Factory
                                snapshot.
                              </p>
                            )}
                          </div>
                        </>
                      )}
                      {selectedModel && (
                        <>
                          <dl className="space-y-2 text-sm">
                            {(
                              [
                                ['ID', selectedModel.model.id],
                                ['Provider', selectedModel.model.provider],
                                ['Model', selectedModel.model.model]
                              ] as const
                            ).map(([label, value]) => (
                              <div
                                key={label}
                                className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2"
                              >
                                <dt className="text-muted">{label}</dt>
                                <dd className="text-primary [overflow-wrap:anywhere]">
                                  {value || 'Not returned'}
                                </dd>
                              </div>
                            ))}
                          </dl>
                          <p className="text-xs text-muted">
                            Available model summaries supply these fields. Public model parameters are unavailable.
                          </p>
                          <div>
                            <h3 className="mb-1 text-xs font-semibold text-primary">
                              Runtime components using this model
                            </h3>
                            {runtimeState.status === 'loading' ? (
                              <p role="status" className="text-xs text-muted">
                                Checking runtime component references…
                              </p>
                            ) : (modelUsers[selectedModel.index] ?? []).length >
                              0 ? (
                              componentLinks(modelUsers[selectedModel.index])
                            ) : (
                              <p className="text-xs text-muted">
                                No matching model reference from the checked
                                runtime components.
                              </p>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </aside>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  )
}

export default ToolsExplorer
