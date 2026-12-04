import { analyse } from "../analysis.ts"
import { DefinitionError } from "../errors.ts"
import type { BrainDef, NodeDef, UnitDef } from "../types.ts"
import { buildSeaOfNodes } from "./sea_of_nodes.ts"
import type { CopyInstruction, Instruction, RuntimeProgram, SeaNode, WeightedSource } from "./types.ts"

const isUnit = (node: NodeDef): node is UnitDef => node.kind !== "sensor"

/** Lowers actuator-rooted SoN dependencies to domain instructions over a single Float32Array. */
export function compileBrain(def: BrainDef): RuntimeProgram {
  const analysis = analyse(def)
  if (analysis.errors.length) throw new DefinitionError(analysis.errors)

  const graph = buildSeaOfNodes(def)
  const byId = new Map(graph.map((node) => [node.id, node]))
  const nodeCells = Int32Array.from(def.nodes, (_, id) => id)
  const previousCell = new Int32Array(def.nodes.length).fill(-1)
  let nextCell = def.nodes.length
  const prelude: CopyInstruction[] = []
  const instructions: Instruction[] = []
  const ordered = dependencyOrder(def, graph)

  for (const id of ordered) {
    const node = byId.get(id)
    if (!node) continue
    const terms: WeightedSource[] = node.inputs.map((input) => {
      if (!input.delayed) return { source: nodeCells[input.source], weight: input.weight }
      let cell = previousCell[input.source]
      if (cell < 0) {
        cell = nextCell++
        previousCell[input.source] = cell
        prelude.push({ op: "copy", dest: cell, source: nodeCells[input.source] })
      }
      return { source: cell, weight: input.weight }
    })
    const dest = nodeCells[id]
    if (terms.length === 0) instructions.push({ op: "zero", dest })
    else {
      const op = node.combine === "sum" ? "wsum"
        : node.combine === "mean" ? "wmean"
        : node.combine === "product" ? "wprod" : "wextreme"
      instructions.push({ op, dest, terms })
    }
    instructions.push({ op: "shape", dest, bias: node.bias, activation: node.activation, polarity: node.polarity })
    if (node.memory) {
      let previous = previousCell[id]
      if (previous < 0) {
        previous = nextCell++
        previousCell[id] = previous
        prelude.push({ op: "copy", dest: previous, source: dest })
      }
      instructions.push({ op: "memory", dest, previous, memory: node.memory })
    }
    instructions.push({ op: "clamp", dest, polarity: node.polarity })
  }

  const initial = new Float32Array(nextCell)
  for (const node of def.nodes) initial[nodeCells[node.id]] = node.initial
  for (let id = 0; id < previousCell.length; id++) {
    const cell = previousCell[id]
    if (cell >= 0) initial[cell] = def.nodes[id].initial
  }
  return {
    stateSize: nextCell,
    nodeCells,
    sensorCells: Int32Array.from(def.nodes.filter((node) => node.kind === "sensor"), (node) => nodeCells[node.id]),
    initial,
    prelude,
    instructions,
    paths: new Map(def.nodes.map((node) => [node.path, node.id])),
    actuators: def.nodes.filter((node) => node.kind === "actuator").map((node) => node.id),
  }
}

/** Post-order DFS from actuator roots; delayed edges are temporal inputs, not same-tick ordering edges. */
function dependencyOrder(def: BrainDef, graph: readonly SeaNode[]): number[] {
  const byId = new Map(graph.map((node) => [node.id, node]))
  const visited = new Set<number>()
  const active = new Set<number>()
  const order: number[] = []
  const visit = (id: number): void => {
    if (visited.has(id) || active.has(id)) return
    const node = byId.get(id)
    if (!node) return
    active.add(id)
    for (const input of node.inputs) if (!input.delayed) visit(input.source)
    active.delete(id)
    visited.add(id)
    order.push(id)
  }
  for (const node of def.nodes) if (node.kind === "actuator") visit(node.id)
  // Preserve the public ability to inspect named probes and otherwise-unobserved nodes.
  for (const node of def.nodes) if (isUnit(node) && node.name !== undefined) visit(node.id)
  // The Brain API exposes paths for every node, so retain computed values even outside actuator cones.
  for (const node of def.nodes) if (isUnit(node)) visit(node.id)
  return order
}
