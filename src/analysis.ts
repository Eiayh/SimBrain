// Load-time analysis of a brain definition: structural validation (errors), evaluation order, and
// static range and reachability checks (warnings). Works on plain data, so it also guards definitions
// that were loaded from JSON rather than made by the builder.

import { applyActivation, clamp } from "./math.ts"
import { RANGE, type Activation, type BrainDef, type NodeDef, type UnitDef, type Warning } from "./types.ts"

export type Analysis = {
  readonly errors: readonly string[]
  /** Node ids in evaluation order: sensors first, then units by dependency depth, ties by id. Empty if there are errors. */
  readonly order: readonly number[]
  readonly warnings: readonly Warning[]
}

type Interval = readonly [low: number, high: number]

export const joinPath = (parent: string, segment: string): string => (parent === "" ? segment : `${parent}/${segment}`)

/** A name is one path segment: not empty, no slash, and not shaped like the `#n` of an unnamed node. */
export const isValidName = (name: unknown): name is string =>
  typeof name === "string" && name.length > 0 && !name.includes("/") && !/^#\d+$/.test(name)

const isUnit = (node: NodeDef): node is UnitDef => node.kind !== "sensor"

export function analyse(def: BrainDef): Analysis {
  const errors = checkStructure(def)
  if (errors.length > 0) return { errors, order: [], warnings: [] }

  const ordered = orderNodes(def)
  if ("cycle" in ordered) {
    const path = ordered.cycle.map((id) => `"${def.nodes[id].path}"`)
    const message = `Same-tick connections form a cycle: ${[...path, path[0]].join(" -> ")}. Make one connection delayed (prev) to allow recurrence.`
    return { errors: [message], order: [], warnings: [] }
  }

  return { errors: [], order: ordered.order, warnings: findWarnings(def, ordered.order) }
}

function checkStructure(def: BrainDef): string[] {
  const errors: string[] = []
  if (def.version !== 1) errors.push(`Unsupported definition version ${String(def.version)}`)

  const groupPaths = new Set<string>([""])
  const usedPaths = new Map<string, string>()
  const claim = (path: string, what: string) => {
    const existing = usedPaths.get(path)
    if (existing) errors.push(`Path "${path}" is used twice (${existing} and ${what})`)
    else usedPaths.set(path, what)
  }

  for (const group of def.groups) {
    if (!isValidName(group.name)) errors.push(`Group "${group.path}" has an invalid name`)
    else if (group.path !== joinPath(group.parent, group.name)) errors.push(`Group "${group.path}" does not match its parent and name`)
    claim(group.path, "a group")
    groupPaths.add(group.path)
  }
  for (const group of def.groups) {
    if (!groupPaths.has(group.parent)) errors.push(`Group "${group.path}" has an unknown parent "${group.parent}"`)
  }

  def.nodes.forEach((node, index) => {
    const here = `Node "${node.path}"`
    if (node.id !== index) errors.push(`${here} has id ${node.id} but is at position ${index}`)
    claim(node.path, "a node")
    if (!groupPaths.has(node.group)) errors.push(`${here} is in unknown group "${node.group}"`)
    if (node.polarity !== "uni" && node.polarity !== "bi") errors.push(`${here} has invalid polarity "${String(node.polarity)}"`)
    else if (!Number.isFinite(node.initial) || node.initial < RANGE[node.polarity][0] || node.initial > RANGE[node.polarity][1]) {
      errors.push(`${here} has initial value ${node.initial} outside its ${node.polarity} range`)
    }
    if (node.name !== undefined) {
      if (!isValidName(node.name)) errors.push(`${here} has an invalid name "${node.name}" (names must be non-empty, without "/", and not like "#3")`)
      else if (node.path !== joinPath(node.group, node.name)) errors.push(`${here} does not match its group and name`)
    }
    if (node.kind !== "unit" && !node.name) errors.push(`${here} is a ${node.kind} and needs a name`)
    if (node.kind === "sensor") return
    checkUnit(node, def.nodes.length, here, errors)
  })
  return errors
}

