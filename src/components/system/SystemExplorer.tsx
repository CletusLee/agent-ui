'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Activity, Boxes, Database, ExternalLink, RefreshCw, Server, Settings2, Sparkles } from 'lucide-react'
import { useQueryState } from 'nuqs'
import { Button } from '@/components/ui/button'
import {
  getAgentOSConfigSummaryAPI,
  getAgentOSEndpointStatusAPI,
  getAgentOSHealthAPI,
  getAgentOSInfoAPI,
  getAgentOSModelsAPI,
  getFactoryRevisionAPI
} from '@/api/os'
import {
  AgentOSConfigSummary,
  AgentOSHealth,
  AgentOSInfo,
  AgentOSModelSummary,
  FactoryRevision
} from '@/types/os'
import { useStore } from '@/store'
import RegistryPanel from '@/components/system/RegistryPanel'
import QueuePanel from '@/components/system/QueuePanel'
import { ApprovalsPanel, SchedulesPanel } from '@/components/system/SystemOperations'
import { systemReadStatus, systemRequestSignal } from '@/components/system/systemReads'

const SECTIONS = [
  { id: 'deployment', label: 'Deployment' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'schedules', label: 'Schedules' },
  { id: 'queue', label: 'Durable Queue' },
  { id: 'registry', label: 'Registry' },
  { id: 'management', label: 'Management' }
] as const

type SectionId = (typeof SECTIONS)[number]['id']

type RequestState<T> =
  | { status: 'loading'; data?: T }
  | { status: 'success'; data: T }
  | { status: 'checked'; data: T }
  | { status: 'error'; error: string; data?: T }

type EndpointCheck = {
  feature: string
  path: string
  state: 'loading' | 'checked' | 'error'
  httpStatus?: number
  error?: string
  checkedAt?: string
}

type ExternalCheck = {
  id: 'langfuse' | 'gateway' | 'backstage'
  httpStatus?: number
  error?: string
  checkedAt: string
}

const managementRoutes = [
  { feature: 'Components', path: '/components' },
  { feature: 'Service accounts', path: '/service-accounts' }
] as const

const endpointStatusMessage = (status?: number, requestError?: string) => {
  if (requestError) return 'Request failed. Check AgentOS reachability and try again.'
  if (status === undefined) return 'Waiting for the endpoint check.'
  if (status >= 200 && status < 300) return 'Endpoint responded to the read-only probe.'
  return systemReadStatus(status)
}

const initialState = <T,>(): RequestState<T> => ({ status: 'loading' })

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to load this AgentOS source.'

const sessionDatabaseDisplayName = (database: { db_id: string; display_name?: string }) => {
  const displayName = database.display_name?.trim()
  if (!displayName) return 'Database name not returned'
  return displayName === database.db_id ? 'Display name matches database ID' : displayName
}

const Metric = ({ label, value, positive = false }: { label: string; value: string | number; positive?: boolean }) => (
  <div className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
    <p className="text-[10px] font-medium uppercase tracking-wide text-muted">{label}</p>
    <p className={`mt-1 break-words text-lg font-semibold ${positive ? 'text-positive' : 'text-primary'}`}>{value}</p>
  </div>
)

const Panel = ({
  title,
  description,
  icon: Icon,
  state,
  onRetry,
  children
}: {
  title: string
  description: string
  icon: typeof Server
  state: RequestState<unknown>
  onRetry: () => void
  children: React.ReactNode
}) => (
  <section className="min-w-0 space-y-3 rounded-xl border border-primary/10 bg-card p-4">
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <span className="rounded-lg border border-primary/10 bg-background p-2 text-primary">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <h3 className="break-words text-base font-semibold text-primary">{title}</h3>
          <p className="mt-1 break-words text-[11px] text-muted">{description}</p>
        </div>
      </div>
      {state.status !== 'error' && (
        <Button type="button" variant="ghost" size="icon" disabled={state.status === 'loading'} aria-label={`Refresh ${title.toLowerCase()}`} onClick={onRetry}>
          <RefreshCw className="size-4" aria-hidden="true" />
        </Button>
      )}
    </div>
    {state.status === 'error' && (
      <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
        <p className="break-words text-xs text-destructive">{state.error}</p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry} className="mt-2">
          <RefreshCw className="size-3.5" /> Retry
        </Button>
      </div>
    )}
    {state.status === 'loading' && !state.data ? (
      <div className="rounded-lg border border-primary/10 p-4 text-xs text-muted">Loading {title.toLowerCase()}…</div>
    ) : state.data !== undefined ? children : null}
  </section>
)

