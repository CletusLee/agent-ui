'use client'

import { useExtension } from '@/hooks/useExtension'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import {
  AlertCircle,
  Bot,
  ChevronLeft,
  ChevronRight,
  History,
  LoaderCircle,
  MessageSquare,
  Users,
  Workflow
} from 'lucide-react'

import {
  getAgentRuntimeDetailsAPI,
  getFactoryAgentDefinitionAPI,
  getFactoryTeamDefinitionAPI,
  getFactoryWorkflowDefinitionAPI,
  getWorkflowsAPI,
  getTeamRuntimeDetailsAPI
} from '@/api/os'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import {
  AgentRuntimeDetails,
  FactoryAgentDefinition,
  FactoryTeamDefinition,
  TeamRuntimeDetails,
  WorkflowDefinition,
  WorkflowStepDefinition
} from '@/types/os'

type ComponentDetailsProps = {
  kind: 'agent' | 'team'
  id: string
  onSelectAgent?: (agentId: string) => void
  onBack?: () => void
  onOpenChat?: (href: string) => void
  backLabel?: string
  showWorkspaceActions?: boolean
}

const Section = ({
  title,
  children
}: {
  title: string
  children: ReactNode
}) => (
  <section className="space-y-3 border-t border-primary/10 pt-4">
    <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted">
      {title}
    </h4>
    {children}
  </section>
)

const Value = ({ label, value }: { label: string; value?: string | null }) => (
  <div className="min-w-0 rounded-lg border border-primary/10 bg-accent p-3">
    <div className="text-[10px] font-medium uppercase tracking-wide text-muted">
      {label}
    </div>
    <div className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-primary">
      {value?.trim() || 'Not provided'}
    </div>
  </div>
)

const ErrorMessage = ({
  message,
  onRetry
}: {
  message: string
  onRetry?: () => void
}) => (
  <div
    role="alert"
    className="flex flex-col items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs leading-5 text-destructive sm:flex-row sm:items-center sm:justify-between"
  >
    <AlertCircle className="mt-0.5 size-4 shrink-0" />
    <span className="min-w-0 flex-1">{message}</span>
    {onRetry && (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 shrink-0 border-destructive/30 px-2 text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={onRetry}
      >
        Retry
      </Button>
    )}
  </div>
)

const JsonDetails = ({ title, value }: { title: string; value: unknown }) => (
  <details className="rounded-lg border border-primary/10 bg-accent p-3">
    <summary className="cursor-pointer text-xs font-medium text-primary">
      {title}
    </summary>
    <pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 pt-3 font-mono text-[11px] leading-5 text-muted">
      {JSON.stringify(value, null, 2)}
    </pre>
  </details>
)

const settingState = (value?: boolean) => typeof value === 'boolean'
  ? (value ? 'Enabled' : 'Disabled')
  : undefined

const workflowReferencesComponent = (
  steps: WorkflowStepDefinition[] = [],
  kind: ComponentDetailsProps['kind'],
  id: string
): boolean =>
  steps.some((step) => {
    if (step.type === kind && step.ref === id) return true
    return (
      workflowReferencesComponent(step.steps, kind, id) ||
      workflowReferencesComponent(step.else_steps, kind, id)
    )
  })

