'use client'

import { useExtension } from '@/hooks/useExtension'
import { useCapabilities, useRunRestriction } from '@/hooks/useCapabilities'
import { useActiveProviderScope } from '@/hooks/useProviders'
import { useCallback, useContext, useEffect, useRef, useState, type ComponentProps } from 'react'
import {
  AlertCircle,
  Bot,
  Braces,
  ChevronDown,
  GitBranch,
  Layers,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  Users,
  Workflow as WorkflowIcon
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { parseAsString, useQueryStates } from 'nuqs'
import { useWorkflowExecution, WorkflowRunSelector, WorkflowRunContext, WorkflowTimeline, WorkflowNodeResult, WorkflowOutcome, WorkflowResultContext } from './WorkflowExecution'
import WorkflowGraph from './WorkflowGraph'
import WorkflowRunLauncher from './WorkflowRunLauncher'
import ComponentDetails from '@/components/factory/ComponentDetails'
import { getWorkflowsAPI } from '@/api/os'
import { legacyFactoryProvider } from '@/providers/legacyFactoryProvider'
import { manifestProvider } from '@/providers/manifestProvider'
import { nativeAgnoProvider } from '@/providers/nativeAgnoProvider'
import { readRevisionByPreference } from '@/providers/resolver'
import { getConnectionSourcePreferences, recordProviderDiagnostic } from '@/providers/store'
import { useStore } from '@/store'
import {
  WorkflowDefinition,
  WorkflowStepDefinition,
  WorkflowStepType,
  WorkflowSummary
} from '@/types/os'

const EMPTY_STEPS: WorkflowStepDefinition[] = []
type LauncherState = {
  endpoint: string
  workflowId: string
  dbId: string | null
  initialRun?: ComponentProps<typeof WorkflowRunLauncher>['initialRun']
}

const STEP_TYPE_LABELS: Record<WorkflowStepType, string> = {
  agent: 'Agent',
  team: 'Team',
  executor: 'Python function',
  condition: 'Condition',
  parallel: 'Parallel group',
  runtime_step: 'AgentOS step'
}

const stepTypeLabel = (type: string) =>
  Object.prototype.hasOwnProperty.call(STEP_TYPE_LABELS, type)
    ? STEP_TYPE_LABELS[type as WorkflowStepType]
    : `Unsupported step (${type || 'unknown'})`

const EXECUTOR_DESCRIPTIONS: Record<string, string> = {
  evidence_gate: 'Checks the work item and required evidence before planning.',
  is_ready: 'Selects the ready or blocked path using the evidence gate result.',
  apply_candidate_change:
    'Applies the proposed change in an isolated workspace.',
  verify_candidate: 'Runs the acceptance command and records its result.',
  candidate_passed:
    'Selects expert review or rework based on candidate verification.',
  blocked_result:
    'Stops the flow and reports the missing evidence or failed check.',
  pending_approval:
    'Stops before release and marks the change as awaiting human review.',
  require_observability:
    'Checks that the Observability team produced a successful result.',
  require_governance:
    'Checks that the Governance team produced a successful result.'
}

const StepIcon = ({ type }: { type: WorkflowStepType }) => {
  const className = 'size-4 shrink-0 text-muted'

  if (type === 'agent') return <Bot className={className} />
  if (type === 'team') return <Users className={className} />
  if (type === 'executor') return <Braces className={className} />
  if (type === 'condition') return <GitBranch className={className} />
  return <Layers className={className} />
}

const workflowCounts = (steps: WorkflowStepDefinition[]) => {
  let count = 0
  const agents = new Set<string>()
  const teams = new Set<string>()

  const visit = (items: WorkflowStepDefinition[]) => {
    for (const step of items) {
      count += 1
      if (step.type === 'agent' && step.ref) agents.add(step.ref)
      if (step.type === 'team' && step.ref) teams.add(step.ref)
      if (step.steps) visit(step.steps)
      if (step.else_steps) visit(step.else_steps)
    }
  }

  visit(steps)
  return { count, agents: agents.size, teams: teams.size }
}

type StepRelationship = {
  label: string
  step?: WorkflowStepDefinition
  path?: string
}

type StepRelationships = {
  previous: StepRelationship
  next: StepRelationship
  parallelSiblings: Array<{ step: WorkflowStepDefinition; path: string }>
}

const findStepRelationships = (
  steps: WorkflowStepDefinition[],
  targetPath: string
): StepRelationships | null => {
  const visit = (
    items: WorkflowStepDefinition[],
    prefix: string,
    sequenceName: string,
    previousAtStart: StepRelationship,
    nextAtEnd: StepRelationship,
    parallelGroup?: {
      step: WorkflowStepDefinition
      path: string
      next: StepRelationship
      siblings: WorkflowStepDefinition[]
    }
  ): StepRelationships | null => {
    for (let index = 0; index < items.length; index += 1) {
      const step = items[index]
      const path = `${prefix}.${index}`
      const previous = parallelGroup
        ? {
            label: `Starts with parallel group ${parallelGroup.step.name}`,
            step: parallelGroup.step,
            path: parallelGroup.path
          }
        : index > 0
          ? {
              label: `Previous step in ${sequenceName}`,
              step: items[index - 1],
              path: `${prefix}.${index - 1}`
            }
          : previousAtStart
      const next = parallelGroup
        ? parallelGroup.next
        : index < items.length - 1
          ? {
              label: `Next step in ${sequenceName}`,
              step: items[index + 1],
              path: `${prefix}.${index + 1}`
            }
          : nextAtEnd

      if (path === targetPath) {
        return {
          previous,
          next,
          parallelSiblings: parallelGroup
            ? parallelGroup.siblings.flatMap((sibling, siblingIndex) =>
                siblingIndex === index
                  ? []
                  : [{
                      step: sibling,
                      path: `${prefix}.${siblingIndex}`
                    }]
              )
            : []
        }
      }

      const nextAfterStep: StepRelationship = parallelGroup
        ? parallelGroup.next
        : index < items.length - 1
          ? {
              label: `Next step after ${step.name}`,
              step: items[index + 1],
              path: `${prefix}.${index + 1}`
            }
          : nextAtEnd

      if (step.type === 'condition') {
        const truePath = visit(
          step.steps || [],
          `${path}.then`,
          `${step.name} true branch`,
          { label: `True branch starts at ${step.name}`, step, path },
          nextAfterStep
        )
        if (truePath) return truePath

        const falsePath = visit(
          step.else_steps || [],
          `${path}.else`,
          `${step.name} false branch`,
          { label: `False branch starts at ${step.name}`, step, path },
          nextAfterStep
        )
        if (falsePath) return falsePath
      }

      if (step.type === 'parallel') {
        const nextAfterGroup = nextAfterStep.step
          ? {
              ...nextAfterStep,
              label: `After all ${step.name} members finish`
            }
          : { label: `Workflow end after ${step.name} members finish` }
        const parallelPath = visit(
          step.steps || [],
          `${path}.parallel`,
          `${step.name} parallel members`,
          { label: `Parallel group ${step.name} starts`, step, path },
          nextAfterGroup,
          {
            step,
            path,
            next: nextAfterGroup,
            siblings: step.steps || []
          }
        )
        if (parallelPath) return parallelPath
      }
    }

    return null
  }

  return visit(
    steps,
    'root',
    'workflow sequence',
    { label: 'Workflow start' },
    { label: 'End of workflow' }
  )
}

const StepCard = ({
  step,
  path,
  selected,
  onSelect
}: {
  step: WorkflowStepDefinition
  path: string
  selected: boolean
  onSelect: (step: WorkflowStepDefinition, path: string) => void
}) => {
  const { statuses, hasResults } = useContext(WorkflowResultContext)
  return (
  <button
    type="button"
    onClick={() => onSelect(step, path)}
    aria-pressed={selected}
    className={`flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring ${selected ? 'border-brand bg-accent' : 'border-primary/10 bg-background hover:border-brand/40 hover:bg-accent/70'}`}
  >
    <span className="mt-0.5 rounded-lg border border-primary/10 bg-primaryAccent p-2">
      <StepIcon type={step.type} />
    </span>
    <span className="min-w-0 flex-1 basis-20">
      <span className="block whitespace-normal break-words text-sm font-medium leading-5 text-primary [overflow-wrap:anywhere]">
        {step.name}
      </span>
      <span className="mt-1 block whitespace-normal text-xs leading-5 text-muted [overflow-wrap:anywhere]">
        {stepTypeLabel(step.type)}
        {step.ref ? ` · ${step.ref}` : ''}
      </span>
    </span>
    {hasResults && <WorkflowOutcome status={statuses[path] || 'No unique result'} />}
  </button>
  )
}

const WorkflowSteps = ({
  steps,
  prefix,
  selectedPath,
  onSelect,
  sequence = true
}: {
  steps: WorkflowStepDefinition[]
  prefix: string
  selectedPath: string
  onSelect: (step: WorkflowStepDefinition, path: string) => void
  sequence?: boolean
}) => (
  <div className="space-y-3">
    {steps.map((step, index) => {
      const path = `${prefix}.${index}`
      const nestedSteps = step.steps || []
      const alternateSteps = step.else_steps || []

      return (
        <div key={path} className="relative">
          <StepCard
            step={step}
            path={path}
            selected={selectedPath === path}
            onSelect={onSelect}
          />

          {step.type === 'condition' && (
            <div
              className="mt-3 grid min-w-0 gap-2"
              style={{
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 22rem), 1fr))'
              }}
            >
              <div className="min-w-0 rounded-xl border border-positive/20 bg-positive/5 p-2 sm:p-3">
                <div className="mb-3 text-[11px] font-medium uppercase tracking-wide text-positive">
                  Condition true
                </div>
                {nestedSteps.length > 0 ? (
                  <WorkflowSteps
                    steps={nestedSteps}
                    prefix={`${path}.then`}
                    selectedPath={selectedPath}
                    onSelect={onSelect}
                  />
                ) : (
                  <p className="text-xs text-muted">No steps in this branch.</p>
                )}
              </div>
              <div className="min-w-0 rounded-xl border border-primary/10 bg-primaryAccent/60 p-2 sm:p-3">
                <div className="mb-3 text-[11px] font-medium uppercase tracking-wide text-muted">
                  Condition false
                </div>
                {alternateSteps.length > 0 ? (
                  <WorkflowSteps
                    steps={alternateSteps}
                    prefix={`${path}.else`}
                    selectedPath={selectedPath}
                    onSelect={onSelect}
                  />
                ) : (
                  <p className="text-xs text-muted">No steps in this branch.</p>
                )}
              </div>
            </div>
          )}

          {step.type === 'parallel' && (
            <div className="mt-3 min-w-0 rounded-xl border border-primary/10 bg-primaryAccent/70 p-2 sm:p-3">
              <div className="mb-3 text-[11px] font-medium uppercase tracking-wide text-muted">
                Run in parallel
              </div>
              {nestedSteps.length > 0 ? (
                <WorkflowSteps
                  steps={nestedSteps}
                  prefix={`${path}.parallel`}
                  selectedPath={selectedPath}
                  onSelect={onSelect}
                  sequence={false}
                />
              ) : (
                <p className="text-xs text-muted">No parallel steps.</p>
              )}
            </div>
          )}

          {sequence && index < steps.length - 1 && (
            <div className="flex h-7 items-center pl-7 text-muted/60">
              <span className="h-5 border-l border-primary/15" />
              <ChevronDown className="-ml-[9px] size-4 bg-background" />
            </div>
          )}
        </div>
      )
    })}
  </div>
)

