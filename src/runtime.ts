// The runtime: a validated definition compiled to flat arrays, and the one-tick evaluation over them.
// It knows nothing about names, groups or sensors being set; Brain (brain.ts) owns state and the outside interface.

import { analyse } from "./analysis.ts"
import { DefinitionError } from "./errors.ts"
import { applyActivation, clamp } from "./math.ts"
import type { Activation, BrainDef, Combiner, Memory, Polarity } from "./types.ts"

type CompiledUnit = {
  readonly index: number
  readonly combine: Combiner
  readonly bias: number
  readonly activation: Activation
  readonly polarity: Polarity
  readonly memory: Memory | undefined
  readonly from: Int32Array
  readonly weight: Float64Array
  readonly delayed: Uint8Array
}

export class Network {
  readonly size: number
  /** Ids of the sensor nodes. Their values are written by the caller before each `step`. */
  readonly sensors: readonly number[]
  /** Each node's value before the first tick. */
  readonly initial: Float64Array
  private readonly units: readonly CompiledUnit[]

  /** Throws a `DefinitionError` if the definition is invalid. */
  constructor(def: BrainDef) {
    const analysis = analyse(def)
    if (analysis.errors.length > 0) throw new DefinitionError(analysis.errors)

    this.size = def.nodes.length
    this.initial = Float64Array.from(def.nodes, (node) => node.initial)
    this.sensors = def.nodes.filter((node) => node.kind === "sensor").map((node) => node.id)

    const units: CompiledUnit[] = []
    for (const id of analysis.order) {
      const node = def.nodes[id]
      if (node.kind === "sensor") continue
      units.push({
        index: id,
        combine: node.combine,
        bias: node.bias,
        activation: node.activation,
        polarity: node.polarity,
        memory: node.memory,
        from: Int32Array.from(node.inputs, (edge) => edge.from),
        weight: Float64Array.from(node.inputs, (edge) => edge.weight),
        delayed: Uint8Array.from(node.inputs, (edge) => (edge.delayed ? 1 : 0)),
      })
    }
    this.units = units
  }

  /**
   * Evaluates one tick in place. `values` must already hold this tick's sensor values; every other entry is overwritten.
   * Immediate inputs read `values` (computed earlier this tick); delayed inputs and a unit's own memory read `prev`.
   */
  step(values: Float64Array, prev: Float64Array): void {
    for (const unit of this.units) {
      const { from, weight, delayed } = unit
      const count = from.length
      const read = (i: number) => weight[i] * (delayed[i] ? prev[from[i]] : values[from[i]])

      let combined = 0
      switch (unit.combine) {
        case "sum":
        case "mean":
          for (let i = 0; i < count; i++) combined += read(i)
          if (unit.combine === "mean") combined /= count
          break
        case "product":
          combined = read(0)
          for (let i = 1; i < count; i++) combined = (combined * read(i)) / 100
          break
        case "extreme":
          combined = read(0)
          for (let i = 1; i < count; i++) {
            const candidate = read(i)
            if (Math.abs(candidate) > Math.abs(combined)) combined = candidate
          }
          break
      }

      let out = applyActivation(unit.activation, combined + unit.bias, unit.polarity)
      if (unit.memory) {
        const kept = unit.memory.retain * prev[unit.index]
        out = unit.memory.mode === "integrate" ? kept + out : Math.abs(kept) > Math.abs(out) ? kept : out
      }
      values[unit.index] = clamp(out, unit.polarity)
    }
  }
}
