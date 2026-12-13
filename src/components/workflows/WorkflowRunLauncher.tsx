'use client'

import { useExtension } from '@/hooks/useExtension'
import { useCapabilities, useRunRestriction } from '@/hooks/useCapabilities'
import { useActiveProviderScope, useSourcePreferences } from '@/hooks/useProviders'
import { recordRunResult } from '@/control/transport'
import { cursorPrefix, useStore } from '@/store'
import { FormEvent, useEffect, useRef, useState } from 'react'
import { AlertCircle, LoaderCircle, Play, Workflow as WorkflowIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  cancelWorkflowRunAPI,
  continueWorkflowRunAPI,
  createWorkflowRunAPI,
  resumeWorkflowRunAPI
} from '@/api/os'
import { readWorkItemsByPreference } from '@/providers/resolver'
import type { WorkItemSummary } from '@/providers/types'

type WorkflowRunLauncherProps = {
  workflowId: string
  workflowName: string
  endpoint: string
  authToken?: string
  initialRun?: { runId: string; sessionId: string; status?: string; stepRequirements?: unknown }
  onClose: () => void
  onRunIdentified: (run: { runId: string; sessionId: string }) => void
  onViewGraph: (run: { runId: string; sessionId: string }) => void
}

type RunReceipt = {
  runId: string
  sessionId: string
  status: string
  events: string[]
  lastEventIndex: number
}

type RunContext = {
  runId: string
  sessionId: string
  lastEventIndex: number
}

type RunPhase =
  | 'idle'
  | 'submitting'
  | 'streaming'
  | 'continuing'
  | 'resuming'
  | 'cancelling'
  | 'finished'
  | 'rejected'
  | 'uncertain'

const EMPTY_RECEIPT: RunReceipt = {
  runId: '',
  sessionId: '',
  status: '',
  events: [],
  lastEventIndex: -1
}

const initialRunPhase = (status?: string): RunPhase =>
  status && /running|pending|paused|completed|error|failed|cancelled|canceled/i.test(status)
    ? 'finished'
    : 'uncertain'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const stringField = (value: unknown, key: string) =>
  isRecord(value) && typeof value[key] === 'string' ? value[key] as string : ''

const integerField = (value: unknown, key: string) =>
  isRecord(value) && Number.isSafeInteger(value[key]) ? value[key] as number : undefined

const eventCursorKey = (endpoint: string, workflowId: string, sessionId: string, runId: string) =>
  `agno:workflow-event-index:${[cursorPrefix(), endpoint, workflowId, sessionId, runId].map(encodeURIComponent).join(':')}`

const eventStatus = (eventName: string) => {
  if (/error|failed/i.test(eventName)) return 'ERROR'
  if (/cancelled|canceled/i.test(eventName)) return 'CANCELLED'
  if (/paused/i.test(eventName)) return 'PAUSED'
  if (/completed|finished/i.test(eventName)) return 'COMPLETED'
  if (/started|running|continued/i.test(eventName)) return 'RUNNING'
  return ''
}

const workflowLifecycleEvents = new Set([
  'WorkflowStarted',
  'WorkflowCompleted',
  'WorkflowPaused',
  'WorkflowCancelled',
  'WorkflowError'
])

const readResponseError = async (response: Response) => {
  const body = await response.text()
  if (!body) return `AgentOS returned HTTP ${response.status}.`
  try {
    const payload = JSON.parse(body) as unknown
    return (
      stringField(payload, 'detail') ||
      stringField(payload, 'message') ||
      `AgentOS returned HTTP ${response.status}.`
    )
  } catch {
    return body.slice(0, 800)
  }
}

