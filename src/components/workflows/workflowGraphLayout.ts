import type { WorkflowStepDefinition } from '@/types/os'

const CARD_WIDTH = 154
const CARD_HEIGHT = 70
const SEQUENCE_GAP = 34
const FORK_GAP = 36
const LANE_GAP = 16
const GROUP_HEADER_HEIGHT = 35

type Point = { x: number; y: number }
type Box = Point & { width: number; height: number }
type Connector = { from: Point; to: Point }
export type GraphNode = Box & {
  path: string
  step: WorkflowStepDefinition
  groupHeader?: boolean
}
type GraphLabel = Box & { text: string; kind: 'true' | 'false' | 'pass' }

type Layout = {
  width: number
  // The sequence runs through y = 0, even when a group extends farther
  // above the center line than below it.
  top: number
  bottom: number
  nodes: GraphNode[]
  groups: (Box & { path: string })[]
  labels: GraphLabel[]
  connectors: Connector[]
  junctions: Point[]
}

type PositionedStep = { path: string; step: WorkflowStepDefinition }

const emptyLayout = (width = 0, top = 0, bottom = 0): Layout => ({
  width,
  top,
  bottom,
  nodes: [],
  groups: [],
  labels: [],
  connectors: [],
  junctions: []
})

function place(target: Layout, child: Layout, x: number, y: number) {
  const offset = <T extends Point>(point: T): T => ({
    ...point,
    x: point.x + x,
    y: point.y + y
  })
  target.top = Math.min(target.top, child.top + y)
  target.bottom = Math.max(target.bottom, child.bottom + y)
  target.nodes.push(...child.nodes.map(offset))
  target.groups.push(...child.groups.map(offset))
  target.labels.push(...child.labels.map(offset))
  target.junctions.push(...child.junctions.map(offset))
  target.connectors.push(
    ...child.connectors.map(({ from, to }) => ({
      from: offset(from),
      to: offset(to)
    }))
  )
}

function connect(
  layout: Layout,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
) {
  if (fromX === toX && fromY === toY) return
  layout.connectors.push({
    from: { x: fromX, y: fromY },
    to: { x: toX, y: toY }
  })
}

function stepCard(node: PositionedStep) {
  const layout = emptyLayout(CARD_WIDTH, -CARD_HEIGHT / 2, CARD_HEIGHT / 2)
  layout.nodes.push({
    ...node,
    x: 0,
    y: layout.top,
    width: CARD_WIDTH,
    height: CARD_HEIGHT
  })
  return layout
}

function bypass() {
  const layout = emptyLayout(CARD_WIDTH, -15, 15)
  layout.labels.push({
    x: 0,
    y: layout.top,
    width: CARD_WIDTH,
    height: 30,
    text: 'Continue · no steps',
    kind: 'pass'
  })
  return layout
}

function arrangeLanes(children: Layout[], headerHeight = 0) {
  let nextTop = 0
  const lanes = children.map((child) => {
    const top = nextTop
    const axis = top + headerHeight - child.top
    nextTop = axis + child.bottom + LANE_GAP
    return { child, top, axis }
  })
  const halfHeight = (nextTop - LANE_GAP) / 2
  return lanes.map(({ child, top, axis }) => ({
    child,
    top: top - halfHeight,
    axis: axis - halfHeight
  }))
}

const indexed = (
  steps: WorkflowStepDefinition[],
  prefix: string
): PositionedStep[] =>
  steps.map((step, index) => ({ step, path: `${prefix}.${index}` }))