function checkUnit(unit: UnitDef, nodeCount: number, here: string, errors: string[]): void {
  if (!["sum", "mean", "product", "extreme"].includes(unit.combine)) errors.push(`${here} has unknown combiner "${String(unit.combine)}"`)
  if (!Number.isFinite(unit.bias)) errors.push(`${here} has a non-finite bias`)
  checkActivation(unit.activation, here, errors)
  if (unit.memory) {
    const { retain, mode } = unit.memory
    if (!(retain >= 0 && retain < 1)) errors.push(`${here} has memory retain ${retain}; it must be from 0 up to but not including 1`)
    if (mode !== "integrate" && mode !== "peak") errors.push(`${here} has unknown memory mode "${String(mode)}"`)
  }
  if (unit.inputs.length === 0 && (unit.combine !== "sum" || unit.kind === "actuator")) {
    errors.push(`${here} has no inputs, which ${unit.kind === "actuator" ? "an actuator" : `a "${unit.combine}" unit`} needs`)
  }
  for (const edge of unit.inputs) {
    if (!Number.isInteger(edge.from) || edge.from < 0 || edge.from >= nodeCount) errors.push(`${here} has an input from unknown node ${edge.from}`)
    if (!Number.isFinite(edge.weight)) errors.push(`${here} has a non-finite input weight`)
  }
}

function checkActivation(activation: Activation, here: string, errors: string[]): void {
  switch (activation.kind) {
    case "linear":
    case "rectify":
    case "fold":
      return
    case "step":
      if (!Number.isFinite(activation.threshold)) errors.push(`${here} has a non-finite step threshold`)
      return
    case "sigmoid":
      if (!Number.isFinite(activation.midpoint) || !Number.isFinite(activation.steepness)) errors.push(`${here} has a non-finite sigmoid parameter`)
      return
    default:
      errors.push(`${here} has unknown activation "${String((activation as { kind?: unknown }).kind)}"`)
  }
}

/** Orders nodes by same-tick dependency depth. Delayed edges are ignored: they read the previous tick. */
function orderNodes(def: BrainDef): { order: number[] } | { cycle: number[] } {
  const count = def.nodes.length
  const waiting = new Array<number>(count).fill(0)
  const dependents: number[][] = Array.from({ length: count }, () => [])
  const immediate: number[][] = Array.from({ length: count }, () => [])

  for (const node of def.nodes) {
    if (!isUnit(node)) continue
    for (const edge of node.inputs) {
      if (edge.delayed) continue
      waiting[node.id]++
      dependents[edge.from].push(node.id)
      immediate[node.id].push(edge.from)
    }
  }

  const depth = new Array<number>(count).fill(0)
  const done = new Array<boolean>(count).fill(false)
  const queue: number[] = []
  for (let id = 0; id < count; id++) if (waiting[id] === 0) queue.push(id)
  let processed = 0
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head]
    done[id] = true
    processed++
    for (const next of dependents[id]) {
      depth[next] = Math.max(depth[next], depth[id] + 1)
      if (--waiting[next] === 0) queue.push(next)
    }
  }

  if (processed < count) return { cycle: findCycle(immediate, done) }
  const order = Array.from({ length: count }, (_, id) => id).sort((a, b) => depth[a] - depth[b] || a - b)
  return { order }
}

/** Every unfinished node still waits on an unfinished predecessor, so walking back along them must repeat a node. */
function findCycle(predecessors: readonly number[][], done: readonly boolean[]): number[] {
  const start = done.indexOf(false)
  const seen = new Map<number, number>()
  const walk: number[] = []
  let at = start
  while (!seen.has(at)) {
    seen.set(at, walk.length)
    walk.push(at)
    at = predecessors[at].find((p) => !done[p]) as number
  }
  // The walk went against the arrows; reverse it so the reported cycle reads in the direction of flow.
  return walk.slice(seen.get(at)).reverse()
}

// ---------------------------------------------------------------------------------------------
// Warnings: ranges and reachability
// ---------------------------------------------------------------------------------------------

const multiply = (a: Interval, b: Interval): Interval => {
  const products = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]]
  return [Math.min(...products), Math.max(...products)]
}

function activationInterval(activation: Activation, [low, high]: Interval, polarity: "uni" | "bi"): Interval {
  switch (activation.kind) {
    case "linear":
      return [low, high]
    case "rectify":
      return [Math.max(0, low), Math.max(0, high)]
    case "fold":
      return low >= 0 ? [low, high] : high <= 0 ? [-high, -low] : [0, Math.max(-low, high)]
    case "step":
    case "sigmoid": {
      // Both are monotonic, so the ends of the input interval give the ends of the output.
      const a = applyActivation(activation, low, polarity)
      const b = applyActivation(activation, high, polarity)
      return [Math.min(a, b), Math.max(a, b)]
    }
  }
}