const SystemSection = ({ id, description, children }: {
  id: SectionId
  description?: string
  children: React.ReactNode
}) => (
  <section id={id} aria-labelledby={`${id}-heading`} className="min-w-0 scroll-mt-16 space-y-3">
    <div>
      <h2 id={`${id}-heading`} tabIndex={-1} className="w-fit rounded-sm text-xl font-semibold tracking-tight text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
        {SECTIONS.find((section) => section.id === id)?.label}
      </h2>
      {description && <p className="mt-1 text-sm text-muted">{description}</p>}
    </div>
    {children}
  </section>
)

const ComponentList = ({
  label,
  items
}: {
  label: string
  items: AgentOSConfigSummary['agents']
}) => (
  <details className="min-w-0 rounded-lg border border-primary/10 bg-background">
    <summary className="cursor-pointer px-3 py-2 text-xs text-primary">
      {label} · {items.length}
    </summary>
    <ul className="max-h-56 space-y-2 overflow-auto border-t border-primary/10 p-3">
      {items.map((item) => (
        <li key={item.id} className="min-w-0 border-b border-primary/5 pb-2 last:border-0 last:pb-0">
          <p className="break-words text-xs text-primary">{item.name || item.id}</p>
          {item.name && <p className="mt-0.5 break-all font-mono text-[10px] text-muted">{item.id}</p>}
          {item.description && <p className="mt-1 break-words text-[10px] text-muted">{item.description}</p>}
        </li>
      ))}
      {items.length === 0 && <li className="text-xs text-muted">No components were returned.</li>}
    </ul>
  </details>
)

