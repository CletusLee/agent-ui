'use client'

import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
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
  Completed: { Icon: Check, color: 'text-positive' },
  Failed: { Icon: X, color: 'text-destructive' },
  Paused: { Icon: CirclePause, color: 'text-amber-800' },
  Stopped: { Icon: CirclePause, color: 'text-amber-800' },
  Recorded: { Icon: CircleDot, color: 'text-muted' },
  'No unique result': { Icon: Minus, color: 'text-muted' }
}

const legend = ['Completed', 'Failed', 'No unique result'] as const
const minZoom = 25
const maxZoom = 175
const maxViewportHeight = 420

function NodeOutcome({ status }: { status: string }) {
  const { Icon, color } =
    OUTCOMES[status as keyof typeof OUTCOMES] ?? OUTCOMES.Recorded
  return (
    <span
      title={status}
      className={`inline-flex shrink-0 items-center gap-1 ${color}`}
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
            : 'border-input bg-card hover:border-brand hover:bg-accent'
      }`}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted">
        <Icon aria-hidden="true" className="size-3.5 shrink-0 text-brand" />
        {groupHeader ? (
          <span className="flex-1 truncate font-mono font-medium text-primary">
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

const zoomButton =
  'grid size-8 place-items-center rounded border border-input bg-card text-primary hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40'

export default function WorkflowGraph({
  steps,
  selectedPath,
  onSelect
}: {
  steps: WorkflowStepDefinition[]
  selectedPath: string
  onSelect: (step: WorkflowStepDefinition, path: string) => void
}) {
  const { statuses, hasResults } = useContext(WorkflowResultContext)
  const [sectionPath, setSectionPath] = useState('')
  const [zoomMode, setZoomMode] = useState<number | 'fit' | 'auto'>('auto')
  const [viewportWidth, setViewportWidth] = useState(0)
  const [dragging, setDragging] = useState(false)
  const viewportRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const zoomAnchor = useRef<{ x: number; y: number } | null>(null)
  const pan = useRef<{
    x: number
    y: number
    left: number
    top: number
  } | null>(null)
  const lastSelection = useRef(selectedPath)
  const sections = useMemo(() => workflowGraphSections(steps), [steps])
  const section = sections.find((item) => item.path === sectionPath)
  const graph = useMemo(
    () => buildWorkflowGraph(steps, section),
    [steps, section]
  )

  const fitZoom = viewportWidth
    ? Math.min(
        100,
        Math.max(
          1,
          Math.floor(
            100 *
              Math.min(
                (viewportWidth - 4) / graph.width,
                (maxViewportHeight - 4) / graph.height
              )
          )
        )
      )
    : 100
  const zoom =
    typeof zoomMode === 'number'
      ? zoomMode
      : zoomMode === 'fit'
        ? fitZoom
        : Math.max(80, fitZoom)
  const scale = zoom / 100
  const width = Math.ceil(graph.width * scale)
  const height = Math.ceil(graph.height * scale)
  const overflow = width > viewportWidth || height > maxViewportHeight

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const sync = () => setViewportWidth(viewport.clientWidth)
    const observer = new ResizeObserver(sync)
    observer.observe(viewport)
    sync()
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const selected = graph.nodes.find((node) => node.path === selectedPath)
    const viewport = viewportRef.current
    const selectionChanged = lastSelection.current !== selectedPath
    lastSelection.current = selectedPath
    if (!selected && section && selectionChanged) {
      // An inspector or timeline selection outside this section should remain
      // discoverable in the full graph.
      setSectionPath('')
      return
    }
    if (!selected || !viewport) return
    const node = viewport.querySelector<HTMLElement>(
      `[data-workflow-graph-node="${selected.path}"]`
    )
    if (!node) return
    const viewportBox = viewport.getBoundingClientRect()
    const nodeBox = node.getBoundingClientRect()
    if (
      nodeBox.left < viewportBox.left ||
      nodeBox.right > viewportBox.left + viewport.clientWidth ||
      nodeBox.top < viewportBox.top ||
      nodeBox.bottom > viewportBox.top + viewport.clientHeight
    ) {
      viewport.scrollBy({
        left:
          nodeBox.left -
          viewportBox.left +
          (nodeBox.width - viewport.clientWidth) / 2,
        top:
          nodeBox.top -
          viewportBox.top +
          (nodeBox.height - viewport.clientHeight) / 2
      })
    }
  }, [graph, section, selectedPath])

  useEffect(() => {
    const viewport = viewportRef.current
    const frame = frameRef.current
    if (!zoomAnchor.current || !viewport || !frame) return
    const { x, y } = zoomAnchor.current
    zoomAnchor.current = null
    const view = viewport.getBoundingClientRect()
    const content = frame.getBoundingClientRect()
    viewport.scrollBy({
      left:
        content.left - view.left + x * content.width - viewport.clientWidth / 2,
      top:
        content.top - view.top + y * content.height - viewport.clientHeight / 2
    })
  }, [zoom])

  function zoomBy(delta: number) {
    const next = Math.max(minZoom, Math.min(maxZoom, zoom + delta))
    if (next === zoom) return
    const viewport = viewportRef.current
    const frame = frameRef.current
    if (viewport && frame) {
      const view = viewport.getBoundingClientRect()
      const content = frame.getBoundingClientRect()
      zoomAnchor.current = {
        x:
          (view.left + viewport.clientWidth / 2 - content.left) / content.width,
        y: (view.top + viewport.clientHeight / 2 - content.top) / content.height
      }
    }
    setZoomMode(next)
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
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3 text-xs text-muted">
        {sections.length > 0 ? (
          <label className="flex min-w-0 items-center gap-2">
            Graph section
            <select
              value={section?.path || ''}
              onChange={(event) => {
                setSectionPath(event.target.value)
                viewportRef.current?.scrollTo(0, 0)
              }}
              className="min-w-0 max-w-[15rem] rounded-md border border-input bg-card px-2 py-1.5 text-primary"
            >
              <option value="">Full workflow</option>
              {sections.map(({ path, step }) => (
                <option key={path} value={path}>
                  {step.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span>Full workflow</span>
        )}
        <span className="font-mono">
          {graph.nodes.length} {graph.nodes.length === 1 ? 'node' : 'nodes'}
        </span>
      </div>
      <div
        ref={viewportRef}
        role="region"
        tabIndex={0}
        aria-label="Workflow graph canvas"
        style={{ height: Math.min(maxViewportHeight, Math.max(216, height)) }}
        className={`mt-2 overflow-auto bg-[radial-gradient(circle,#b8c7d6_0.8px,transparent_0.9px)] [background-size:14px_14px] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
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
      >
        <div className="grid min-h-full w-max min-w-full place-items-center">
          <div
            ref={frameRef}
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
                  className="pointer-events-none absolute rounded-lg border border-dashed border-brand/40 bg-accent/65"
                />
              ))}
              <svg
                width={graph.width}
                height={graph.height}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
              >
                {graph.connectors.map(({ from, to }, index) => {
                  const mid = (from.x + to.x) / 2
                  return (
                    <path
                      key={index}
                      d={`M${from.x} ${from.y} C${mid} ${from.y} ${mid} ${to.y} ${to.x} ${to.y}`}
                      fill="none"
                      stroke="#7c94ae"
                      strokeWidth="1.6"
                      vectorEffect="non-scaling-stroke"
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
                        : kind === 'true'
                          ? 'text-positive'
                          : 'text-destructive'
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-primary/10 bg-card px-3 py-2">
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
        <div className="flex items-center gap-1.5">
          {overflow && (
            <span className="mr-1 text-[11px] text-muted">Drag to pan</span>
          )}
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= minZoom}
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
            onClick={() => setZoomMode('fit')}
            className={zoomButton}
          >
            <Maximize aria-hidden="true" className="size-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
