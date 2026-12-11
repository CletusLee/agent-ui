'use client'

import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent
} from 'react'
import {
  Bot,
  Braces,
  Check,
  CircleDot,
  CirclePause,
  GitBranch,
  Layers,
  Maximize,
  Minus,
  Plus,
  RotateCcw,
  ScanLine,
  Users,
  X
} from 'lucide-react'

import type { WorkflowStepDefinition } from '@/types/os'
import { WorkflowResultContext } from './WorkflowExecution'
import {
  buildWorkflowGraph,
  workflowGraphSections,
  type GraphNode
} from './workflowGraphLayout'

const STEP_TYPES = {
  agent: { label: 'Agent', Icon: Bot },
  team: { label: 'Team', Icon: Users },
  condition: { label: 'Condition', Icon: GitBranch },
  parallel: { label: 'Parallel group', Icon: Layers },
  executor: { label: 'Python function', Icon: Braces },
  runtime_step: { label: 'AgentOS step', Icon: Layers }
}

const OUTCOMES = {
  Completed: { Icon: Check, color: 'bg-positive/10 text-positive' },
  Failed: { Icon: X, color: 'bg-destructive/10 text-destructive' },
  Paused: { Icon: CirclePause, color: 'bg-amber-100 text-amber-800' },
  Stopped: { Icon: CirclePause, color: 'bg-amber-100 text-amber-800' },
  Recorded: { Icon: CircleDot, color: 'bg-primaryAccent text-muted' },
  'Multiple attempts': { Icon: RotateCcw, color: 'bg-accent text-brand' },
  'No unique result': { Icon: Minus, color: 'bg-primaryAccent text-muted' }
}

const minZoom = 25
const maxZoom = 200
const minReadableZoom = 90
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value))

function revealNode(viewport: HTMLDivElement, path: string) {
  const node = viewport.querySelector(`[data-workflow-graph-node="${path}"]`)
  if (!node) return
  const rect = viewport.getBoundingClientRect()
  const nodeRect = node.getBoundingClientRect()
  if (nodeRect.left >= rect.left && nodeRect.right <= rect.left + viewport.clientWidth &&
      nodeRect.top >= rect.top && nodeRect.bottom <= rect.top + viewport.clientHeight) return
  viewport.scrollBy({
    left: nodeRect.left - rect.left + (nodeRect.width - viewport.clientWidth) / 2,
    top: nodeRect.top - rect.top + (nodeRect.height - viewport.clientHeight) / 2
  })
}

function outcomeKey(status: string): keyof typeof OUTCOMES {
  if (status.includes(' attempts · ')) return 'Multiple attempts'
  if (Object.hasOwn(OUTCOMES, status)) return status as keyof typeof OUTCOMES
  return 'Recorded'
}

function NodeOutcome({ status }: { status: string }) {
  const { Icon, color } = OUTCOMES[outcomeKey(status)]
  return (
    <span
      title={status}
      className={`grid size-5 shrink-0 place-items-center rounded-full ${color}`}
    >
      <Icon aria-hidden="true" className="size-3" />
      <span className="sr-only">{status}</span>
    </span>
  )
}

function GraphStep({
  node,
  selected,
  status,
  onSelect
}: {
  node: GraphNode
  selected: boolean
  status: string | undefined
  onSelect: (step: WorkflowStepDefinition, path: string) => void
}) {
  const { step, path, x, y, width, height, groupHeader } = node
  const { Icon, label } = STEP_TYPES[step.type] ?? STEP_TYPES.runtime_step
  return (
    <button
      type="button"
      aria-label={`${step.name}, ${label}${status ? `, ${status}` : ''}`}
      aria-pressed={selected}
      title={status ? `${step.name} · ${status}` : step.name}
      style={{ left: x, top: y, width, height }}
      data-workflow-graph-node={path}
      onClick={() => onSelect(step, path)}
      className={`absolute z-10 rounded-lg border text-left outline-offset-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring ${
        groupHeader ? 'px-2' : 'px-3 py-2 shadow-sm'
      } ${
        selected
          ? 'border-brand bg-accent ring-2 ring-brand/20'
          : groupHeader
            ? 'border-transparent hover:border-brand/30 hover:bg-accent'
            : status === 'No unique result'
              ? 'border-dashed border-input bg-slate-50 hover:border-brand hover:bg-accent'
              : status === 'Failed'
                ? 'border-destructive/50 bg-card hover:border-destructive hover:bg-destructive/5'
                : 'border-slate-300 bg-card hover:border-brand hover:bg-accent'
      }`}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted">
        <Icon aria-hidden="true" className="size-3.5 shrink-0 text-brand" />
        {groupHeader ? (
          <span className="flex-1 truncate font-mono font-semibold text-primary">
            {step.name}
          </span>
        ) : (
          <span className="flex-1 truncate font-mono uppercase">{label}</span>
        )}
        {status && <NodeOutcome status={status} />}
      </span>
      {!groupHeader && (
        <span className="mt-1 line-clamp-2 text-[13px] font-semibold leading-4 text-primary [overflow-wrap:anywhere]">
          {step.name}
        </span>
      )}
    </button>
  )
}

