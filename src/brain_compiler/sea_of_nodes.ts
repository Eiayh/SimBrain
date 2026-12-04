import type { BrainDef, NodeDef, UnitDef } from "../types.ts"
import type { SeaNode } from "./types.ts"

const isUnit = (node: NodeDef): node is UnitDef => node.kind !== "sensor"

/**
 * Builds the compile-time Sea-of-Nodes representation. It is intentionally discarded after
 * lowering; the running brain only retains indexed instructions and typed-array storage.
 */
export function buildSeaOfNodes(def: BrainDef): readonly SeaNode[] {
  return def.nodes.filter(isUnit).map((node) => ({
    id: node.id,
    combine: node.combine,
    bias: node.bias,
    activation: node.activation,
    polarity: node.polarity,
    ...(node.memory ? { memory: node.memory } : {}),
    inputs: node.inputs.map((edge) => ({
      source: edge.from,
      weight: edge.weight,
      delayed: edge.delayed,
    })),
  }))
}