const WorkflowRunLauncher = ({
  workflowId,
  workflowName,
  endpoint,
  authToken,
  initialRun,
  onClose,
  onRunIdentified,
  onViewGraph
}: WorkflowRunLauncherProps) => {
  const hasWorkItems = useExtension('work-items')
  const { scope, binding } = useActiveProviderScope()
  const prefs = useSourcePreferences()
  const sendExecutionHeaders =
    prefs?.workItems === 'legacy' || Boolean(binding?.sendWorkItemHeaders)
  const restriction = useRunRestriction('workflow', workflowId)
  const canSubmit = useCapabilities().allowed('workflowRun') && !restriction
  const scopeSignal = useStore(state => state.scope)
  const submission = useRef<AbortSignal | null>(null)
  const stepFailed = useRef(false)
  const [message, setMessage] = useState('')
  const [workItems, setWorkItems] = useState<WorkItemSummary[]>([])
  const [workItemsSourceLabel, setWorkItemsSourceLabel] = useState('')
  const [workItemsLoading, setWorkItemsLoading] = useState(true)
  const [workItemsError, setWorkItemsError] = useState('')
  const [workItemsRequest, setWorkItemsRequest] = useState(0)
  const [selectedWorkItemId, setSelectedWorkItemId] = useState('')
  const [selectedScenarioId, setSelectedScenarioId] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [userId, setUserId] = useState('')
  const [version, setVersion] = useState('')
  const [factoryInput, setFactoryInput] = useState('')
  const [background, setBackground] = useState(false)
  const [stepRequirements, setStepRequirements] = useState(() =>
    Array.isArray(initialRun?.stepRequirements)
      ? JSON.stringify(initialRun.stepRequirements, null, 2)
      : '[]'
  )
  const [stream, setStream] = useState(true)
  const [phase, setPhase] = useState<RunPhase>(
    initialRun ? initialRunPhase(initialRun.status) : 'idle'
  )
  const [receipt, setReceipt] = useState<RunReceipt>(() =>
    initialRun
      ? {
          ...EMPTY_RECEIPT,
          runId: initialRun.runId,
          sessionId: initialRun.sessionId,
          status: initialRun.status || 'Saved run',
          events: [],
          lastEventIndex: -1
        }
      : EMPTY_RECEIPT
  )
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const submitLock = useRef(Boolean(initialRun))
  const runContextRef = useRef<RunContext>({
    runId: initialRun?.runId || '',
    sessionId: initialRun?.sessionId || '',
    lastEventIndex: -1
  })
  const operationLock = useRef(false)
  const cancelLock = useRef(false)
  const connectionRef = useRef<AbortController | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const announcedReceipts = useRef(new Set<string>())
  const operationSequence = useRef(0)
  const busy =
    phase === 'submitting' ||
    phase === 'streaming' ||
    phase === 'continuing' ||
    phase === 'resuming' ||
    phase === 'cancelling'
  const formEditable = phase === 'idle' || phase === 'rejected'
  const selectedWorkItem = workItems.find((item) => item.id === selectedWorkItemId)
  const selectedScenario = selectedWorkItem?.scenarios.find(
    (scenario) => scenario.id === selectedScenarioId
  )
  const requestMessage = [
    message.trim(),
    selectedWorkItem && [
      'Selected local work item:',
      `work_id: ${selectedWorkItem.id}`,
      `title: ${selectedWorkItem.title}`,
      `problem: ${selectedWorkItem.problem}`,
      ...(selectedWorkItem.acceptance_criteria.length
        ? ['acceptance criteria:', ...selectedWorkItem.acceptance_criteria.map((criterion) => `- ${criterion}`)]
        : [])
    ].join('\n'),
    selectedScenario && [
      `Selected scenario: ${selectedScenario.id}`,
      selectedScenario.recommendation && `recommendation: ${selectedScenario.recommendation}`,
      selectedScenario.reason && `scenario context: ${selectedScenario.reason}`
    ].filter(Boolean).join('\n')
  ].filter(Boolean).join('\n\n')
  const canResume =
    Boolean(receipt.runId && receipt.sessionId) &&
    (phase === 'uncertain'
      ? !/paused|completed|cancelled|canceled|error|failed/i.test(receipt.status)
      : phase === 'finished' && /running|pending/i.test(receipt.status))

  useEffect(() => {
    const controller = new AbortController()
    connectionRef.current = controller
    headingRef.current?.focus()
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!hasWorkItems || initialRun?.runId || !scope) {
      setWorkItemsLoading(false)
      return
    }
    const controller = new AbortController()
    setWorkItemsLoading(true)
    setWorkItemsError('')
    setWorkItems([])
    setSelectedWorkItemId('')
    setSelectedScenarioId('')
    readWorkItemsByPreference(scope, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (result.status !== 'available' || !result.data) {
          setWorkItems([])
          setWorkItemsSourceLabel(result.providerLabel)
          setWorkItemsError(result.reason || 'Could not load work items.')
          return
        }
        const catalog = result.data
        if (!Array.isArray(catalog?.work_items) || catalog.work_items.some(item => !item?.id || !Array.isArray(item.scenarios))) {
          throw Error('Invalid work items response.')
        }
        setWorkItems(catalog.work_items)
        setWorkItemsSourceLabel(result.providerLabel)
      })
      .catch((loadError) => {
        if (!controller.signal.aborted) {
          setWorkItems([])
          setWorkItemsError(
            loadError instanceof Error ? loadError.message : 'Could not load local work items.'
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setWorkItemsLoading(false)
      })
    return () => controller.abort()
  }, [scope, initialRun?.runId, hasWorkItems, workItemsRequest])

  useEffect(() => {
    if (!receipt.runId || !receipt.sessionId) return
    // A streaming receipt identifies the run before AgentOS persists it.
    // Keep showing the live receipt, then refresh history once per operation.
    if (phase !== 'finished' && phase !== 'uncertain') return
    const isExistingRun = initialRun?.runId === receipt.runId && initialRun?.sessionId === receipt.sessionId
    if (isExistingRun && operationSequence.current === 0) return
    const key = `${receipt.sessionId}:${receipt.runId}:${operationSequence.current}`
    if (announcedReceipts.current.has(key)) return
    announcedReceipts.current.add(key)
    onRunIdentified({ runId: receipt.runId, sessionId: receipt.sessionId })
  }, [
    phase,
    receipt.runId,
    receipt.sessionId,
    initialRun?.runId,
    initialRun?.sessionId,
    onRunIdentified
  ])

  useEffect(() => {
    const { runId, sessionId } = runContextRef.current
    if (!runId || !sessionId) return
    try {
      const stored = window.sessionStorage.getItem(eventCursorKey(endpoint, workflowId, sessionId, runId))
      const restoredIndex = stored === null ? undefined : Number(stored)
      if (
        restoredIndex !== undefined &&
        Number.isSafeInteger(restoredIndex) &&
        restoredIndex > runContextRef.current.lastEventIndex
      ) {
        runContextRef.current.lastEventIndex = restoredIndex
        setReceipt((current) => ({ ...current, lastEventIndex: restoredIndex }))
      }
    } catch {
      // Keep reconnect available when session storage is blocked.
    }
  }, [endpoint, workflowId, initialRun?.runId, initialRun?.sessionId])

  const applyRunPayload = (
    payload: unknown,
    eventName = '',
    authoritativeRunResponse = false
  ) => {
    if (scopeSignal.signal.aborted || connectionRef.current?.signal.aborted) return
    const outer = isRecord(payload) ? payload : {}
    const data = isRecord(outer.data) ? outer.data : outer
    const run = isRecord(data.run) ? data.run : data
    const nextRunId = stringField(run, 'run_id') || stringField(run, 'runId')
    const nextSessionId = stringField(run, 'session_id') || stringField(run, 'sessionId')
    const nextStatus = stringField(run, 'status') || eventStatus(eventName)
    const eventLabel = eventName || 'message'
    const eventIndex = integerField(data, 'event_index') ?? integerField(outer, 'event_index')
    const previousContext = runContextRef.current
    const responseWorkflowId = stringField(run, 'workflow_id')
    const matchesRun = (!responseWorkflowId || responseWorkflowId === workflowId) &&
      (!nextRunId || !previousContext.runId || nextRunId === previousContext.runId) &&
      (!nextSessionId || !previousContext.sessionId || nextSessionId === previousContext.sessionId)
    const isRootRunEvent = matchesRun && (
      authoritativeRunResponse ||
      workflowLifecycleEvents.has(eventName)
    )
    if (submission.current) {
      if (/(Error|Failed)$/.test(eventName)) stepFailed.current = true
      if (isRootRunEvent && (eventName === 'WorkflowCompleted' || eventName === 'WorkflowError')) {
        recordRunResult(submission.current, 'workflowRun', !stepFailed.current)
        submission.current = null
      }
    }
    const runContext: RunContext = {
      runId:
        previousContext.runId ||
        (isRootRunEvent ? nextRunId : '') ||
        '',
      sessionId:
        previousContext.sessionId || (isRootRunEvent ? nextSessionId : '') || sessionId.trim(),
      lastEventIndex:
        eventIndex === undefined
          ? previousContext.lastEventIndex
          : Math.max(previousContext.lastEventIndex, eventIndex)
    }
    runContextRef.current = runContext

    if (runContext.runId && runContext.sessionId && runContext.lastEventIndex >= 0) {
      try {
        window.sessionStorage.setItem(
          eventCursorKey(endpoint, workflowId, runContext.sessionId, runContext.runId),
          String(runContext.lastEventIndex)
        )
      } catch {
        // The in-memory cursor still supports resume until this page closes.
      }
    }

    setReceipt((current) => ({
      runId: runContext.runId || current.runId,
      sessionId: runContext.sessionId || current.sessionId,
      status: isRootRunEvent ? nextStatus || current.status : current.status,
      events: [...current.events, eventLabel].slice(-8),
      lastEventIndex: runContext.lastEventIndex
    }))

    const errorMessage = stringField(data, 'error')
    if (errorMessage) setError(errorMessage)
  }

  const readEventStream = async (response: Response) => {
    if (!response.body) throw new Error('AgentOS returned an empty event stream.')
    setPhase('streaming')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const dispatchFrame = (frame: string) => {
      let eventName = 'message'
      const dataLines: string[] = []
      frame.split(/\r?\n/).forEach((line) => {
        if (line.startsWith('event:')) eventName = line.slice(6).trim() || 'message'
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
      })
      const dataText = dataLines.join('\n')
      if (!dataText || dataText === '[DONE]') return
      try {
        applyRunPayload(JSON.parse(dataText) as unknown, eventName)
      } catch {
        applyRunPayload({ content: dataText }, eventName)
      }
    }

    while (true) {
      const { value, done } = await reader.read()
      if (scopeSignal.signal.aborted || connectionRef.current?.signal.aborted) return
      buffer += decoder.decode(value, { stream: !done })
      let separator = /\r?\n\r?\n/.exec(buffer)
      while (separator) {
        dispatchFrame(buffer.slice(0, separator.index))
        buffer = buffer.slice(separator.index + separator[0].length)
        separator = /\r?\n\r?\n/.exec(buffer)
      }
      if (done) break
    }
    if (buffer.trim()) dispatchFrame(buffer)
    setReceipt((current) => ({
      ...current,
      status: current.status || 'Stream ended; verify final status in Runs'
    }))
    setPhase('finished')
  }

  const applyResponseBody = async (response: Response, authoritativeRunResponse = false) => {
    const body = await response.text()
    if (body) {
      try {
        applyRunPayload(JSON.parse(body) as unknown, '', authoritativeRunResponse)
      } catch {
        setReceipt((current) => ({
          ...current,
          status: 'Response received; verify the run in Runs'
        }))
      }
    } else {
      setReceipt((current) => ({
        ...current,
        status: 'Response received; verify the run in Runs'
      }))
    }
  }

  const applyOperationResponse = async (response: Response) => {
    if (!response.ok) {
      const responseError = await readResponseError(response)
      setError(responseError)
      if (response.status >= 500 || response.status === 408) {
        setPhase('uncertain')
        setReceipt((current) => ({ ...current, status: 'Outcome unconfirmed' }))
      } else {
        setPhase('finished')
      }
      return
    }

    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      await readEventStream(response)
    } else {
      await applyResponseBody(response, true)
      setPhase('finished')
    }
  }

  const handleContinue = async () => {
    if (
      busy ||
      operationLock.current ||
      !/paused/i.test(receipt.status) ||
      !receipt.runId ||
      !receipt.sessionId
    ) return
    setError('')
    setFormError('')

    let parsedRequirements: unknown
    try {
      parsedRequirements = JSON.parse(stepRequirements || '[]')
      if (!Array.isArray(parsedRequirements) || !parsedRequirements.every(isRecord)) {
        throw new Error('Step requirements must be a JSON array of objects.')
      }
    } catch (parseError) {
      setFormError(
        parseError instanceof Error
          ? parseError.message
          : 'Step requirements must be valid JSON.'
      )
      return
    }

    operationLock.current = true
    operationSequence.current += 1
    setPhase('continuing')
    try {
      const response = await continueWorkflowRunAPI(
        endpoint,
        workflowId,
        receipt.runId,
        {
          stepRequirements: JSON.stringify(parsedRequirements),
          sessionId: receipt.sessionId,
          userId: userId.trim() || undefined,
          stream,
          background,
          factoryInput: factoryInput.trim() || undefined
        },
        authToken,
        connectionRef.current?.signal
      )
      await applyOperationResponse(response)
    } catch (continueError) {
      setPhase('uncertain')
      setReceipt((current) => ({ ...current, status: 'Outcome unconfirmed' }))
      setError(
        continueError instanceof Error
          ? `${continueError.message} Check Runs before continuing again.`
          : 'The connection ended during continue. Check Runs before continuing again.'
      )
    } finally {
      operationLock.current = false
    }
  }

  const handleResume = async () => {
    if (busy || operationLock.current || !receipt.runId || !receipt.sessionId) return
    setError('')
    operationLock.current = true
    operationSequence.current += 1
    setPhase('resuming')
    try {
      const response = await resumeWorkflowRunAPI(
        endpoint,
        workflowId,
        receipt.runId,
        {
          sessionId: receipt.sessionId,
          lastEventIndex:
            runContextRef.current.lastEventIndex >= 0
              ? runContextRef.current.lastEventIndex
              : undefined
        },
        authToken,
        connectionRef.current?.signal
      )
      await applyOperationResponse(response)
    } catch (resumeError) {
      setPhase('uncertain')
      setReceipt((current) => ({ ...current, status: 'Outcome unconfirmed' }))
      setError(
        resumeError instanceof Error
          ? `${resumeError.message} Check Runs before reconnecting.`
          : 'The connection ended while reconnecting. Check Runs before reconnecting.'
      )
    } finally {
      operationLock.current = false
    }
  }

  const handleCancel = async () => {
    if (phase !== 'streaming' || cancelLock.current || !receipt.runId) return
    cancelLock.current = true
    setError('')
    operationLock.current = true
    operationSequence.current += 1
    setPhase('cancelling')
    try {
      const response = await cancelWorkflowRunAPI(
        endpoint,
        workflowId,
        receipt.runId,
        receipt.sessionId || undefined,
        authToken,
        connectionRef.current?.signal
      )
      if (!response.ok) {
        setError(await readResponseError(response))
        setPhase('streaming')
        return
      }
      await applyResponseBody(response, true)
      setReceipt((current) => ({
        ...current,
        status: /cancelled|canceled|completed|error|failed|paused/i.test(current.status)
          ? current.status
          : 'Cancel request accepted; verify final status in Runs'
      }))
      setPhase('finished')
    } catch (cancelError) {
      setPhase('uncertain')
      setReceipt((current) => ({ ...current, status: 'Outcome unconfirmed' }))
      setError(
        cancelError instanceof Error
          ? `${cancelError.message} Check Runs before cancelling again.`
          : 'The connection ended during cancel. Check Runs before cancelling again.'
      )
    } finally {
      cancelLock.current = false
      operationLock.current = false
    }
  }

  const resetForAnotherSubmission = () => {
    submitLock.current = false
    operationLock.current = false
    runContextRef.current = { runId: '', sessionId: '', lastEventIndex: -1 }
    setPhase('idle')
    setReceipt(EMPTY_RECEIPT)
    setError('')
    setFormError('')
    setMessage('')
    setSelectedWorkItemId('')
    setSelectedScenarioId('')
    setSessionId('')
    setUserId('')
    setVersion('')
    setFactoryInput('')
    setBackground(false)
    setStepRequirements('[]')
    setStream(true)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitLock.current || !message.trim() || !canSubmit) return
    setError('')
    setFormError('')

    let parsedFactoryInput: Record<string, unknown> | undefined
    if (factoryInput.trim()) {
      try {
        const parsed: unknown = JSON.parse(factoryInput)
        if (!isRecord(parsed)) throw new Error('Factory input must be a JSON object.')
        parsedFactoryInput = parsed
      } catch (parseError) {
        setFormError(
          parseError instanceof Error
            ? parseError.message
            : 'Factory input must be valid JSON.'
        )
        return
      }
    }

    const parsedVersion = version.trim() ? Number(version) : undefined
    if (parsedVersion !== undefined && !Number.isInteger(parsedVersion)) {
      setFormError('Workflow version must be a whole number.')
      return
    }

    submitLock.current = true
    operationSequence.current += 1
    runContextRef.current = {
      runId: '',
      sessionId: sessionId.trim(),
      lastEventIndex: -1
    }
    setPhase('submitting')
    setReceipt({ ...EMPTY_RECEIPT, sessionId: sessionId.trim() })
    try {
      submission.current = useStore.getState().evidenceScope.signal
      stepFailed.current = false
      const response = await createWorkflowRunAPI(
        endpoint,
        workflowId,
        {
          message: requestMessage,
          stream,
          background,
          workId: sendExecutionHeaders ? selectedWorkItem?.id : undefined,
          scenarioId: sendExecutionHeaders ? selectedScenario?.id : undefined,
          sessionId: sessionId.trim() || undefined,
          userId: userId.trim() || undefined,
          version: parsedVersion,
          factoryInput: parsedFactoryInput ? JSON.stringify(parsedFactoryInput) : undefined
        },
        authToken,
        connectionRef.current?.signal
      )

      if (!response.ok) {
        const responseError = await readResponseError(response)
        setError(responseError)
        if (response.status >= 500 || response.status === 408) {
          setPhase('uncertain')
          setReceipt((current) => ({ ...current, status: 'Outcome unconfirmed' }))
        } else {
          submitLock.current = false
          setPhase('rejected')
        }
        return
      }

      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        await readEventStream(response)
      } else {
        const body = await response.text()
        if (body) {
          try {
            applyRunPayload(JSON.parse(body) as unknown, '', true)
          } catch {
            setReceipt((current) => ({
              ...current,
              status: 'Response received; verify the run in Runs'
            }))
          }
        } else {
          setReceipt((current) => ({
            ...current,
            status: 'Response received; verify the run in Runs'
          }))
        }
      }
      setPhase('finished')
    } catch (submitError) {
      setPhase('uncertain')
      setReceipt((current) => ({ ...current, status: 'Outcome unconfirmed' }))
      setError(
        submitError instanceof Error
          ? `${submitError.message} Check Runs before submitting again.`
          : 'The connection ended after submission. Check Runs before submitting again.'
      )
    }
  }

  return (
    <section
      id="workflow-run-launcher"
      data-unsent={Boolean((formEditable && (message.trim() || selectedWorkItemId || sessionId || userId || version || factoryInput)) || (initialRun && stepRequirements !== JSON.stringify(initialRun.stepRequirements ?? [],null,2)))}
      data-receiving={busy}
      aria-labelledby="workflow-run-launcher-title"
      className="mb-5 min-w-0 overflow-hidden rounded-xl border border-primary/10 bg-card"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || busy) return
        event.stopPropagation()
        onClose()
      }}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-primary/10 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Play className="size-4 text-primary" />
              <h2 ref={headingRef} id="workflow-run-launcher-title" tabIndex={-1} className="text-base font-semibold text-primary">
                {initialRun ? 'Manage selected run' : 'Run workflow'}
              </h2>
            </div>
            <p className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">
              {workflowName} · {workflowId}
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            Close
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-4 py-4 sm:px-5">
          <fieldset hidden={Boolean(initialRun)} disabled={!formEditable} className="min-w-0 space-y-4">
            {hasWorkItems && <><div className="grid gap-3 md:grid-cols-2">
              <label className="block text-xs font-medium text-primary" htmlFor="workflow-run-work-item">
                Local work item (optional)
                <select
                  id="workflow-run-work-item"
                  value={selectedWorkItemId}
                  onChange={(event) => {
                    setSelectedWorkItemId(event.target.value)
                    setSelectedScenarioId('')
                  }}
                  disabled={!formEditable || workItemsLoading || workItems.length === 0}
                  className="mt-1 block h-9 w-full rounded-xl border border-primary/15 bg-background px-3 text-xs font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  <option value="">No work item selected</option>
                  {workItems.map((item) => (
                    <option key={item.id} value={item.id}>{item.id} · {item.title}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-medium text-primary" htmlFor="workflow-run-scenario">
                Scenario (optional)
                <select
                  id="workflow-run-scenario"
                  value={selectedScenarioId}
                  onChange={(event) => setSelectedScenarioId(event.target.value)}
                  disabled={!formEditable || !selectedWorkItem?.scenarios.length}
                  className="mt-1 block h-9 w-full rounded-xl border border-primary/15 bg-background px-3 text-xs font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  <option value="">No scenario selected</option>
                  {selectedWorkItem?.scenarios.map((scenario) => (
                    <option key={scenario.id} value={scenario.id}>{scenario.id}</option>
                  ))}
                </select>
              </label>
            </div>
            {workItemsLoading && <p className="text-xs text-muted">Loading local work items…</p>}
            {!workItemsLoading && !workItemsError && workItems.length === 0 && !initialRun?.runId && (
              <p className="text-xs text-muted">No local work item fixtures are available. You can enter the context in the message.</p>
            )}
            {workItemsError && (
              <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>{workItemsError} You can continue with a manually entered message.</span>
                <Button type="button" size="sm" variant="outline" onClick={() => setWorkItemsRequest((n) => n + 1)}>
                  Retry
                </Button>
              </div>
            )}
            </>}
            {selectedWorkItem && (
              <div className="rounded-xl border border-primary/10 bg-background p-3 text-xs leading-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-primary">{selectedWorkItem.title}</p>
                  {(selectedWorkItem.sourceLabel || workItemsSourceLabel) && (
                    <span className="font-mono text-[10px] text-muted">
                      {selectedWorkItem.sourceLabel || workItemsSourceLabel}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-muted">{selectedWorkItem.problem}</p>
                {selectedScenario?.reason && (
                  <p className="mt-2 text-muted">{selectedScenario.recommendation}: {selectedScenario.reason}</p>
                )}
              </div>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              <label className="block min-w-0 text-xs font-medium text-primary" htmlFor="workflow-run-message">
                Message <span className="text-destructive">*</span>
                <textarea
                  id="workflow-run-message"
                  required
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  disabled={!formEditable}
                  rows={5}
                  className="mt-1 block w-full rounded-xl border border-primary/15 bg-background p-3 text-sm font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                  placeholder="Describe the work item, scenario, and task for this workflow."
                />
              </label>
              <section aria-labelledby="workflow-request-preview" className="min-w-0 rounded-lg border border-primary/10 bg-primaryAccent p-3">
                <h3 id="workflow-request-preview" className="text-xs font-semibold text-primary">Request preview</h3>
                <p className="mt-1 text-[10px] text-muted">
                  {sendExecutionHeaders && selectedWorkItem
                    ? 'Native form fields + Factory headers (X-Agno-Work-Id' + (selectedScenario ? ', X-Agno-Scenario-Id' : '') + ')'
                    : 'Native form fields only (message, stream, background)'}
                </p>
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs leading-5 text-muted [overflow-wrap:anywhere]">
                  {requestMessage || 'Enter a message to preview the request.'}
                </pre>
              </section>
            </div>

            <details className="rounded-xl border border-primary/10 bg-background p-3">
              <summary className="cursor-pointer py-0.5 text-xs font-medium text-primary">
                Execution options
              </summary>
              <div className="mt-3 space-y-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="block text-xs font-medium text-primary" htmlFor="workflow-run-session">
                    Existing session ID (optional)
                    <input
                      id="workflow-run-session"
                      value={sessionId}
                      onChange={(event) => setSessionId(event.target.value)}
                      disabled={!formEditable}
                      className="mt-1 block h-9 w-full rounded-xl border border-primary/15 bg-background px-3 text-xs font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                      placeholder="Blank creates a new session"
                    />
                  </label>
                  <label className="block text-xs font-medium text-primary" htmlFor="workflow-run-user">
                    User ID (optional)
                    <input
                      id="workflow-run-user"
                      value={userId}
                      onChange={(event) => setUserId(event.target.value)}
                      disabled={!formEditable}
                      className="mt-1 block h-9 w-full rounded-xl border border-primary/15 bg-background px-3 text-xs font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                      placeholder="No user ID"
                    />
                  </label>
                </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    <label className="block text-xs font-medium text-primary" htmlFor="workflow-run-version">
                      Workflow version
                      <input
                        id="workflow-run-version"
                        type="number"
                        step={1}
                        value={version}
                        onChange={(event) => setVersion(event.target.value)}
                        disabled={!formEditable}
                        className="mt-1 block h-9 w-full rounded-xl border border-primary/15 bg-background px-3 text-xs font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                        placeholder="AgentOS default"
                      />
                    </label>
                    <label className="block text-xs font-medium text-primary" htmlFor="workflow-run-factory-input">
                      Factory construction input (JSON object)
                      <textarea
                        id="workflow-run-factory-input"
                        value={factoryInput}
                        onChange={(event) => setFactoryInput(event.target.value)}
                        disabled={!formEditable}
                        rows={3}
                        className="mt-1 block w-full rounded-xl border border-primary/15 bg-background p-3 text-xs font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                        placeholder={'{"parameter":"value"}'}
                      />
                      <span className="mt-1 block font-normal leading-5 text-muted">
                        Sent as factory_input for dynamic workflow construction. Put task and scenario context in Message.
                      </span>
                    </label>
                  </div>
                <label className="flex items-start gap-2 text-xs text-primary">
                  <input
                    type="checkbox"
                    checked={stream}
                    onChange={(event) => setStream(event.target.checked)}
                    disabled={!formEditable}
                    className="mt-0.5 accent-primary"
                  />
                  <span>
                    Stream live events (SSE). When off, wait for one JSON response.
                  </span>
                </label>

                <label className="flex items-start gap-2 text-xs text-primary">
                  <input
                    type="checkbox"
                    checked={background}
                    onChange={(event) => setBackground(event.target.checked)}
                    disabled={!formEditable}
                    className="mt-0.5 accent-primary"
                  />
                  <span>
                    Keep the run alive if this page disconnects (requires a configured database). Reconnect by run ID.
                  </span>
                </label>
              </div>
            </details>

            <p className="text-xs leading-5 text-muted">
              Run once starts one {background ? 'background' : 'foreground'} execution in the workflow’s configured database. The run can call models and tools.
            </p>
          </fieldset>

          {formError && (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}
          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs leading-5 text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span className="break-words">{error}</span>
            </div>
          )}
          {busy && (
            <p role="status" className="flex items-center gap-2 text-xs text-muted">
              <LoaderCircle className="size-4 animate-spin" />
              {phase === 'submitting' && 'Submitting one workflow run…'}
              {phase === 'streaming' && 'Receiving workflow events…'}
              {phase === 'continuing' && 'Continuing the paused workflow…'}
              {phase === 'resuming' && 'Reconnecting to workflow events…'}
              {phase === 'cancelling' && 'Sending cancel request…'}
            </p>
          )}
          {phase !== 'idle' && (
            <div className="rounded-xl border border-primary/10 bg-background p-3 text-xs">
              <div role="status" className="font-semibold text-primary">
                {receipt.status || (phase === 'uncertain' ? 'Outcome unconfirmed' : phase)}
              </div>
              {receipt.runId && <p className="mt-1 break-all font-mono text-muted">Run ID: {receipt.runId}</p>}
              {receipt.sessionId && <p className="mt-1 break-all font-mono text-muted">Session ID: {receipt.sessionId}</p>}
              {receipt.events.length > 0 && (
                <details className="mt-2 text-muted">
                  <summary className="cursor-pointer">Events received ({receipt.events.length})</summary>
                  <p className="mt-1 break-words">{receipt.events.join(' · ')}</p>
                </details>
              )}
              {phase === 'streaming' && receipt.runId && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  disabled={phase !== 'streaming'}
                  onClick={() => void handleCancel()}
                >
                  Cancel this run
                </Button>
              )}
              {canResume && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  disabled={busy}
                  onClick={() => void handleResume()}
                >
                  Reconnect to this run
                </Button>
              )}
              {phase === 'finished' &&
                /paused/i.test(receipt.status) &&
                receipt.runId &&
                receipt.sessionId && (
                  <div className="mt-3 space-y-2">
                    <label
                      className="block text-xs font-medium text-primary"
                      htmlFor="workflow-run-step-requirements"
                    >
                      Step requirements (JSON array)
                      <textarea
                        id="workflow-run-step-requirements"
                        value={stepRequirements}
                        onChange={(event) => setStepRequirements(event.target.value)}
                        rows={3}
                        className="mt-1 block w-full rounded-xl border border-primary/15 bg-background p-3 font-mono text-xs font-normal text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        placeholder="[]"
                      />
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleContinue()}
                    >
                      Continue paused run
                    </Button>
                  </div>
                )}
              {phase === 'uncertain' && (
                <p className="mt-2 leading-5 text-muted">
                  Do not submit again until you check Runs. The request may have reached AgentOS.
                </p>
              )}
              {receipt.runId &&
                receipt.sessionId &&
                (phase === 'finished' || phase === 'uncertain') && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  onClick={() => onViewGraph({ runId: receipt.runId, sessionId: receipt.sessionId })}
                >
                  <WorkflowIcon className="size-3.5" /> View this run on the workflow graph
                </Button>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {(phase === 'idle' || phase === 'rejected') && (
              <Button type="submit" disabled={!message.trim() || busy || !canSubmit}>
                <Play className="size-3.5" /> Run once
              </Button>
            )}
            {!initialRun && (phase === 'finished' || phase === 'uncertain') && (
              <Button type="button" variant="outline" onClick={resetForAnotherSubmission}>
                {phase === 'uncertain'
                  ? 'I checked Runs; prepare another submission'
                  : 'Prepare another run'}
              </Button>
            )}
          </div>
        </form>
      </div>
    </section>
  )
}

export default WorkflowRunLauncher