/** The interval a unit's output can take before it is clamped. Delayed inputs are taken at their full range. */
function unitInterval(unit: UnitDef, ranges: readonly Interval[], nodes: readonly NodeDef[]): Interval {
  const inputs: Interval[] = unit.inputs.map((edge) => {
    const source = edge.delayed ? RANGE[nodes[edge.from].polarity] : ranges[edge.from]
    return multiply(source, [edge.weight, edge.weight])
  })

  let combined: Interval = [0, 0]
  if (inputs.length > 0) {
    switch (unit.combine) {
      case "sum":
      case "mean": {
        const divisor = unit.combine === "mean" ? inputs.length : 1
        combined = [inputs.reduce((s, i) => s + i[0], 0) / divisor, inputs.reduce((s, i) => s + i[1], 0) / divisor]
        break
      }
      case "product":
        // Only each factor after the first is divided by 100, matching the runtime.
        combined = inputs.reduce((acc, next) => {
          const m = multiply(acc, next)
          return [m[0] / 100, m[1] / 100]
        })
        break
      case "extreme":
        combined = [Math.min(...inputs.map((i) => i[0])), Math.max(...inputs.map((i) => i[1]))]
        break
    }
  }

  const activated = activationInterval(unit.activation, [combined[0] + unit.bias, combined[1] + unit.bias], unit.polarity)
  if (!unit.memory) return activated

  if (unit.memory.mode === "peak") return [Math.min(activated[0], unit.initial, 0), Math.max(activated[1], unit.initial, 0)]
  const settle = 1 - unit.memory.retain
  return [Math.min(unit.initial, activated[0] / settle), Math.max(unit.initial, activated[1] / settle)]
}

function findWarnings(def: BrainDef, order: readonly number[]): Warning[] {
  const warnings: Warning[] = []
  const warn = (code: Warning["code"], node: NodeDef, message: string) => warnings.push({ code, node: node.id, path: node.path, message })
  const round = (x: number) => Math.round(x * 100) / 100

  const ranges: Interval[] = new Array(def.nodes.length)
  const constant = new Set<number>()
  for (const id of order) {
    const node = def.nodes[id]
    if (!isUnit(node)) {
      ranges[id] = RANGE[node.polarity]
      continue
    }
    const raw = unitInterval(node, ranges, def.nodes)
    const [low, high] = RANGE[node.polarity]
    if (raw[0] < low - 1e-9 || raw[1] > high + 1e-9) {
      warn("may-clip", node, `possible range [${round(raw[0])}, ${round(raw[1])}] extends outside its ${node.polarity} range [${low}, ${high}]`)
    }
    ranges[id] = [clamp(raw[0], node.polarity), clamp(raw[1], node.polarity)]
    if (ranges[id][0] === ranges[id][1]) {
      constant.add(id)
      warn("constant", node, `always ${round(ranges[id][0])}`)
    }
  }

  // Reachability along every edge, delayed or not.
  const forward: number[][] = def.nodes.map(() => [])
  const backward: number[][] = def.nodes.map(() => [])
  for (const node of def.nodes) {
    if (!isUnit(node)) continue
    for (const edge of node.inputs) {
      forward[edge.from].push(node.id)
      backward[node.id].push(edge.from)
    }
  }
  const reach = (starts: number[], edges: number[][]) => {
    const seen = new Set<number>(starts)
    const stack = [...starts]
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      for (const next of edges[id]) {
        if (seen.has(next)) continue
        seen.add(next)
        stack.push(next)
      }
    }
    return seen
  }
  const grounded = reach(def.nodes.filter((n) => n.kind === "sensor").map((n) => n.id), forward)
  const observed = reach(def.nodes.filter((n) => n.kind === "actuator" || n.name !== undefined).map((n) => n.id), backward)

  for (const node of def.nodes) {
    if (!isUnit(node)) continue
    if (!grounded.has(node.id) && !constant.has(node.id)) warn("ungrounded", node, "no sensor reaches this unit")
    if (!observed.has(node.id)) warn("unobserved", node, "feeds no actuator and no named node")
  }
  return warnings.sort((a, b) => a.node - b.node)
}