function MobileGraphSteps({
  steps,
  prefix,
  selectedPath,
  statuses,
  hasResults,
  onSelect
}: {
  steps: WorkflowStepDefinition[]
  prefix: string
  selectedPath: string
  statuses: Record<string, string>
  hasResults: boolean
  onSelect: (step: WorkflowStepDefinition, path: string) => void
}) {
  return (
    <ol className="space-y-2">
      {steps.map((step, index) => {
        const path = `${prefix}.${index}`
        const { Icon, label } = STEP_TYPES[step.type] ?? STEP_TYPES.runtime_step
        const status = statuses[path] ?? (hasResults ? 'No unique result' : undefined)
        const children = (items: WorkflowStepDefinition[], childPrefix: string) =>
          items.length ? (
            <MobileGraphSteps steps={items} prefix={childPrefix} selectedPath={selectedPath} statuses={statuses} hasResults={hasResults} onSelect={onSelect} />
          ) : (
            <p className="rounded-md border border-dashed border-input bg-card px-3 py-2 text-xs text-muted">Continue · no steps</p>
          )
        return (
          <li key={path} className="min-w-0 space-y-2">
            <button
              type="button"
              aria-pressed={path === selectedPath}
              onClick={() => onSelect(step, path)}
              className={`flex w-full min-w-0 items-center gap-2 rounded-lg border bg-card px-3 py-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring ${path === selectedPath ? 'border-brand ring-2 ring-brand/20' : 'border-slate-300'}`}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0 text-brand" />
              <span className="min-w-0 flex-1">
                <span className="block font-mono text-[10px] uppercase text-muted">{label}</span>
                <span className="block break-words text-sm font-semibold text-primary [overflow-wrap:anywhere]">{step.name}</span>
              </span>
              {status && <NodeOutcome status={status} />}
            </button>
            {step.type === 'condition' && (
              <div className="ml-3 space-y-2 border-l-2 border-brand/25 pl-3">
                <div><p className="mb-1 font-mono text-[11px] text-muted">True branch</p>{children(step.steps || [], `${path}.then`)}</div>
                <div><p className="mb-1 font-mono text-[11px] text-muted">False branch</p>{children(step.else_steps || [], `${path}.else`)}</div>
              </div>
            )}
            {step.type === 'parallel' && (step.steps || []).length > 0 && (
              <div className="ml-3 border-l-2 border-brand/25 pl-3">
                <p className="mb-1 font-mono text-[11px] text-muted">Parallel branches</p>
                {children(step.steps || [], `${path}.parallel`)}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

const zoomButton =
  'grid size-8 place-items-center rounded border border-input bg-card text-primary hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40'

export default function WorkflowGraph({
  steps,
  workflowName,
  selectedPath,
  onSelect
}: {
  steps: WorkflowStepDefinition[]
  workflowName: string
  selectedPath: string
  onSelect: (step: WorkflowStepDefinition, path: string) => void
}) {
  const { statuses, hasResults } = useContext(WorkflowResultContext)
  const [sectionPath, setSectionPath] = useState('')
  const [zoomMode, setZoomMode] = useState<number | 'fit' | 'auto'>('auto')
  const [viewportBounds, setViewportBounds] = useState({
    width: 0, height: 0, left: 0, top: 0
  })
  const [dragging, setDragging] = useState(false)
  const viewportRef = useRef<HTMLDivElement>(null)
  const zoomAnchor = useRef<{ x: number; y: number } | null>(null)
  const pan = useRef<{
    x: number
    y: number
    left: number
    top: number
  } | null>(null)
  const lastSelection = useRef(selectedPath)
  const helpId = useId()
  const portId = useId()
  const sections = useMemo(() => workflowGraphSections(steps), [steps])
  const section = sections.find((item) => item.path === sectionPath)
  const graph = useMemo(
    () => buildWorkflowGraph(steps, section),
    [steps, section]
  )

  const viewportHeight = clamp(graph.height + 16, 254, 386)
  const fitZoom = viewportBounds.width
    ? clamp(Math.floor(100 * Math.min(
        (viewportBounds.width - 4) / graph.width,
        (viewportHeight - 4) / graph.height
      )), 1, 100)
    : 100
  const zoom =
    typeof zoomMode === 'number'
      ? zoomMode
      : zoomMode === 'fit'
        ? fitZoom
        : Math.max(minReadableZoom, fitZoom)
  const scale = zoom / 100
  const width = Math.ceil(graph.width * scale)
  const height = Math.ceil(graph.height * scale)
  const overflow = viewportBounds.width > 0 &&
    (width > viewportBounds.width || height > viewportHeight)
  const selectedNode = graph.nodes.find((node) => node.path === selectedPath)
  const zoomFloor = Math.min(minZoom, fitZoom)
  const presentOutcomes = new Set(
    graph.nodes.map(({ path }) => outcomeKey(statuses[path] ?? 'No unique result'))
  )
  const legend = (Object.keys(OUTCOMES) as Array<keyof typeof OUTCOMES>)
    .filter((status) => presentOutcomes.has(status))

  useLayoutEffect(() => {
    const selectionChanged = lastSelection.current !== selectedPath
    lastSelection.current = selectedPath
    if (!selectedNode && section && selectionChanged) {
      setSectionPath('')
    }
  }, [section, selectedNode, selectedPath])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const sync = () => {
      const bounds = {
        width: viewport.clientWidth,
        height: viewport.clientHeight,
        left: viewport.scrollLeft,
        top: viewport.scrollTop
      }
      setViewportBounds((previous) =>
        previous.width === bounds.width && previous.height === bounds.height &&
        previous.left === bounds.left && previous.top === bounds.top ? previous : bounds
      )
    }
    const observer = new ResizeObserver(sync)
    observer.observe(viewport)
    viewport.addEventListener('scroll', sync, { passive: true })
    sync()
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', sync)
    }
  }, [])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!zoomAnchor.current || !viewport) return
    const { x, y } = zoomAnchor.current
    zoomAnchor.current = null
    viewport.scrollTo({
      left: x * width - viewport.clientWidth / 2,
      top: y * height - viewport.clientHeight / 2
    })
  }, [width, height])

  function zoomBy(delta: number) {
    const next = clamp(zoom + delta, zoomFloor, maxZoom)
    if (next === zoom) return
    const viewport = viewportRef.current
    if (viewport) {
      zoomAnchor.current = {
        x: width <= viewport.clientWidth ? 0.5 : (viewport.scrollLeft + viewport.clientWidth / 2) / width,
        y: height <= viewport.clientHeight ? 0.5 : (viewport.scrollTop + viewport.clientHeight / 2) / height
      }
    }
    setZoomMode(next)
  }

  function fitGraph() {
    zoomAnchor.current = null
    setZoomMode('fit')
    viewportRef.current?.scrollTo(0, 0)
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (selectedNode && viewport) revealNode(viewport, selectedNode.path)
  }, [selectedNode])

  function locateSelectedNode() {
    if (!selectedPath) return
    if (!selectedNode) {
      setSectionPath('')
      return
    }
    const viewport = viewportRef.current
    if (viewport) revealNode(viewport, selectedPath)
  }

  function handleCanvasKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === '+' || event.key === '=') zoomBy(15)
    else if (event.key === '-') zoomBy(-15)
    else if (event.key === '0') fitGraph()
    else return
    event.preventDefault()
  }

  function beginPan(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.pointerType !== 'mouse' || !overflow) return
    if ((event.target as HTMLElement).closest('button')) return
    const viewport = event.currentTarget
    const rect = viewport.getBoundingClientRect()
    if (
      event.clientX >= rect.left + viewport.clientWidth ||
      event.clientY >= rect.top + viewport.clientHeight
    )
      return
    event.preventDefault()
    viewport.focus({ preventScroll: true })
    viewport.setPointerCapture(event.pointerId)
    pan.current = {
      x: event.clientX,
      y: event.clientY,
      left: viewport.scrollLeft,
      top: viewport.scrollTop
    }
    setDragging(true)
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    if (!pan.current) return
    const { x, y, left, top } = pan.current
    event.currentTarget.scrollTo({
      left: left + x - event.clientX,
      top: top + y - event.clientY
    })
  }

  function stopPan() {
    pan.current = null
    setDragging(false)
  }

  return (
    <div className="min-w-0 border-y border-primary/10 bg-primaryAccent">
      <div className="hidden flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 pt-3 text-xs text-muted sm:flex">
        <span className="min-w-0 flex-1 basis-44 break-words font-mono [overflow-wrap:anywhere]">
          <span className="font-semibold text-primary">{workflowName}</span>
          {' / '}{graph.nodes.length} {graph.nodes.length === 1 ? 'step' : 'steps'}
        </span>
        {sections.length > 0 ? (
          <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            Graph section
            <select
              value={section?.path || ''}
              onChange={(event) => {
                zoomAnchor.current = null
                setZoomMode('auto')
                setSectionPath(event.target.value)
                viewportRef.current?.scrollTo(0, 0)
              }}
              className="min-w-0 max-w-[min(100%,15rem)] rounded-md border border-input bg-card px-2 py-1.5 text-primary"
            >
              <option value="">Full workflow</option>
              {sections.map(({ path, label }) => (
                <option key={path} value={path}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <div className="space-y-3 p-3 sm:hidden" aria-label="Workflow graph, mobile layout">
        <p className="break-words font-mono text-xs font-semibold text-primary [overflow-wrap:anywhere]">{workflowName}</p>
        <MobileGraphSteps steps={steps} prefix="root" selectedPath={selectedPath} statuses={statuses} hasResults={hasResults} onSelect={onSelect} />
      </div>
      <span id={helpId} className="sr-only">
        Use arrow keys or drag the canvas to pan. Use plus or minus to zoom, or zero to fit the whole graph.
      </span>
      <div
        ref={viewportRef}
        role="region"
        tabIndex={0}
        aria-label="Workflow graph canvas"
        aria-describedby={helpId}
        style={{ height: viewportHeight }}
        className={`mt-2 hidden overflow-auto overscroll-contain bg-[#eff4f8] bg-[radial-gradient(circle,#b8c7d6_0.8px,transparent_0.9px)] [background-size:14px_14px] [overflow-anchor:none] sm:block focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
          dragging
            ? 'cursor-grabbing select-none'
            : overflow
              ? 'cursor-grab'
              : ''
        }`}
        onPointerDown={beginPan}
        onPointerMove={movePan}
        onPointerUp={stopPan}
        onPointerCancel={stopPan}
        onLostPointerCapture={stopPan}
        onKeyDown={handleCanvasKey}
      >
        <div className="grid min-h-full w-max min-w-full place-items-center">
          <div
            style={{ width, height }}
            className="relative overflow-hidden"
          >
            <div
              style={{
                width: graph.width,
                height: graph.height,
                transform: `scale(${scale})`
              }}
              className="absolute left-0 top-0 origin-top-left"
            >
              {graph.groups.map(({ path, x, y, width, height }) => (
                <div
                  key={path}
                  aria-hidden="true"
                  style={{ left: x, top: y, width, height }}
                  className="pointer-events-none absolute rounded-lg border border-dashed border-brand/45 bg-[#e3ebfa]/75"
                />
              ))}
              <svg
                width={graph.width}
                height={graph.height}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
              >
                <defs>
                  <marker id={portId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M1 1L7 4L1 7" fill="none" stroke="#607c9b" strokeWidth="1.25" />
                  </marker>
                </defs>
                {graph.connectors.map(({ from, to, entersStep }, index) => {
                  const mid = (from.x + to.x) / 2
                  return (
                    <path
                      key={index}
                      d={`M${from.x} ${from.y} C${mid} ${from.y} ${mid} ${to.y} ${to.x} ${to.y}`}
                      fill="none"
                      stroke="#7c94ae"
                      strokeWidth="1.6"
                      vectorEffect="non-scaling-stroke"
                      markerEnd={entersStep ? `url(#${portId})` : undefined}
                    />
                  )
                })}
                {graph.junctions.map(({ x, y }, index) => (
                  <circle key={index} cx={x} cy={y} r="3" fill="#7c94ae" />
                ))}
              </svg>
              {graph.labels.map(
                ({ text, x, y, width, height, kind }, index) => (
                  <span
                    key={index}
                    style={{ left: x, top: y, width, height }}
                    className={`pointer-events-none absolute flex items-center text-[11px] font-medium ${
                      kind === 'pass'
                        ? 'justify-center rounded-md border border-dashed border-input bg-card text-muted'
                        : 'font-mono text-slate-600'
                    }`}
                  >
                    {text}
                  </span>
                )
              )}
              {graph.nodes.map((node) => (
                <GraphStep
                  key={node.path}
                  node={node}
                  status={
                    statuses[node.path] ??
                    (hasResults ? 'No unique result' : undefined)
                  }
                  selected={node.path === selectedPath}
                  onSelect={onSelect}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-primary/10 bg-card px-3 py-2.5">
        {hasResults ? (
          <div
            aria-label="Step outcome legend"
            className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted"
          >
            {legend.map((status) => (
              <span key={status} className="inline-flex items-center gap-1">
                <span aria-hidden="true">
                  <NodeOutcome status={status} />
                </span>
                {status}
              </span>
            ))}
          </div>
        ) : (
          <span className="text-[11px] text-muted">Workflow definition</span>
        )}
        <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
          {overflow && (
            <svg
              aria-hidden="true"
              viewBox={`0 0 ${graph.width} ${graph.height}`}
              preserveAspectRatio="none"
              className="hidden h-8 w-[6.5rem] shrink-0 cursor-crosshair rounded border border-input bg-primaryAccent sm:block"
              onClick={(event) => {
                const map = event.currentTarget.getBoundingClientRect()
                const viewport = viewportRef.current
                viewport?.scrollTo({
                  left: ((event.clientX - map.left) / map.width) * width - viewport.clientWidth / 2,
                  top: ((event.clientY - map.top) / map.height) * height - viewport.clientHeight / 2
                })
              }}
            >
              <title>Graph overview — click to pan</title>
              {graph.groups.map(({ path, x, y, width, height }) => (
                <rect key={path} x={x} y={y} width={width} height={height} fill="#dce7fa" />
              ))}
              {graph.nodes.filter(({ groupHeader }) => !groupHeader).map(({ path, x, y, width, height }) => (
                <rect key={path} x={x} y={y} width={width} height={height} rx={5} fill={path === selectedPath ? '#2563eb' : '#8499ad'} />
              ))}
              <rect
                x={viewportBounds.left / scale}
                y={viewportBounds.top / scale}
                width={Math.min(graph.width, viewportBounds.width / scale)}
                height={Math.min(graph.height, viewportBounds.height / scale)}
                fill="#2563eb"
                fillOpacity={0.1}
                stroke="#2563eb"
                strokeWidth={1.25}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          )}
          <button
            type="button"
            aria-label="Locate selected step"
            title="Locate selected step"
            disabled={!selectedPath}
            onClick={locateSelectedNode}
            className={zoomButton}
          >
            <ScanLine aria-hidden="true" className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= zoomFloor}
            onClick={() => zoomBy(-15)}
            className={zoomButton}
          >
            <Minus aria-hidden="true" className="size-4" />
          </button>
          <output
            aria-label="Graph zoom"
            className="min-w-10 text-center font-mono text-xs text-muted"
          >
            {zoom}%
          </output>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= maxZoom}
            onClick={() => zoomBy(15)}
            className={zoomButton}
          >
            <Plus aria-hidden="true" className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Fit graph to canvas"
            title="Fit graph to canvas"
            onClick={fitGraph}
            className={zoomButton}
          >
            <Maximize aria-hidden="true" className="size-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