const ComponentDetails = ({
  kind,
  id,
  onSelectAgent,
  onBack,
  onOpenChat,
  backLabel,
  showWorkspaceActions = false
}: ComponentDetailsProps) => {
  const hasAgents = useExtension('agents')
  const hasTeams = useExtension('teams')
  const caps = useCapabilities()
  const hasWorkflows = useExtension('workflows') && caps.allowed('workflows')
  const detail = kind === 'agent' ? 'agentDetail' : 'teamDetail'
  const canReadDetail = caps.allowed(detail)
  const canChat = caps.allowed(kind === 'agent' ? 'agentRun' : 'teamRun')
  const { selectedEndpoint, authToken, isEndpointActive, agents, teams } = useStore()
  const hasDefinition = kind === "agent" ? hasAgents : hasTeams
  const [definition, setDefinition] = useState<
    FactoryAgentDefinition | FactoryTeamDefinition | null
  >(null)
  const [runtime, setRuntime] = useState<
    AgentRuntimeDetails | TeamRuntimeDetails | null
  >(null)
  const [definitionLoading, setDefinitionLoading] = useState(true)
  const [runtimeLoading, setRuntimeLoading] = useState(true)
  const [definitionError, setDefinitionError] = useState('')
  const [runtimeError, setRuntimeError] = useState('')
  const [definitionRetryCount, setDefinitionRetryCount] = useState(0)
  const [runtimeRetryCount, setRuntimeRetryCount] = useState(0)
  const [workflowDefinitions, setWorkflowDefinitions] = useState<
    WorkflowDefinition[]
  >([])
  const [workflowTotal, setWorkflowTotal] = useState(0)
  const [workflowFailureCount, setWorkflowFailureCount] = useState(0)
  const [workflowLoading, setWorkflowLoading] = useState(true)
  const [workflowError, setWorkflowError] = useState('')
  const [workflowRetryCount, setWorkflowRetryCount] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setDefinition(null)
    setDefinitionError('')
    if (!hasDefinition) { setDefinitionLoading(false); return }
    setDefinitionLoading(true)

    if (!isEndpointActive) {
      setDefinitionError('Connect to AgentOS to load component details.')
      setDefinitionLoading(false)
      return () => controller.abort()
    }

    const request =
      kind === 'agent'
        ? getFactoryAgentDefinitionAPI(
            selectedEndpoint,
            id,
            authToken,
            controller.signal
          )
        : getFactoryTeamDefinitionAPI(
            selectedEndpoint,
            id,
            authToken,
            controller.signal
          )
    request
      .then((result) => {
        if (!controller.signal.aborted) setDefinition(result)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setDefinitionError(
          error instanceof Error
            ? error.message
            : 'Factory definition could not be loaded.'
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setDefinitionLoading(false)
      })

    return () => controller.abort()
  }, [
    authToken,
    hasDefinition, definitionRetryCount,
    id,
    isEndpointActive,
    kind,
    selectedEndpoint
  ])

  useEffect(() => {
    const controller = new AbortController()
    setRuntime(null)
    setRuntimeError('')
    if (!canReadDetail) {
      setRuntimeLoading(false)
      return
    }
    setRuntimeLoading(true)

    if (!isEndpointActive) {
      setRuntimeError('Connect to AgentOS to load runtime details.')
      setRuntimeLoading(false)
      return () => controller.abort()
    }

    const request =
      kind === 'agent'
        ? getAgentRuntimeDetailsAPI(
            selectedEndpoint,
            id,
            authToken,
            controller.signal
          )
        : getTeamRuntimeDetailsAPI(
            selectedEndpoint,
            id,
            authToken,
            controller.signal
          )

    request
      .then((result) => {
        if (!controller.signal.aborted) setRuntime(result)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setRuntimeError(
          error instanceof Error
            ? error.message
            : 'AgentOS runtime details could not be loaded.'
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setRuntimeLoading(false)
      })

    return () => controller.abort()
  }, [authToken, id, isEndpointActive, kind, runtimeRetryCount, selectedEndpoint, canReadDetail])

  useEffect(() => {
    const controller = new AbortController()
    setWorkflowDefinitions([])
    setWorkflowTotal(0)
    setWorkflowFailureCount(0)
    setWorkflowError('')
    if (!hasWorkflows) { setWorkflowLoading(false); return }
    setWorkflowLoading(true)

    if (!isEndpointActive) {
      setWorkflowError('Connect to AgentOS to load Workflow references.')
      setWorkflowLoading(false)
      return () => controller.abort()
    }

    getWorkflowsAPI(selectedEndpoint, authToken, controller.signal)
      .then(async (summaries) => {
        if (controller.signal.aborted) return
        setWorkflowTotal(summaries.length)

        const results = await Promise.allSettled(
          summaries.map((workflow) =>
            getFactoryWorkflowDefinitionAPI(
              selectedEndpoint,
              workflow.id,
              authToken,
              controller.signal
            )
          )
        )
        if (controller.signal.aborted) return

        const definitions = results.flatMap((result) =>
          result.status === 'fulfilled' ? [result.value] : []
        )
        setWorkflowDefinitions(definitions)
        setWorkflowFailureCount(
          results.filter((result) => result.status === 'rejected').length
        )
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setWorkflowError(
          error instanceof Error
            ? error.message
            : 'Workflow references could not be loaded.'
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setWorkflowLoading(false)
      })

    return () => controller.abort()
  }, [authToken, id, isEndpointActive, kind, selectedEndpoint, hasWorkflows, workflowRetryCount])

  const loading = runtimeLoading || (hasDefinition && definitionLoading && !runtime)

  const tools = runtime?.tools
    ? Array.isArray(runtime.tools)
      ? runtime.tools
      : runtime.tools.tools || []
    : []
  const isAgent = kind === 'agent'
  const agentDefinition = definition as FactoryAgentDefinition | null
  const teamDefinition = definition as FactoryTeamDefinition | null
  const teamRuntime = runtime as TeamRuntimeDetails | null
  const runtimeInstructions = runtime?.system_message?.instructions
  const instructions = Array.isArray(runtimeInstructions) ? runtimeInstructions.join('\n\n') : runtimeInstructions
  const memberEvents = typeof teamRuntime?.streaming === 'object' ? teamRuntime.streaming?.stream_member_events : undefined
  const skills = agentDefinition?.skills ?? []
  const factoryMembers = teamDefinition?.members ?? []
  const factoryMemberIds = new Set(factoryMembers.map((member) => member.id))
  const members = [...factoryMembers, ...(teamRuntime?.members ?? [])
    .filter((member) => member.id && !factoryMemberIds.has(member.id))
    .map((member) => ({ id: member.id, name: member.name || member.id, group: '', summary: '' }))]
  const listedComponent = (isAgent ? agents : teams).find((component) => component.id === id)
  const model = runtime?.model ?? listedComponent?.model
  const dbId = runtime?.db_id ?? listedComponent?.db_id
  const chatQuery = new URLSearchParams({ view: 'chat', [kind]: id })
  const runsQuery = new URLSearchParams({ view: 'runs', session_type: kind, component_id: id })
  if (dbId) {
    chatQuery.set('db_id', dbId)
    runsQuery.set('db_id', dbId)
  }
  const chatHref = '/?' + chatQuery.toString()
  const workflowsUsingComponent = workflowDefinitions.filter((workflow) =>
    workflowReferencesComponent(workflow.steps, kind, id)
  )

  return (
    <div className="space-y-5">
      {onBack && backLabel && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="-ml-2 text-muted hover:text-primary"
        >
          <ChevronLeft className="size-4" />
          {backLabel}
        </Button>
      )}

      <header className="flex min-w-0 flex-wrap items-start gap-3">
        <span className="rounded-lg border border-brand/20 bg-accent p-2">
          {isAgent ? (
            <Bot className="size-4 text-muted" />
          ) : (
            <Users className="size-4 text-muted" />
          )}
        </span>
        <div className="min-w-0 flex-1 basis-40">
          <div className="text-[10px] font-medium uppercase tracking-wide text-muted">
            {isAgent ? 'Agent' : 'Team'} details
          </div>
          <h3 className={'mt-1 break-words font-semibold leading-tight tracking-tight text-primary [overflow-wrap:anywhere] ' + (showWorkspaceActions ? 'text-2xl' : 'text-base')}>
            {definition?.name || runtime?.name || listedComponent?.name || id}
          </h3>
          <div className="mt-1 break-all font-mono text-[11px] text-muted">
            {id}
          </div>
        </div>
        {showWorkspaceActions && (runtime || listedComponent) && (
          <div className="flex flex-wrap items-center gap-2">
            {canChat && <Button asChild size="sm">
              <Link href={chatHref} onNavigate={onOpenChat ? (event) => {
                event.preventDefault()
                onOpenChat(chatHref)
              } : undefined}>
                <MessageSquare aria-hidden="true" className="size-3.5" /> Open Chat
              </Link>
            </Button>}
            {caps.allowed('sessions') && caps.status('sessions') !== 'notConfigured' && <Button asChild variant="outline" size="sm">
              <Link href={'/?' + runsQuery.toString()}>
                <History aria-hidden="true" className="size-3.5" /> View Runs
              </Link>
            </Button>}
          </div>
        )}
      </header>

      {(definition || runtime || listedComponent) && (
        <div className="space-y-3 rounded-lg border border-primary/10 bg-[#f5f8fb] p-3">
          {isAgent && agentDefinition?.summary && (
            <p className="max-w-prose break-words text-sm leading-6 text-primary">{agentDefinition.summary}</p>
          )}
          {runtime?.role && <p className="max-w-prose break-words text-sm font-medium text-primary">{runtime.role}</p>}
          <dl className="grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
            {(!isAgent || agentDefinition?.group) && <div className="min-w-0">
              <dt className="text-muted">{isAgent ? 'Role group' : 'Delegation mode'}</dt>
              <dd className="break-words font-medium text-primary [overflow-wrap:anywhere]">
                {(isAgent ? agentDefinition?.group : teamRuntime?.mode) || (loading ? 'Loading…' : 'Not provided')}
              </dd>
            </div>}
            <div className="min-w-0">
              <dt className="text-muted">Model</dt>
              <dd className="break-words font-medium text-primary [overflow-wrap:anywhere]">
                {[model?.provider, model?.model].filter(Boolean).join(' · ') || (loading ? 'Loading…' : 'Not provided')}
              </dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-1.5">
            {runtime?.tools && <span className="rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-primary">{tools.length} runtime {tools.length === 1 ? 'tool' : 'tools'}</span>}
            {isAgent && definition && <span className="rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-primary">{skills.length} {skills.length === 1 ? 'skill' : 'skills'}</span>}
            {!isAgent && (definition || teamRuntime?.members) && <span className="rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-primary">{members.length} {members.length === 1 ? 'member' : 'members'}</span>}
          </div>
        </div>
      )}

      {loading && (
        <div role="status" className="flex items-center gap-2 text-xs text-muted">
          <LoaderCircle className="size-4 animate-spin" />
          Loading component details
        </div>
      )}

      {definitionError && (
        <ErrorMessage
          message={'Factory definition · ' + definitionError}
          onRetry={
            isEndpointActive
              ? () => setDefinitionRetryCount((count) => count + 1)
              : undefined
          }
        />
      )}
      {!canReadDetail && <p className="text-sm text-muted">{caps.reason(detail)}</p>}
      {runtimeError && (
        <ErrorMessage
          message={'AgentOS runtime · ' + runtimeError}
          onRetry={
            isEndpointActive
              ? () => setRuntimeRetryCount((count) => count + 1)
              : undefined
          }
        />
      )}

      {!isAgent && (teamDefinition || teamRuntime?.members) && (
        <Section title={'Team members · ' + members.length}>
          {members.length ? (
            <ul className="divide-y divide-primary/10 overflow-hidden rounded-lg border border-primary/10">
              {members.map((member) => (
                <li key={member.id}>
                  <button
                    type="button"
                    disabled={!onSelectAgent}
                    onClick={() => onSelectAgent?.(member.id)}
                    className="flex w-full min-w-0 items-center justify-between gap-3 p-3 text-left hover:bg-accent focus-visible:outline-offset-[-2px]"
                  >
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-semibold text-primary [overflow-wrap:anywhere]">{member.name}</span>
                      <span className="mt-0.5 block break-all font-mono text-[11px] text-muted">
                        {member.id}{member.group && ' · ' + member.group}
                      </span>
                      {member.summary && <span className="mt-1 block text-xs leading-5 text-muted">{member.summary}</span>}
                    </span>
                    {onSelectAgent && <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted">The available component details list no members.</p>
          )}
        </Section>
      )}

      {!isAgent && runtime && !teamRuntime?.members && !teamDefinition?.members && <p className="text-xs text-muted">AgentOS did not provide team membership.</p>}
      {!hasWorkflows ? <p className="text-xs text-muted">Workflow references require extended workflow definitions.</p> :
      <Section title={workflowLoading || workflowError || workflowFailureCount ? 'Workflow references' : `Workflow references · ${workflowsUsingComponent.length}`}>
        <p className="text-[10px] leading-4 text-muted">
          Source: AgentOS GET /workflows and Factory GET /factory/workflows/{'{workflow_id}'}.
        </p>
        {workflowLoading ? (
          <div className="flex items-center gap-2 text-xs text-muted">
            <LoaderCircle className="size-4 animate-spin" />
            Loading Workflow references
          </div>
        ) : workflowError ? (
          <ErrorMessage
            message={workflowError}
            onRetry={
              isEndpointActive
                ? () => setWorkflowRetryCount((count) => count + 1)
                : undefined
            }
          />
        ) : (
          <>
            {workflowFailureCount > 0 && (
              <ErrorMessage
                message={`${workflowFailureCount} of ${workflowTotal} Workflow definitions could not be loaded. Results may be incomplete.`}
                onRetry={() => setWorkflowRetryCount((count) => count + 1)}
              />
            )}
            {workflowsUsingComponent.length > 0 ? (
              <div className="space-y-2">
                {workflowsUsingComponent.map((workflow) => {
                  const query = new URLSearchParams({ view: 'workflows', factory_kind: 'workflow', factory_id: workflow.id })
                  if (workflow.db_id) query.set('db_id', workflow.db_id)
                  return (
                    <Link
                      key={workflow.id}
                      href={'/?' + query.toString()}
                      className="flex min-w-0 items-center gap-2 rounded-lg border border-primary/10 bg-primaryAccent/50 p-3 hover:border-brand/40 hover:bg-accent"
                    >
                      <Workflow aria-hidden="true" className="size-4 shrink-0 text-brand" />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-semibold text-primary [overflow-wrap:anywhere]">{workflow.name || workflow.id}</span>
                        <span className="block break-all font-mono text-[11px] text-muted">{workflow.id}</span>
                      </span>
                      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
                    </Link>
                  )
                })}
              </div>
            ) : workflowFailureCount > 0 ? (
              <p className="text-xs leading-5 text-muted">
                No matching reference was found in the Workflow definitions that loaded.
              </p>
            ) : workflowTotal === 0 ? (
              <p className="text-xs leading-5 text-muted">
                AgentOS returned no configured Workflows.
              </p>
            ) : (
              <p className="text-xs leading-5 text-muted">
                No Factory Workflow definition references this component.
              </p>
            )}
          </>
        )}
      </Section>}

      {!isAgent && teamDefinition && (
        <Section title="Factory definition">
          <div className="grid gap-2 sm:grid-cols-2">
            <Value label="Source" value={teamDefinition.source} />
            <Value label="Revision" value={teamDefinition.revision} />
          </div>
          <details className="rounded-lg border border-primary/10 bg-primaryAccent/55 p-3">
            <summary className="cursor-pointer text-sm font-medium text-primary">Team instructions</summary>
            <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 pt-3 font-sans text-xs leading-5 text-muted">
              {teamDefinition.instructions || 'No instructions provided.'}
            </pre>
          </details>
        </Section>
      )}

      {isAgent && agentDefinition && (
        <>
          <Section title="Factory definition">
            <div className="grid gap-2 sm:grid-cols-2">
              <Value label="Source" value={agentDefinition.source} />
              <Value label="Revision" value={agentDefinition.revision} />
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Value label="Inputs" value={agentDefinition.inputs} />
              <Value label="Expected outputs" value={agentDefinition.outputs} />
            </div>
          </Section>

          <Section title={`Skills · ${skills.length}`}>
            {skills.length > 0 ? (
              <div className="space-y-2">
                {skills.map((skill) => (
                  <details
                    key={skill.id}
                    className="group rounded-lg border border-primary/10 bg-accent p-3"
                  >
                    <summary className="cursor-pointer list-none">
                      <span className="block break-all font-mono text-xs text-primary">
                        {skill.id}
                      </span>
                      <span className="mt-1 block text-xs leading-5 text-muted">
                        {skill.description || 'No description provided.'}
                      </span>
                    </summary>
                    <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 pt-3 font-sans text-xs leading-5 text-muted">
                      {skill.instructions || 'No skill instructions provided.'}
                    </pre>
                  </details>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted">No skills are defined.</p>
            )}
          </Section>

          <details className="rounded-lg border border-primary/10 bg-accent p-3">
            <summary className="cursor-pointer text-xs font-medium text-primary">
              Agent instructions
            </summary>
            <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 pt-3 font-sans text-xs leading-5 text-muted">
              {agentDefinition.instructions || 'No instructions provided.'}
            </pre>
          </details>
        </>
      )}

      <Section title="AgentOS runtime">
        {runtime ? (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <Value label="Database" value={runtime.db_id} />
              <Value label="Model integration" value={runtime.model?.name} />
              {runtime.sessions?.session_table && <Value label="Session table" value={runtime.sessions.session_table} />}
              {typeof runtime.reasoning?.reasoning === 'boolean' && <Value label="Reasoning" value={settingState(runtime.reasoning.reasoning)} />}
              {typeof runtime.system_message?.markdown === 'boolean' && <Value label="Markdown output" value={settingState(runtime.system_message.markdown)} />}
              {typeof memberEvents === 'boolean' && <Value label="Stream Team member events" value={settingState(memberEvents)} />}
            </div>
            {instructions && (
              <details className="rounded-lg border border-primary/10 bg-primaryAccent/55 p-3">
                <summary className="cursor-pointer text-sm font-medium text-primary">Runtime instructions</summary>
                <p className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 text-muted [overflow-wrap:anywhere]">{instructions}</p>
              </details>
            )}
            {runtime.output_schema != null && <JsonDetails title="Output schema" value={runtime.output_schema} />}
            <details className="rounded-lg border border-primary/10 bg-primaryAccent/55 p-3">
              <summary className="cursor-pointer text-sm font-medium text-primary">
                Runtime tools · {tools.length}
              </summary>
              <p className="my-2 break-all text-[11px] text-muted">
                AgentOS /{kind === 'agent' ? 'agents' : 'teams'}/{encodeURIComponent(id)}
              </p>
              {tools.length > 0 ? (
                <div className="space-y-2">
                  {tools.map((tool, index) => {
                    const parameters = tool.parameters
                    return (
                      <div
                        key={`${tool.name || 'tool'}-${index}`}
                        className="rounded-lg border border-primary/10 bg-accent p-3"
                      >
                        <div className="break-all font-mono text-xs text-primary">
                          {tool.name || 'Unnamed tool'}
                        </div>
                        {tool.description && (
                          <p className="mt-1 text-xs leading-5 text-muted">
                            {tool.description}
                          </p>
                        )}
                        {parameters !== undefined ? (
                          <details className="mt-3 rounded-md border border-primary/10 p-2">
                            <summary className="cursor-pointer text-[10px] font-medium uppercase tracking-wide text-muted">
                              Parameter schema
                            </summary>
                            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 pt-2 font-mono text-[10px] leading-4 text-muted">
                              {JSON.stringify(parameters, null, 2)}
                            </pre>
                          </details>
                        ) : (
                          <p className="mt-2 text-[10px] text-muted">
                            AgentOS did not return a parameter schema.
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted">
                  AgentOS did not return any runtime tools.
                </p>
              )}
            </details>
            {isAgent && (
              <div className="grid gap-2 sm:grid-cols-2">
                <Value
                  label="Knowledge configuration"
                  value="Not returned by the AgentOS component details API"
                />
                <Value
                  label="Memory configuration"
                  value="Not returned by the AgentOS component details API"
                />
              </div>
            )}
            {!isAgent && teamRuntime?.members && (
              <Value
                label="Runtime members"
                value={teamRuntime.members
                  .map((member) => member.id)
                  .join(', ')}
              />
            )}
          </>
        ) : (
          <p className="text-xs leading-5 text-muted">
            {runtimeLoading ? 'Loading runtime details…' : 'Runtime details are unavailable.'}
          </p>
        )}
      </Section>

      {(definition || runtime) && (
        <Section title="Source responses">
          {definition && <JsonDetails title="Full Factory definition" value={definition} />}
          {runtime && <JsonDetails title="Full AgentOS runtime response" value={runtime} />}
        </Section>
      )}
    </div>
  )
}

export default ComponentDetails