const SystemExplorer = () => {
  const { selectedEndpoint, authToken } = useStore()
  const [sectionQuery] = useQueryState('system_section')
  const [sectionSelection, setSectionSelection] = useState<SectionId | null>(null)
  const workspaceRef = useRef<HTMLElement>(null)
  const [health, setHealth] = useState<RequestState<AgentOSHealth>>(initialState)
  const [info, setInfo] = useState<RequestState<AgentOSInfo>>(initialState)
  const [config, setConfig] = useState<RequestState<AgentOSConfigSummary>>(initialState)
  const [models, setModels] = useState<RequestState<AgentOSModelSummary[]>>(initialState)
  const [revision, setRevision] = useState<RequestState<FactoryRevision>>(initialState)
  const [management, setManagement] = useState<RequestState<EndpointCheck[]>>({
    status: 'loading',
    data: managementRoutes.map((route) => ({ ...route, state: 'loading' }))
  })
  const [external, setExternal] = useState<RequestState<ExternalCheck[]>>({ status: 'loading', data: [] })
  const [deploymentCheckedAt, setDeploymentCheckedAt] = useState<string | null>(null)
  const [listsRefreshKey, setListsRefreshKey] = useState(0)
  const deploymentSequence = useRef(0)
  const deploymentController = useRef<AbortController | null>(null)
  const configSequence = useRef(0)
  const configController = useRef<AbortController | null>(null)
  const revisionSequence = useRef(0)
  const revisionController = useRef<AbortController | null>(null)
  const managementSequence = useRef(0)
  const managementController = useRef<AbortController | null>(null)
  const managementRouteControllers = useRef<Record<string, AbortController>>({})
  const externalSequence = useRef(0)
  const externalController = useRef<AbortController | null>(null)

  const loadDeployment = useCallback(async () => {
    deploymentController.current?.abort()
    const controller = new AbortController()
    deploymentController.current = controller
    const currentSequence = ++deploymentSequence.current
    setHealth((current) => ({ status: 'loading', data: current.data }))
    setInfo((current) => ({ status: 'loading', data: current.data }))

    const results = await Promise.allSettled([
      getAgentOSHealthAPI(selectedEndpoint, authToken, controller.signal),
      getAgentOSInfoAPI(selectedEndpoint, authToken, controller.signal)
    ])
    if (controller.signal.aborted || currentSequence !== deploymentSequence.current) return

    const toState = <T,>(result: PromiseSettledResult<T>, data?: T): RequestState<T> =>
      result.status === 'fulfilled'
        ? { status: 'success', data: result.value }
        : { status: 'error', error: errorMessage(result.reason), data }
    setHealth((current) => toState(results[0], current.data))
    setInfo((current) => toState(results[1], current.data))
    setDeploymentCheckedAt(new Date().toLocaleString())
  }, [selectedEndpoint, authToken])

  const loadConfig = useCallback(async (includeModelsSource = false) => {
    configController.current?.abort()
    const controller = new AbortController()
    configController.current = controller
    const currentSequence = ++configSequence.current
    setConfig((current) => ({ status: 'loading', data: current.data }))
    setModels((current) => ({ status: 'loading', data: current.data }))
    const modelProbe = includeModelsSource
      ? getAgentOSModelsAPI(selectedEndpoint, authToken, controller.signal).then(
          (data) => ({ status: 'success' as const, data }),
          (error: unknown) => ({ status: 'error' as const, error })
        )
      : null

    try {
      const result = await getAgentOSConfigSummaryAPI(selectedEndpoint, authToken, systemRequestSignal(controller.signal))
      if (controller.signal.aborted || currentSequence !== configSequence.current) return
      setConfig({ status: 'success', data: result })

      if (result.available_models !== undefined) {
        setModels({ status: 'success', data: result.available_models })
        if (modelProbe) await modelProbe
      } else if (modelProbe) {
        const probe = await modelProbe
        if (controller.signal.aborted || currentSequence !== configSequence.current) return
        setModels((current) => probe.status === 'success'
          ? { status: 'success', data: probe.data }
          : { status: 'error', error: errorMessage(probe.error), data: current.data })
      } else {
        try {
          const modelResult = await getAgentOSModelsAPI(selectedEndpoint, authToken, controller.signal)
          if (controller.signal.aborted || currentSequence !== configSequence.current) return
          setModels({ status: 'success', data: modelResult })
        } catch (error) {
          if (controller.signal.aborted || currentSequence !== configSequence.current) return
          setModels((current) => ({ status: 'error', error: errorMessage(error), data: current.data }))
        }
      }
    } catch (error) {
      if (controller.signal.aborted || currentSequence !== configSequence.current) return
      setConfig((current) => ({ status: 'error', error: errorMessage(error), data: current.data }))
      if (modelProbe) {
        const probe = await modelProbe
        if (controller.signal.aborted || currentSequence !== configSequence.current) return
        setModels((current) => probe.status === 'success'
          ? { status: 'success', data: probe.data }
          : { status: 'error', error: errorMessage(probe.error), data: current.data })
      } else {
        try {
          const modelResult = await getAgentOSModelsAPI(selectedEndpoint, authToken, controller.signal)
          if (controller.signal.aborted || currentSequence !== configSequence.current) return
          setModels({ status: 'success', data: modelResult })
        } catch (modelError) {
          if (controller.signal.aborted || currentSequence !== configSequence.current) return
          setModels((current) => ({ status: 'error', error: errorMessage(modelError), data: current.data }))
        }
      }
    }
  }, [selectedEndpoint, authToken])

  const loadRevision = useCallback(async () => {
    revisionController.current?.abort()
    const controller = new AbortController()
    revisionController.current = controller
    const currentSequence = ++revisionSequence.current
    setRevision((current) => ({ status: 'loading', data: current.data }))

    try {
      const result = await getFactoryRevisionAPI(selectedEndpoint, authToken, controller.signal)
      if (controller.signal.aborted || currentSequence !== revisionSequence.current) return
      setRevision({ status: 'success', data: result })
    } catch (error) {
      if (controller.signal.aborted || currentSequence !== revisionSequence.current) return
      setRevision((current) => ({ status: 'error', error: errorMessage(error), data: current.data }))
    }
  }, [selectedEndpoint, authToken])

  const load = useCallback(async () => {
    await Promise.allSettled([loadDeployment(), loadConfig(true), loadRevision()])
  }, [loadDeployment, loadConfig, loadRevision])

  const checkManagement = useCallback(async () => {
    managementController.current?.abort()
    Object.values(managementRouteControllers.current).forEach((controller) => controller.abort())
    managementRouteControllers.current = {}
    const controller = new AbortController()
    managementController.current = controller
    const currentSequence = ++managementSequence.current
    const requestSignal = systemRequestSignal(controller.signal)
    setManagement({
      status: 'loading',
      data: managementRoutes.map((route) => ({ ...route, state: 'loading' }))
    })

    const results = await Promise.allSettled(
      managementRoutes.map((route) =>
        getAgentOSEndpointStatusAPI(selectedEndpoint, route.path, authToken, requestSignal)
      )
    )
    if (controller.signal.aborted || currentSequence !== managementSequence.current) return

    const checkedAt = new Date().toLocaleString()
    const data = managementRoutes.map((route, index) => {
      const result = results[index]
      return result.status === 'fulfilled'
        ? { ...route, state: 'checked' as const, httpStatus: result.value, checkedAt }
        : { ...route, state: 'error' as const, error: errorMessage(result.reason), checkedAt }
    })
    const hasRequestErrors = data.some((item) => item.state === 'error')
    setManagement(
      hasRequestErrors
        ? { status: 'error', error: 'Some capability checks could not reach AgentOS.', data }
        : { status: 'checked', data }
    )
  }, [selectedEndpoint, authToken])

  const checkManagementRoute = useCallback(async (path: string) => {
    const route = managementRoutes.find((item) => item.path === path)
    if (!route) return
    managementRouteControllers.current[path]?.abort()
    const controller = new AbortController()
    managementRouteControllers.current[path] = controller
    setManagement((current) => ({
      status: 'loading',
      data: (current.data ?? managementRoutes.map((item) => ({ ...item, state: 'loading' as const }))).map((item) =>
        item.path === path ? { ...item, state: 'loading' as const, error: undefined } : item
      )
    }))

    try {
      const httpStatus = await getAgentOSEndpointStatusAPI(selectedEndpoint, path, authToken, systemRequestSignal(controller.signal))
      if (controller.signal.aborted) return
      const checkedAt = new Date().toLocaleString()
      setManagement((current) => {
        const data = (current.data ?? []).map((item) =>
          item.path === path ? { ...item, state: 'checked' as const, httpStatus, error: undefined, checkedAt } : item
        )
        return data.some((item) => item.state === 'error')
          ? { status: 'error', error: 'Some capability checks could not reach AgentOS.', data }
          : { status: 'checked', data }
      })
    } catch (error) {
      if (controller.signal.aborted) return
      const checkedAt = new Date().toLocaleString()
      setManagement((current) => {
        const data = (current.data ?? []).map((item) =>
          item.path === path ? { ...item, state: 'error' as const, error: errorMessage(error), checkedAt } : item
        )
        return { status: 'error', error: 'Some capability checks could not reach AgentOS.', data }
      })
    }
  }, [selectedEndpoint, authToken])

  const checkExternal = useCallback(async () => {
    externalController.current?.abort()
    const controller = new AbortController()
    externalController.current = controller
    const currentSequence = ++externalSequence.current
    setExternal((current) => ({ status: 'loading', data: current.data }))

    try {
      const response = await fetch('/api/integrations/status', {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal
      })
      if (!response.ok) throw new Error(`Status probe returned HTTP ${response.status}.`)
      const checks = await response.json() as ExternalCheck[]
      if (controller.signal.aborted || currentSequence !== externalSequence.current) return
      const hasFailures = checks.some((item) => item.error || item.httpStatus === undefined || item.httpStatus < 200 || item.httpStatus >= 300)
      setExternal(hasFailures
        ? { status: 'error', error: 'One or more external service health checks did not return a successful status.', data: checks }
        : { status: 'success', data: checks })
    } catch (error) {
      if (controller.signal.aborted || currentSequence !== externalSequence.current) return
      setExternal((current) => ({ status: 'error', error: errorMessage(error), data: current.data ?? [] }))
    }
  }, [])

  useEffect(() => {
    void load()
    void checkManagement()
    void checkExternal()
    return () => {
      deploymentController.current?.abort()
      deploymentSequence.current += 1
      configController.current?.abort()
      configSequence.current += 1
      revisionController.current?.abort()
      revisionSequence.current += 1
      managementController.current?.abort()
      managementSequence.current += 1
      Object.values(managementRouteControllers.current).forEach((controller) => controller.abort())
      managementRouteControllers.current = {}
      externalController.current?.abort()
      externalSequence.current += 1
    }
  }, [load, checkManagement, checkExternal])

  const focusSection = useCallback((id: string | null) => {
    const matched = SECTIONS.find((section) => section.id === id)
    setSectionSelection(matched?.id ?? null)
    if (!matched) return

    const destination = workspaceRef.current?.querySelector<HTMLElement>(`#${matched.id}`)
    destination?.scrollIntoView({ block: 'start' })
    destination?.querySelector('h2')?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const locationChanged = () => focusSection(window.location.hash.slice(1) || sectionQuery)
    const frame = requestAnimationFrame(locationChanged)
    window.addEventListener('hashchange', locationChanged)
    window.addEventListener('popstate', locationChanged)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('hashchange', locationChanged)
      window.removeEventListener('popstate', locationChanged)
    }
  }, [focusSection, sectionQuery])

  const healthData = health.data
  const infoData = info.data
  const configData = config.data
  const revisionData = revision.data
  const modelData = models.data ?? []
  const componentCount = (items?: AgentOSConfigSummary['agents']) => items?.length ?? '—'
  const healthStatus = healthData?.status?.toUpperCase() || 'UNKNOWN'
  const deploymentErrors = [
    health.status === 'error' ? `/health failed: ${health.error}` : null,
    info.status === 'error' ? `/info failed: ${info.error}` : null,
  ].filter((error): error is string => error !== null)
  const hasDeploymentData = healthData !== undefined || infoData !== undefined
  const deploymentState: RequestState<unknown> = deploymentErrors.length > 0
    ? { status: 'error', error: deploymentErrors.join(' · '), ...(hasDeploymentData ? { data: true } : {}) }
    : health.status === 'loading' || info.status === 'loading'
      ? { status: 'loading', ...(hasDeploymentData ? { data: true } : {}) }
      : { status: 'success', data: true }

  return (
    <main ref={workspaceRef} className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto bg-background text-foreground [scrollbar-gutter:stable]">
      <div className="mx-auto w-full max-w-[1660px] px-[clamp(12px,2.4vw,40px)] pb-8 pt-5">
        <header className="mb-4 flex min-w-0 flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-primary">System &amp; integrations</h1>
            <p className="mt-1.5 text-sm text-muted">Inspect deployment health and read operational records.</p>
            <p className="mt-1 break-all font-mono text-xs text-muted">{selectedEndpoint}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => { void load(); void checkManagement(); void checkExternal(); setListsRefreshKey((value) => value + 1) }}>
            <RefreshCw className="size-3.5" /> Refresh all
          </Button>
        </header>

        <nav aria-label="System sections" className="sticky top-0 z-10 mb-6 flex min-w-0 flex-wrap items-center gap-x-4 border-b border-border bg-background sm:gap-x-5">
          {SECTIONS.map(({ id, label }) => (
            <a
              key={id}
              href={`#${id}`}
              aria-current={sectionSelection === id ? 'location' : undefined}
              onClick={() => requestAnimationFrame(() => focusSection(id))}
              className="border-b-2 border-transparent px-1 py-2.5 text-sm font-semibold text-muted hover:text-brand aria-[current=location]:border-brand aria-[current=location]:text-brand"
            >
              {label}
            </a>
          ))}
        </nav>

        <div className="min-w-0 space-y-7">
          <SystemSection id="deployment">
            <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
              <Panel title="AgentOS deployment" description="GET /health · GET /info" icon={Server} state={deploymentState} onRetry={() => void loadDeployment()}>
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  <Metric label="Health" value={healthStatus} positive={healthStatus === 'OK' || healthStatus === 'HEALTHY'} />
                  <Metric label="Agno version" value={infoData?.agno_version || 'Not returned'} />
                  <Metric label="AgentOS ID" value={infoData?.os_id || 'Not returned'} />
                  <Metric label="Authentication" value={infoData?.auth_mode || 'Not returned'} />
                  <Metric label="Started at" value={healthData?.instantiated_at ? new Date(healthData.instantiated_at).toLocaleString() : 'Not returned'} />
                  <Metric label="MCP enabled" value={infoData?.mcp?.enabled === undefined ? 'Not returned' : infoData.mcp.enabled ? 'Yes' : 'No'} />
                </div>
                {deploymentCheckedAt && <p className="text-xs text-muted">Checked {deploymentCheckedAt}</p>}
              </Panel>

              <Panel title="Registered components" description="Safe component names and IDs from GET /config" icon={Boxes} state={config} onRetry={() => void loadConfig()}>
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
                  <Metric label="Agents" value={componentCount(configData?.agents)} />
                  <Metric label="Teams" value={componentCount(configData?.teams)} />
                  <Metric label="Workflows" value={componentCount(configData?.workflows)} />
                </div>
                <div className="space-y-2">
                  {configData && <>
                    <ComponentList label="Agents" items={configData.agents} />
                    <ComponentList label="Teams" items={configData.teams} />
                    <ComponentList label="Workflows" items={configData.workflows} />
                  </>}
                </div>
              </Panel>

              <Panel title="Factory registry snapshot" description="GET /factory/revision" icon={Boxes} state={revision} onRetry={() => void loadRevision()}>
                {revisionData && <div className="rounded-lg border border-primary/10 bg-background p-3 text-xs">
                  <p className="font-medium text-primary">Factory definitions</p>
                  <p className="mt-1 break-all font-mono text-[10px] text-muted">Revision {revisionData.revision || 'Not returned'}</p>
                  <p className="mt-1 text-[10px] text-muted">{revisionData.agents ?? '—'} agents · {revisionData.teams ?? '—'} teams · {revisionData.workflows ?? '—'} workflows</p>
                </div>}
              </Panel>

              <Panel title="Session storage" description="Safe projection of GET /config.session.dbs" icon={Database} state={config} onRetry={() => void loadConfig()}>
                <p className="text-xs text-muted">{configData?.session_db_ids.length ?? '—'} session database(s) configured.</p>
                {configData?.session_databases.length ? (
                  <ul className="space-y-2">
                    {configData.session_databases.map((database) => <li key={database.db_id} className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
                      <p className="break-words text-xs text-primary">{sessionDatabaseDisplayName(database)}</p>
                      <p className="mt-1 break-all font-mono text-[10px] text-muted">{database.db_id}</p>
                    </li>)}
                  </ul>
                ) : configData ? <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">No session database IDs were returned.</p> : null}
              </Panel>

              <Panel title="Available models" description="GET /config.available_models · fallback: GET /models" icon={Sparkles} state={models} onRetry={() => void loadConfig()}>
                {modelData.length > 0 ? (
                  <ul className="space-y-2">
                    {modelData.map((model, index) => <li key={`${model.id || model.model || model.name || 'model'}-${index}`} className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
                      <p className="break-words text-sm font-medium text-primary">{model.name || model.id || model.model || 'Unnamed model'}</p>
                      <p className="mt-1 break-words text-[11px] text-muted">{model.provider || 'Provider not returned'}{model.model && model.model !== model.id ? ` · ${model.model}` : ''}</p>
                    </li>)}
                  </ul>
                ) : models.status === 'success' ? <p className="rounded-lg border border-primary/10 bg-background p-4 text-xs text-muted">AgentOS returned no available models.</p> : null}
              </Panel>

              <Panel title="AgentOS interfaces" description="Registered interfaces and MCP availability" icon={Activity} state={config} onRetry={() => void loadConfig()}>
                <Metric label="Interfaces" value={configData?.interfaces.length ?? '—'} />
                {configData?.interfaces.length ? configData.interfaces.map((item, index) => <div key={`${item.id || item.name || 'interface'}-${index}`} className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-primary">{item.name || item.id || item.type || 'Interface'}{item.type ? ` · ${item.type}` : ''}</div>) : configData && <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">No AgentOS interfaces are registered in this configuration.</p>}
              </Panel>
            </div>
          </SystemSection>

          <SystemSection id="integrations">
            <Panel title="Health probes" description="HTTP checks from the Agent UI container over the Compose network" icon={ExternalLink} state={external} onRetry={() => void checkExternal()}>
              <div className="grid min-w-0 grid-cols-1 gap-3 text-xs lg:grid-cols-3">
                {[
                  {
                    id: 'langfuse',
                    name: 'Langfuse',
                    probe: 'GET /api/public/health',
                    description: 'Public health probe.',
                    links: [
                      { label: 'Open Langfuse', href: 'http://127.0.0.1:3001' },
                      { label: 'Public health endpoint', href: 'http://127.0.0.1:3001/api/public/health' },
                    ],
                  },
                  {
                    id: 'gateway',
                    name: 'Gateway',
                    probe: 'GET /health',
                    description: 'Factory gateway health probe.',
                    links: [
                      { label: 'Gateway health', href: 'http://127.0.0.1:7778/health' },
                      { label: 'PAY-482 report', href: 'http://127.0.0.1:7778/report' },
                    ],
                  },
                  {
                    id: 'backstage',
                    name: 'Backstage',
                    probe: 'GET /healthcheck',
                    description: 'Backstage backend health probe.',
                    links: [
                      { label: 'Open Backstage catalog', href: 'http://127.0.0.1:7007/' },
                    ],
                  },
                ].map((integration) => {
                  const check = external.data?.find((item) => item.id === integration.id)
                  const healthy = check?.httpStatus !== undefined && check.httpStatus >= 200 && check.httpStatus < 300 && !check.error
                  return (
                  <div key={integration.name} className="rounded-lg border border-primary/10 bg-background p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium text-primary">{integration.name}</p>
                      <span className={`rounded-full border px-2 py-1 text-[10px] font-semibold ${healthy ? 'border-positive/30 bg-positive/10 text-positive' : 'border-primary/10 text-muted'}`}>
                        {check?.httpStatus ? `HTTP ${check.httpStatus}` : check?.error ? 'Unreachable' : external.status === 'error' ? 'Check unavailable' : 'Checking'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted">{integration.description}</p>
                    <p className="mt-1 font-mono text-[10px] text-muted">{integration.probe}</p>
                    {check?.checkedAt && <p className="mt-1 text-[10px] text-muted">Checked {new Date(check.checkedAt).toLocaleString()}</p>}
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                      {integration.links.map((link) => (
                        <a key={link.href} className="inline-flex items-center gap-1 text-primary underline underline-offset-2" href={link.href} target="_blank" rel="noreferrer">
                          {link.label}<ExternalLink className="size-3" />
                        </a>
                      ))}
                    </div>
                  </div>
                  )
                })}
              </div>
            </Panel>
          </SystemSection>

          <SystemSection id="approvals" description="For an interactive pause, open the related Run. POC business reviews are tracked in their Workflow.">
            <ApprovalsPanel refreshKey={listsRefreshKey} />
          </SystemSection>

          <SystemSection id="schedules" description={/^https?:\/\/(localhost|127\.0\.0\.1):7777\/?$/.test(selectedEndpoint)
            ? 'The local Compose configuration leaves the scheduler background runner disabled.'
            : 'The AgentOS list reports each schedule’s state. Runner state is unavailable.'}>
            <SchedulesPanel refreshKey={listsRefreshKey} />
          </SystemSection>

          <SystemSection id="queue">
            <QueuePanel refreshKey={listsRefreshKey} />
          </SystemSection>

          <SystemSection id="registry">
            <RegistryPanel refreshKey={listsRefreshKey} />
          </SystemSection>

          <SystemSection id="management">
            <Panel title="Management capability routes" description="AgentOS HTTP availability probes" icon={Settings2} state={management} onRetry={() => void checkManagement()}>
              <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
                {management.data?.map((item) => {
                  const healthy = item.state === 'checked' && item.httpStatus !== undefined && item.httpStatus >= 200 && item.httpStatus < 300
                  return (
                    <div key={item.path} className="min-w-0 rounded-lg border border-border bg-background p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-primary">{item.feature}</p>
                        <span className={`rounded-full border px-2 py-1 text-[10px] font-semibold ${healthy ? 'border-positive/30 bg-positive/10 text-positive' : 'border-primary/10 text-muted'}`}>
                          {item.state === 'loading' ? 'Checking' : item.httpStatus ? `HTTP ${item.httpStatus}` : 'Request failed'}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-muted">{endpointStatusMessage(item.httpStatus, item.error)}</p>
                      <p className="mt-1 font-mono text-[10px] text-muted">GET {item.path}</p>
                      {item.checkedAt && <p className="mt-1 text-[10px] text-muted">Checked {item.checkedAt}</p>}
                      <Button type="button" variant="outline" size="sm" className="mt-2" disabled={item.state === 'loading'} onClick={() => void checkManagementRoute(item.path)} aria-label={`Recheck ${item.feature.toLowerCase()}`}>
                        <RefreshCw className="size-3.5" /> Recheck
                      </Button>
                    </div>
                  )
                })}
              </div>
            </Panel>
          </SystemSection>
        </div>
      </div>
    </main>
  )
}

export default SystemExplorer