const StepRelationshipsPanel = ({
  relationships,
  onSelectStep
}: {
  relationships: StepRelationships
  onSelectStep: (step: WorkflowStepDefinition, path: string) => void
}) => {
  const relationControl = (title: string, relation: StepRelationship) => (
    <div className="rounded-lg border border-primary/10 bg-accent p-3">
      <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">
        {title}
      </div>
      {relation.step && relation.path ? (
        <button
          type="button"
          aria-label={`Open ${title.toLowerCase()}: ${relation.step.name}`}
          onClick={() => onSelectStep(relation.step!, relation.path!)}
          className="w-full min-w-0 text-left"
        >
          <span className="block text-[10px] leading-4 text-muted">
            {relation.label}
          </span>
          <span className="mt-1 block break-words text-xs font-medium text-primary">
            {relation.step.name}
          </span>
          <span className="mt-1 block break-all font-mono text-[10px] text-muted">
            {stepTypeLabel(relation.step.type)} · {relation.path}
          </span>
        </button>
      ) : (
        <p className="text-xs leading-5 text-muted">{relation.label}</p>
      )}
    </div>
  )

  return (
    <section aria-label="Step relationships" className="space-y-2">
      <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted">
        Step relationships
      </h3>
      {relationControl('Previous step', relationships.previous)}
      {relationControl('Next step', relationships.next)}
      {relationships.parallelSiblings.length > 0 && (
        <div className="rounded-lg border border-primary/10 bg-accent p-3">
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">
            Runs alongside
          </div>
          <div className="space-y-1">
            {relationships.parallelSiblings.map(({ step, path }) => (
              <button
                key={path}
                type="button"
                aria-label={`Open parallel step: ${step.name}`}
                onClick={() => onSelectStep(step, path)}
                className="w-full min-w-0 rounded-md px-1 py-1 text-left hover:bg-background"
              >
                <span className="block break-words text-xs text-primary">
                  {step.name}
                </span>
                <span className="mt-1 block break-all font-mono text-[10px] text-muted">
                  {stepTypeLabel(step.type)} · {path}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

const WorkflowExplorer = () => {
  const hasRevision = useExtension('revision')
  const hasWorkflows = useExtension('workflows')
  const caps = useCapabilities()
  const { scope } = useActiveProviderScope()
  const hasHistory = caps.allowed('sessions') && caps.status('sessions') !== 'notConfigured'
  const canReadGraph = caps.allowed('workflowDetail')
  const { selectedEndpoint, authToken, isEndpointActive, setActiveView } = useStore()
  const [{ factory_kind: workflowKindQuery, factory_id: workflowIdQuery }, setWorkflowQuery] = useQueryStates({
    factory_kind: parseAsString,
    factory_id: parseAsString,
    session_id: parseAsString,
    run_id: parseAsString
  })
  const [, setRunWorkspaceQuery] = useQueryStates({
    view: parseAsString,
    session_type: parseAsString,
    component_id: parseAsString,
    db_id: parseAsString,
    session_id: parseAsString,
    run_id: parseAsString
  }, { history: 'push' })
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([])
  const [loadedDefinition, setDefinition] = useState<WorkflowDefinition | null>(null)
  const [revision, setRevision] = useState('')
  const [revisionError, setRevisionError] = useState('')
  const [listLoading, setListLoading] = useState(true)
  const [definitionLoading, setDefinitionLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [definitionError, setDefinitionError] = useState('')
  const [definitionNotice, setDefinitionNotice] = useState('')
  const [selectedStep, setSelectedStep] =
    useState<WorkflowStepDefinition | null>(null)
  const [selectedPath, setSelectedPath] = useState('')
  const [selectedComponent, setSelectedComponent] = useState<{
    kind: 'agent' | 'team'
    id: string
    returnTo?: { kind: 'team'; id: string }
  } | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [definitionRetry, setDefinitionRetry] = useState(0)
  const [workflowView, setWorkflowView] = useState<'tree' | 'graph'>('graph')
  const [canvasExpanded, setCanvasExpanded] = useState(false)
  const [launcher, setLauncher] = useState<LauncherState | null>(null)
  const configWorkflows = useStore(state => state.connections.find(row => row.id === state.activeId)?.checks.config?.config?.workflows)
  const workflowMismatch = configWorkflows && !listLoading && !listError &&
    (configWorkflows.length !== workflows.length || configWorkflows.some(item => !workflows.some(w => w.id === item.id)))
  const requestedWorkflowId =
    workflowIdQuery && (!workflowKindQuery || workflowKindQuery === 'workflow')
      ? workflowIdQuery
      : null
  const selectedSummary = requestedWorkflowId
    ? workflows.find((workflow) => workflow.id === requestedWorkflowId)
    : workflows[0]
  const selectedWorkflowId = selectedSummary?.id || ''
  const restriction = useRunRestriction('workflow', selectedWorkflowId)
  const canLaunch = caps.allowed('workflowRun') && !restriction
  const definition = isEndpointActive && loadedDefinition?.id === selectedWorkflowId ? loadedDefinition : null
  const execution = useWorkflowExecution(selectedEndpoint, authToken, isEndpointActive && hasHistory, selectedWorkflowId, definition?.steps || EMPTY_STEPS, definition?.revision)
  const [isWideViewport, setIsWideViewport] = useState(false)
  const detailsPanelRef = useRef<HTMLElement>(null)
  const closeDetailsButtonRef = useRef<HTMLButtonElement>(null)
  const stepTriggerRef = useRef<HTMLElement | null>(null)
  const launcherTriggerRef = useRef<HTMLButtonElement>(null)
  const launcherOpen = Boolean(launcher && launcher.endpoint === selectedEndpoint && launcher.workflowId === selectedWorkflowId)

  useEffect(() => {
    if (window.matchMedia('(max-width: 639px)').matches) setWorkflowView('tree')
  }, [])

  useEffect(() => {
    setLauncher(null)
  }, [selectedWorkflowId, selectedEndpoint, authToken, isEndpointActive])

  const closeLauncher = () => {
    setLauncher(null)
    window.requestAnimationFrame(() => {
      const trigger = launcherTriggerRef.current
      if (trigger?.isConnected) trigger.focus()
      else document.getElementById('start-workflow-run')?.focus()
    })
  }

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)')
    const syncViewport = () => setIsWideViewport(mediaQuery.matches)

    syncViewport()
    mediaQuery.addEventListener('change', syncViewport)
    return () => mediaQuery.removeEventListener('change', syncViewport)
  }, [])

  const closeStepDetails = useCallback(() => {
    setDetailsOpen(false)
    window.requestAnimationFrame(() => stepTriggerRef.current?.focus())
  }, [])

  useEffect(() => {
    if (!detailsOpen || isWideViewport) return

    const panel = detailsPanelRef.current
    if (!panel) return

    closeDetailsButtonRef.current?.focus()

    const focusableSelector =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        closeStepDetails()
        return
      }

      if (event.key !== 'Tab') return

      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(focusableSelector)
      ).filter((element) => element.getClientRects().length > 0)
      if (focusable.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement

      if (!panel.contains(active)) {
        event.preventDefault()
        const target = event.shiftKey ? last : first
        target.focus()
      } else if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [closeStepDetails, detailsOpen, isWideViewport])

  useEffect(() => {
    const controller = new AbortController()
    setWorkflows([])
    setDefinition(null)
    setRevision('')
    setRevisionError('')
    setListError('')
    setListLoading(true)

    if (!isEndpointActive) {
      setListLoading(false)
      return () => controller.abort()
    }

    if (hasRevision && scope) {
      readRevisionByPreference(scope, controller.signal)
        .then(res => {
          if (controller.signal.aborted) return
          if (res.status === 'available' && res.data) setRevision(res.data.revision)
          else if (res.reasonCode !== 'disabled_by_user') setRevisionError(res.reason)
        })
        .catch(error => { if (!controller.signal.aborted) setRevisionError(error.message) })
    }
    getWorkflowsAPI(selectedEndpoint, authToken, controller.signal)
      .then(items => { if (!controller.signal.aborted) setWorkflows(items) })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setListError(
            error instanceof Error ? error.message : 'Unable to load workflows.'
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, hasRevision, scope, refreshKey])

  useEffect(() => {
    if (!listLoading && !listError && isEndpointActive && !requestedWorkflowId && selectedWorkflowId) {
      void setWorkflowQuery({ factory_kind: 'workflow', factory_id: selectedWorkflowId })
    }
  }, [listLoading, listError, isEndpointActive, requestedWorkflowId, selectedWorkflowId, setWorkflowQuery])

  useEffect(() => {
    setDefinition(null)
    setSelectedStep(null)
    setSelectedPath('')
    setSelectedComponent(null)
    setDetailsOpen(false)
    setDefinitionError('')
    setDefinitionNotice('')
    if (!selectedWorkflowId || !isEndpointActive || !scope) {
      setDefinitionLoading(false)
      return
    }

    const controller = new AbortController()
    setDefinitionLoading(true)
    const showDefinition = (workflow: WorkflowDefinition) => {
      setDefinition(workflow)
      setSelectedStep(workflow.steps[0] || null)
      setSelectedPath(workflow.steps.length > 0 ? 'root.0' : '')
    }

    const { signal } = controller
    const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
    const mode = prefs.workflowDefinitions
    const suppProvider =
      mode === 'legacy'
        ? legacyFactoryProvider
        : mode === 'manifest'
          ? manifestProvider
          : null

    let extended: WorkflowDefinition | undefined
    let native: WorkflowDefinition | undefined
    let failure = ''
    let extensionFailure = ''
    let shown: WorkflowDefinition | undefined
    const update = () => {
      if (signal.aborted) return
      if (native || extended) {
        const data = extended
          ? { ...extended, db_id: native?.db_id ?? extended.db_id }
          : native!
        if (shown !== (extended || native)) {
          shown = extended || native
          showDefinition(data)
        } else setDefinition(data)
        setDefinitionNotice([failure, extensionFailure].filter(Boolean).join(' '))
      } else if (failure && (!suppProvider || extensionFailure)) {
        setDefinitionError([failure, extensionFailure].filter(Boolean).join(' '))
      } else return
      setDefinitionLoading(false)
    }

    if (!canReadGraph) {
      failure = 'Native graph unavailable for this deployment.'
      update()
    } else {
      nativeAgnoProvider
        .read('workflowDetail', scope, { id: selectedWorkflowId }, signal)
        .then((res) => {
          if (signal.aborted) return
          recordProviderDiagnostic(scope.scopeKey, 'workflowDetail', res)
          if (res.status === 'available' && res.data) native = res.data
          else failure = res.reason
          update()
        })
        .catch((error: unknown) => {
          if (signal.aborted) return
          failure = error instanceof Error ? error.message : 'Runtime unavailable.'
          update()
        })
    }

    if (suppProvider) {
      suppProvider
        .read('workflowDetail', scope, { id: selectedWorkflowId }, signal)
        .then((res) => {
          if (signal.aborted) return
          recordProviderDiagnostic(scope.scopeKey, 'workflowDetail', res)
          if (res.status === 'available' && res.data) {
            extended = res.data
            if (res.matchStatus && res.matchStatus !== 'matched') {
              extensionFailure = `${res.providerLabel}: ${res.matchStatus}`
            }
          } else {
            extensionFailure = res.reason
          }
          update()
        })
        .catch((error: unknown) => {
          if (signal.aborted) return
          extensionFailure =
            error instanceof Error
              ? error.message
              : 'Extended definition unavailable.'
          update()
        })
    }

    return () => controller.abort()
  }, [scope, isEndpointActive, selectedWorkflowId, hasWorkflows, definitionRetry, canReadGraph])

  const handleSelectStep = (step: WorkflowStepDefinition, path: string) => {
    const activeElement = document.activeElement
    detailsPanelRef.current?.scrollTo(0, 0)
    if (
      activeElement instanceof HTMLElement &&
      !detailsPanelRef.current?.contains(activeElement)
    ) {
      stepTriggerRef.current = activeElement
    }
    setSelectedStep(step)
    setSelectedPath(path)
    setDetailsOpen(true)
    setSelectedComponent(
      (step.type === 'agent' || step.type === 'team') && step.ref
        ? { kind: step.type, id: step.ref }
        : null
    )
  }

  const openRunDetails = () => {
    if (!execution.sessionId || !execution.runId) return
    void setRunWorkspaceQuery({
      view: 'runs',
      session_type: 'workflow',
      component_id: selectedWorkflowId,
      db_id: execution.dbId,
      session_id: execution.sessionId,
      run_id: execution.runId
    }).then(() => setActiveView('runs'))
  }

  const managedRun = execution.run && execution.runId && execution.sessionId &&
    /^(paused|running|pending)$/i.test(execution.run.status || '')
    ? {
        runId: execution.runId,
        sessionId: execution.sessionId,
        status: execution.run.status,
        stepRequirements: execution.run.step_requirements
      }
    : undefined
  const requestedWorkflowNotFound = Boolean(
    requestedWorkflowId &&
      !listLoading &&
      !listError &&
      isEndpointActive &&
      !workflows.some((workflow) => workflow.id === requestedWorkflowId)
  )
  const counts = definition ? workflowCounts(definition.steps) : null
  const selectedRelationships =
    definition && selectedPath
      ? findStepRelationships(definition.steps, selectedPath)
      : null

  const branchItems = (
    label: string,
    steps: WorkflowStepDefinition[],
    prefix: string,
    branch: 'true' | 'false' | 'parallel'
  ) => (
    <section
      className={`rounded-lg border p-3 ${branch === 'true' ? 'border-positive/20 bg-positive/5' : branch === 'false' ? 'border-destructive/20 bg-destructive/5' : 'border-primary/10 bg-primaryAccent/60'}`}
    >
      <div
        className={`mb-2 text-[10px] font-medium uppercase tracking-wide ${branch === 'true' ? 'text-positive' : branch === 'false' ? 'text-destructive' : 'text-muted'}`}
      >
        {label}
      </div>
      {steps.length > 0 ? (
        <div className="space-y-2">
          {steps.map((step, index) => (
            <button
              key={`${prefix}.${index}`}
              type="button"
              onClick={() => handleSelectStep(step, `${prefix}.${index}`)}
              className="flex w-full min-w-0 items-start gap-2 rounded-lg border border-primary/10 bg-background p-2 text-left hover:border-primary/30"
            >
              <StepIcon type={step.type} />
              <span className="min-w-0">
                <span className="block whitespace-normal break-words text-xs text-primary [overflow-wrap:anywhere]">
                  {step.name}
                </span>
                <span className="mt-1 block whitespace-normal text-[10px] leading-4 text-muted [overflow-wrap:anywhere]">
                  {stepTypeLabel(step.type)}
                  {step.ref ? ` · ${step.ref}` : ''}
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted">No steps in this path.</p>
      )}
    </section>
  )

  return (
    <main className="m-1.5 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background">
      <header className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-primary/10 px-3 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <WorkflowIcon aria-hidden="true" className="size-5 text-brand" />
          <h1 className="!text-lg font-semibold text-primary">Workflows</h1>
        </div>
        <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs font-medium text-muted">
          Workflow
          <select
            className="min-w-0 max-w-full rounded-md border border-input bg-card px-3 py-2 text-sm text-primary"
            value={requestedWorkflowId ?? selectedWorkflowId}
            disabled={!isEndpointActive || listLoading || workflows.length === 0}
            onChange={(event) => {
              void setWorkflowQuery({
                factory_kind: 'workflow',
                factory_id: event.target.value,
                session_id: null,
                run_id: null
              }, { history: 'push' })
            }}
          >
            {requestedWorkflowNotFound && (
              <option value={requestedWorkflowId!} disabled>{requestedWorkflowId} · Not found</option>
            )}
            {!requestedWorkflowId && !selectedWorkflowId && <option value="">Select a workflow</option>}
            {workflows.map((workflow) => (
              <option key={workflow.id} value={workflow.id}>{workflow.name || workflow.id}</option>
            ))}
          </select>
        </label>
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          {revision && revision !== definition?.revision && (
            <span className="max-w-full break-all rounded-md bg-accent px-2 py-1 font-mono text-[11px] text-muted">
              Revision {revision}
            </span>
          )}
          {revisionError && <span className="text-xs text-muted">{revisionError}</span>}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRefreshKey((current) => current + 1)}
            disabled={listLoading || !isEndpointActive}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
            Refresh
          </Button>
        </div>
        {workflowMismatch && <p role="status" className="basis-full text-xs text-muted">The current /workflows list differs from the connection check. Showing the live list.</p>}
        {listLoading && <p role="status" className="basis-full text-xs text-muted">Loading workflows…</p>}
        {listError && <p role="alert" className="basis-full text-xs text-destructive">{listError}</p>}
      </header>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-accent/35 p-3 [scrollbar-gutter:stable] sm:p-5">
        {definitionLoading ? (
          <div className="flex h-full min-h-48 items-center justify-center gap-2 text-sm text-muted">
            <LoaderCircle className="size-4 animate-spin" />
            Loading workflow definition
          </div>
        ) : definitionError ? (
          <div className="mx-auto mt-12 flex max-w-lg items-start gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0">
              <p role="alert" className="break-words">{definitionError}</p>
              <button type="button" className="mt-2 font-medium underline" onClick={() => setDefinitionRetry((retry) => retry + 1)}>Retry definition</button>
            </div>
          </div>
        ) : !selectedWorkflowId ? (
          <div className="mx-auto flex h-full min-h-48 max-w-lg items-center justify-center text-sm text-muted">
            {requestedWorkflowNotFound ? (
              <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-destructive">
                <p className="font-medium">Workflow not found</p>
                <p className="mt-1 break-all font-mono text-xs">
                  {requestedWorkflowId}
                </p>
                <p className="mt-2 text-xs leading-5">
                  Choose a Workflow from the list or refresh the catalog to retry.
                </p>
              </div>
            ) : (
              <p>
                {!isEndpointActive
                  ? 'Connect to AgentOS to view its workflows.'
                  : !listLoading && !listError && workflows.length === 0
                    ? 'AgentOS has no registered workflows.'
                    : 'Select a workflow to inspect its steps.'}
              </p>
            )}
          </div>
        ) : definition ? (
          <div className="mx-auto w-full max-w-[100rem]">
            {definitionNotice && (
              <div className="mb-4 rounded-lg border border-primary/15 bg-accent px-3 py-2 text-xs leading-5 text-muted">
                {definitionNotice} <button className="underline" onClick={() => setDefinitionRetry(n => n+1)}>Retry details</button>
              </div>
            )}
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0 flex-1 basis-64">
                <h2 className="break-words text-[clamp(1.6rem,3vw,2.6rem)] font-semibold leading-tight tracking-tight text-primary [overflow-wrap:anywhere]">
                  {definition.name || selectedSummary?.name || definition.id}
                </h2>
                {definition.description && (
                  <p className="mt-2 max-w-3xl text-sm leading-6 text-muted">{definition.description}</p>
                )}
                {counts && (
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
                    <span>ID {definition.id}</span>
                    <span>{counts.count} {counts.count === 1 ? 'step' : 'steps'}</span>
                    <span>{counts.agents} {counts.agents === 1 ? 'agent' : 'agents'}</span>
                    <span>{counts.teams} {counts.teams === 1 ? 'team' : 'teams'}</span>
                    {definition.revision ? (
                      <span>Revision {definition.revision}</span>
                    ) : (
                      <span>
                        Source {definition.source || 'AgentOS runtime'}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {caps.visible('workflowRun') && <Button
                  id="start-workflow-run"
                  type="button"
                  size="sm"
                  aria-expanded={launcherOpen && !launcher?.initialRun}
                  aria-controls={launcherOpen ? 'workflow-run-launcher' : undefined}
                  disabled={!isEndpointActive || launcherOpen || !canLaunch}
                  onClick={event => {
                    launcherTriggerRef.current = event.currentTarget
                    setLauncher({
                      endpoint: selectedEndpoint,
                      workflowId: definition.id,
                      dbId: definition.db_id ?? selectedSummary?.db_id ?? null
                    })
                  }}
                >
                  <Play aria-hidden="true" className="size-3.5" />
                  Run workflow
                </Button>}
                {!canLaunch && <p className="text-xs text-muted">{restriction || caps.reason('workflowRun')}</p>}
                {managedRun && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-expanded={launcherOpen && Boolean(launcher?.initialRun)}
                    aria-controls={launcherOpen ? 'workflow-run-launcher' : undefined}
                    disabled={!isEndpointActive || launcherOpen}
                    onClick={event => {
                      launcherTriggerRef.current = event.currentTarget
                      setLauncher({
                        endpoint: selectedEndpoint,
                        workflowId: definition.id,
                        dbId: execution.dbId,
                        initialRun: managedRun
                      })
                    }}
                  >
                    Manage selected run
                  </Button>
                )}
              </div>
            </div>
            {launcher && launcherOpen && (
              <WorkflowRunLauncher
                workflowId={definition.id}
                workflowName={definition.name || selectedSummary?.name || definition.id}
                endpoint={selectedEndpoint}
                authToken={authToken}
                initialRun={launcher.initialRun}
                onClose={closeLauncher}
                onRunIdentified={({ sessionId, runId }) => {
                  if (hasHistory) execution.inspectLaunchedRun(sessionId, runId, launcher.dbId)
                }}
                onViewGraph={({ sessionId, runId }) => {
                  if (hasHistory) execution.inspectLaunchedRun(sessionId, runId, launcher.dbId)
                  setWorkflowView('graph')
                  setLauncher(null)
                  requestAnimationFrame(() => {
                    const canvas = document.getElementById('workflow-canvas-heading')
                    canvas?.focus()
                    canvas?.scrollIntoView({ block: 'nearest' })
                  })
                }}
              />
            )}
            {hasHistory ? <WorkflowRunSelector execution={execution} /> :
              <p className="my-3 text-sm text-muted">{caps.reason('sessions')}</p>}
            {hasHistory && !caps.allowed('history') && <p>{caps.reason('history')}</p>}
            {hasHistory && !caps.allowed('runDetail') && <p>{caps.reason('runDetail')}</p>}
            <div className={`grid min-w-0 items-start gap-4 ${canvasExpanded ? 'grid-cols-1' : 'lg:grid-cols-[minmax(0,1fr)_clamp(14rem,26%,19rem)]'}`}>
              <div className="min-w-0">
                <section className="overflow-hidden rounded-xl border border-primary/10 bg-card">
                  <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <h3 id="workflow-canvas-heading" tabIndex={-1} className="text-sm font-semibold text-primary">Workflow canvas</h3>
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        role="group"
                        aria-label="Workflow view"
                        className="flex items-center gap-0.5 rounded-lg bg-primaryAccent p-1"
                      >
                        {(['graph', 'tree'] as const).map(view => (
                          <button
                            key={view}
                            type="button"
                            aria-pressed={workflowView === view}
                            onClick={() => setWorkflowView(view)}
                            className={`rounded-md px-3 py-1.5 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring ${workflowView === view ? 'bg-card text-primary shadow-sm' : 'text-muted hover:bg-card/60'}`}
                          >
                            {view === 'graph' ? 'Graph' : 'Step list'}
                          </button>
                        ))}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setCanvasExpanded((expanded) => !expanded)}
                        aria-label={canvasExpanded ? 'Restore node inspector' : 'Expand workflow canvas'}
                        title={canvasExpanded ? 'Restore node inspector' : 'Expand workflow canvas'}
                        className="hidden h-8 gap-1.5 lg:inline-flex"
                      >
                        {canvasExpanded ? <Minimize2 aria-hidden="true" className="size-3.5" /> : <Maximize2 aria-hidden="true" className="size-3.5" />}
                        {canvasExpanded ? 'Show inspector' : 'Expand canvas'}
                      </Button>
                    </div>
                  </header>
                  <WorkflowResultContext.Provider value={{ statuses: execution.statuses, hasResults: Boolean(execution.run) }}>
                    {definition.steps.length === 0 ? (
                      <p className="border-t border-primary/10 p-4 text-sm text-muted">
                        AgentOS returned no displayable steps. You can still run this workflow.
                      </p>
                    ) : workflowView === 'graph' ? (
                      <WorkflowGraph
                        key={definition.id}
                        steps={definition.steps}
                        workflowName={definition.name || selectedSummary?.name || definition.id}
                        selectedPath={selectedPath}
                        onSelect={handleSelectStep}
                      />
                    ) : (
                      <div className="border-t border-primary/10 p-4">
                        <WorkflowSteps
                          steps={definition.steps}
                          prefix="root"
                          selectedPath={selectedPath}
                          onSelect={handleSelectStep}
                        />
                      </div>
                    )}
                  </WorkflowResultContext.Provider>
                  {hasHistory && <WorkflowRunContext execution={execution} stepCount={counts?.count ?? 0} onOpenRun={openRunDetails} />}
                </section>
                <WorkflowTimeline execution={execution} selectedPath={selectedPath} onSelect={handleSelectStep} />
                <details className="mt-5 rounded-xl border border-primary/10 bg-accent p-4">
                  <summary className="cursor-pointer text-xs font-medium text-primary">
                    Full workflow definition
                  </summary>
                  <pre className="mt-3 max-h-[32rem] overflow-auto border-t border-primary/10 pt-3 font-mono text-[11px] leading-5 text-muted">
                    {JSON.stringify(definition, null, 2)}
                  </pre>
                </details>
              </div>

              {detailsOpen && (
                <button
                  type="button"
                  aria-label="Close step details"
                  onClick={closeStepDetails}
                  className="fixed inset-0 z-40 bg-background/65 lg:hidden"
                />
              )}
              <aside
                ref={detailsPanelRef}
                role={detailsOpen && !isWideViewport ? 'dialog' : undefined}
                aria-modal={detailsOpen && !isWideViewport ? true : undefined}
                aria-labelledby="workflow-step-details-title"
                tabIndex={detailsOpen && !isWideViewport ? -1 : undefined}
                className={`${detailsOpen ? 'fixed inset-y-3 right-3 z-50 w-[min(94vw,30rem)] shadow-2xl' : 'hidden'} ${canvasExpanded ? 'lg:hidden' : 'lg:block'} min-h-0 min-w-0 overflow-y-auto overscroll-contain rounded-xl border border-primary/10 border-t-[3px] border-t-brand bg-card p-4 sm:p-5 lg:sticky lg:top-0 lg:z-auto lg:max-h-[calc(100dvh-6rem)] lg:w-auto lg:shadow-none`}
              >
                <div className="mb-5 flex items-center justify-between gap-3">
                  <div
                    id="workflow-step-details-title"
                    className="text-[11px] font-medium uppercase tracking-wide text-muted"
                  >
                    Node inspector
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={closeStepDetails}
                    ref={closeDetailsButtonRef}
                    data-inspector-close
                    className="h-8 border-primary/15 text-xs text-muted lg:hidden"
                  >
                    Close
                  </Button>
                </div>
                {selectedStep && <div className="mb-4 min-w-0 text-xs leading-5 text-muted">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="grid size-9 shrink-0 place-items-center rounded-md border border-brand/20 bg-accent"><StepIcon type={selectedStep.type} /></span>
                    <h3 className="min-w-0 break-words text-lg font-semibold leading-tight tracking-tight text-primary [overflow-wrap:anywhere]">{selectedStep.name}</h3>
                  </div>
                  {execution.run && <div className="mt-2"><WorkflowOutcome status={execution.statuses[selectedPath] || 'No unique result'} /></div>}
                  <dl className="mt-3 grid gap-1.5 border-t border-primary/10 pt-3">
                    <div className="flex justify-between gap-3"><dt>Type</dt><dd className="text-right font-medium text-primary">{stepTypeLabel(selectedStep.type)}</dd></div>
                    <div className="flex justify-between gap-3"><dt>Path</dt><dd className="break-all text-right font-mono text-primary">{selectedPath}</dd></div>
                    {selectedStep.ref && <div className="flex justify-between gap-3"><dt>Reference</dt><dd className="break-all text-right text-primary">{selectedStep.ref}</dd></div>}
                  </dl>
                </div>}
                {selectedStep && <WorkflowNodeResult execution={execution} selectedPath={selectedPath} />}
                {selectedStep && selectedRelationships && (
                  <StepRelationshipsPanel
                    relationships={selectedRelationships}
                    onSelectStep={handleSelectStep}
                  />
                )}
                {selectedComponent ? (
                  <ComponentDetails
                    key={`${selectedComponent.kind}:${selectedComponent.id}`}
                    kind={selectedComponent.kind}
                    id={selectedComponent.id}
                    onSelectAgent={(agentId) =>
                      setSelectedComponent((current) => ({
                        kind: 'agent',
                        id: agentId,
                        returnTo:
                          current?.kind === 'team'
                            ? { kind: 'team', id: current.id }
                            : current?.returnTo
                      }))
                    }
                    onBack={
                      selectedComponent.returnTo
                        ? () =>
                            setSelectedComponent(selectedComponent.returnTo || null)
                        : undefined
                    }
                    backLabel={
                      selectedComponent.returnTo
                        ? `Back to ${selectedComponent.returnTo.id}`
                        : undefined
                    }
                  />
                ) : selectedStep && definition ? (
                  <div className="space-y-5">
                    {selectedStep.type === 'executor' && selectedStep.ref && (
                      <p className="text-xs leading-5 text-muted">
                        {EXECUTOR_DESCRIPTIONS[selectedStep.ref] ||
                          'A Python function registered by the AgentOS application.'}
                      </p>
                    )}
                    {selectedStep.type === 'condition' && (
                      <div className="space-y-2 text-xs leading-5 text-muted">
                        {selectedStep.ref &&
                          EXECUTOR_DESCRIPTIONS[selectedStep.ref] && (
                            <p>{EXECUTOR_DESCRIPTIONS[selectedStep.ref]}</p>
                          )}
                      </div>
                    )}
                    {selectedStep.type === 'parallel' && (
                      <>
                        <p className="text-xs leading-5 text-muted">
                          {selectedStep.steps?.length || 0} steps run concurrently.
                        </p>
                        {branchItems(
                          'Run in parallel',
                          selectedStep.steps || [],
                          `${selectedPath}.parallel`,
                          'parallel'
                        )}
                      </>
                    )}
                    {selectedStep.type === 'condition' && (
                      <div className="space-y-3">
                        {branchItems(
                          'Condition true',
                          selectedStep.steps || [],
                          `${selectedPath}.then`,
                          'true'
                        )}
                        {branchItems(
                          'Condition false',
                          selectedStep.else_steps || [],
                          `${selectedPath}.else`,
                          'false'
                        )}
                      </div>
                    )}
                    <div className="border-t border-primary/10 pt-4">
                      <div className="text-[10px] font-medium uppercase tracking-wide text-muted">
                        Workflow definition
                      </div>
                      <div className="mt-2 text-xs text-primary">
                        {definition.name || definition.id}
                      </div>
                      {definition.revision && <div className="mt-1 font-mono text-[11px] text-muted">{definition.revision}</div>}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs leading-5 text-muted">
                    Select a step to see its type, reference, and configuration
                    details.
                  </p>
                )}
              </aside>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  )
}

export default WorkflowExplorer
