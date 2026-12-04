import { analyse } from "../analysis.ts"
import { DefinitionError } from "../errors.ts"
import type { BrainDef, NodeDef, UnitDef } from "../types.ts"
import { buildSeaOfNodes } from "./sea_of_nodes.ts"
import type { CopyInstruction, Instruction, RuntimeProgram, SeaNode } from "./types.ts"

const isUnit = (node: NodeDef): node is UnitDef => node.kind !== "sensor"

/** Lowers a validated definition into a compact, straight-line program over one Float32Array. */
export function compileBrain(def: BrainDef): RuntimeProgram {
  const analysis = analyse(def)
  if (analysis.errors.length) throw new DefinitionError(analysis.errors)

  const graph = buildSeaOfNodes(def)
  const graphById = new Map(graph.map((node) => [node.id, node]))
  // Every node remains individually addressable through Brain.read(path), so node cells are observable.
  const nodeCells = Int32Array.from(def.nodes, (_, id) => id)
  const previousCells = new Int32Array(def.nodes.length).fill(-1)
  const needsPrevious = new Set<number>()

  for (const node of graph) {
    if (node.memory) needsPrevious.add(node.id)
    for (const input of node.inputs) if (input.delayed) needsPrevious.add(input.source)
  }

  let nextCell = def.nodes.length
  const prelude: CopyInstruction[] = []
  for (const id of [...needsPrevious].sort((a, b) => a - b)) {
    const cell = nextCell++
    previousCells[id] = cell
    prelude.push({ op: "copy", dest: cell, source: nodeCells[id] })
  }

  const instructions: Instruction[] = []
  for (const id of analysis.order) {
    const node = def.nodes[id]
    if (!isUnit(node)) continue
    const seaNode = graphById.get(id)
    if (seaNode) lowerNode(seaNode, nodeCells, previousCells, instructions)
  }

  const initial = new Float32Array(nextCell)
  for (const node of def.nodes) initial[nodeCells[node.id]] = node.initial
  for (let id = 0; id < previousCells.length; id++) {
    const cell = previousCells[id]
    if (cell >= 0) initial[cell] = def.nodes[id].initial
  }

  return {
    stateSize: nextCell,
    nodeCells,
    sensorCells: Int32Array.from(def.nodes.filter((node) => node.kind === "sensor"), (node) => nodeCells[node.id]),
    previousCells,
    initial,
    prelude,
    instructions,
    paths: new Map(def.nodes.map((node) => [node.path, node.id])),
    actuators: def.nodes.filter((node) => node.kind === "actuator").map((node) => node.id),
  }
}

function lowerNode(
  node: SeaNode,
  nodeCells: Int32Array,
  previousCells: Int32Array,
  output: Instruction[],
): void {
  const dest = nodeCells[node.id]
  const inputs = node.inputs.map((input) => ({
    source: input.delayed ? previousCells[input.source] : nodeCells[input.source],
    weight: input.weight,
  }))

  if (inputs.length === 0) {
    output.push({ op: "zero", dest })
  } else {
    const [first, ...rest] = inputs
    if (node.combine === "sum" || node.combine === "mean") {
      output.push({ op: "mul", dest, source: first.source, weight: first.weight })
      // A weighted sum is a single accumulator: no intermediate value cells are materialised.
      for (const input of rest) output.push({ op: "mac", dest, source: input.source, weight: input.weight })
      if (node.combine === "mean") output.push({ op: "scale", dest, factor: 1 / inputs.length })
    } else if (node.combine === "product") {
      output.push({ op: "mul", dest, source: first.source, weight: first.weight })
      for (const input of rest) output.push({ op: "product", dest, source: input.source, weight: input.weight })
    } else {
      output.push({ op: "mul", dest, source: first.source, weight: first.weight })
      for (const input of rest) output.push({ op: "extreme", dest, source: input.source, weight: input.weight })
    }
  }

  if (node.bias !== 0) output.push({ op: "add", dest, value: node.bias })
  output.push({ op: "activate", dest, activation: node.activation, polarity: node.polarity })
  if (node.memory) {
    const previous = previousCells[node.id]
    if (previous < 0) throw new Error(`Compiler failed to allocate previous cell for node ${node.id}`)
    output.push({ op: "memory", dest, previous, memory: node.memory })
  }
  output.push({ op: "clamp", dest, polarity: node.polarity })
}