function branch(node: PositionedStep) {
  const choices = [
    {
      kind: 'true',
      text: 'True branch',
      steps: indexed(node.step.steps || [], `${node.path}.then`)
    },
    {
      kind: 'false',
      text: 'False branch',
      steps: indexed(node.step.else_steps || [], `${node.path}.else`)
    }
  ] as const
  const children = choices.map((choice) =>
    choice.steps.length ? sequence(choice.steps) : bypass()
  )
  const startX = CARD_WIDTH + FORK_GAP
  const endX = startX + Math.max(...children.map((child) => child.width))
  const layout = emptyLayout(endX + FORK_GAP)
  place(layout, stepCard(node), 0, 0)
  arrangeLanes(children, 20).forEach(({ child, top, axis }, index) => {
    const { kind, text } = choices[index]
    layout.labels.push({
      x: startX,
      y: top,
      width: CARD_WIDTH,
      height: 16,
      kind,
      text
    })
    layout.top = Math.min(layout.top, top)
    place(layout, child, startX, axis)
    connect(layout, CARD_WIDTH, 0, startX, axis)
    connect(layout, startX + child.width, axis, endX, axis)
    connect(layout, endX, axis, layout.width, 0)
  })
  layout.junctions.push({ x: layout.width, y: 0 })
  return layout
}

function parallel(node: PositionedStep, children: PositionedStep[]) {
  if (children.length === 0) return stepCard(node)

  const lanes = children.map(stepLayout)
  const endX = FORK_GAP + Math.max(...lanes.map((child) => child.width))
  const layout = emptyLayout(endX + FORK_GAP)
  arrangeLanes(lanes).forEach(({ child, axis }) => {
    place(layout, child, FORK_GAP, axis)
    connect(layout, 0, 0, FORK_GAP, axis)
    connect(layout, FORK_GAP + child.width, axis, endX, axis)
    connect(layout, endX, axis, layout.width, 0)
  })

  layout.top -= GROUP_HEADER_HEIGHT
  layout.bottom += 10
  layout.groups.unshift({
    x: 0,
    y: layout.top,
    width: layout.width,
    height: layout.bottom - layout.top,
    path: node.path
  })
  layout.nodes.unshift({
    ...node,
    x: 7,
    y: layout.top + 5,
    width: layout.width - 14,
    height: GROUP_HEADER_HEIGHT - 8,
    groupHeader: true
  })
  layout.junctions.push({ x: 0, y: 0 }, { x: layout.width, y: 0 })
  return layout
}

function stepLayout(node: PositionedStep): Layout {
  if (node.step.type === 'condition') return branch(node)
  if (node.step.type === 'parallel') {
    return parallel(
      node,
      indexed(node.step.steps || [], `${node.path}.parallel`)
    )
  }
  return stepCard(node)
}

function sequence(steps: PositionedStep[]): Layout {
  const layout = emptyLayout()
  steps.forEach((step, index) => {
    const child = stepLayout(step)
    const x = index === 0 ? 0 : layout.width + SEQUENCE_GAP
    connect(layout, layout.width, 0, x, 0)
    place(layout, child, x, 0)
    layout.width = x + child.width
  })
  return layout
}

export function workflowGraphSections(steps: WorkflowStepDefinition[]) {
  const sections: Array<PositionedStep & { label: string }> = []
  function visit(nodes: PositionedStep[], context = '') {
    for (const node of nodes) {
      const label = context ? `${node.step.name} · ${context}` : node.step.name
      if (node.step.type === 'condition') {
        sections.push({ ...node, label })
        visit(indexed(node.step.steps || [], `${node.path}.then`), `${node.step.name} / true`)
        visit(indexed(node.step.else_steps || [], `${node.path}.else`), `${node.step.name} / false`)
      } else if (node.step.type === 'parallel') {
        sections.push({ ...node, label })
        visit(indexed(node.step.steps || [], `${node.path}.parallel`), node.step.name)
      }
    }
  }
  visit(indexed(steps, 'root'))
  return sections
}

export function buildWorkflowGraph(
  steps: WorkflowStepDefinition[],
  section?: PositionedStep
) {
  const graph = section ? stepLayout(section) : sequence(indexed(steps, 'root'))
  const padding = 12
  const positioned = emptyLayout(graph.width + padding * 2)
  place(positioned, graph, padding, padding - graph.top)
  const stepInputs = new Set(positioned.nodes
    .filter((node) => !node.groupHeader)
    .map(({ x, y, height }) => `${x},${y + height / 2}`))
  return {
    ...positioned,
    height: positioned.bottom + padding,
    connectors: positioned.connectors.map((connector) => ({
      ...connector,
      entersStep: stepInputs.has(`${connector.to.x},${connector.to.y}`)
    }))
  }
}
