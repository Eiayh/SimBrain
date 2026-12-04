// A running brain: the interface the consumer uses. Set sensors, tick, read actuators.
//
// The consumer owns time. One `tick()` is one fixed step of the brain, and event-style signals are just
// sensors the consumer sets (`set` to hold a value, `pulse` for one tick) before ticking.

import { clamp } from "./math.ts"
import { Network } from "./runtime.ts"
import type { BrainDef, NodeDef, Polarity } from "./types.ts"

export type SnapshotEntry = {
  readonly path: string
  readonly name?: string
  readonly kind: NodeDef["kind"]
  /** Path of the containing group, for grouping a debug view or heatmap. */
  readonly group: string
  readonly polarity: Polarity
  readonly value: number
  /** The value at the end of the previous tick. */
  readonly prev: number
  readonly delta: number
}

export type Snapshot = { readonly tick: number; readonly entries: readonly SnapshotEntry[] }

/** The numbers of one tick, indexed by node id (the position in `BrainDef.nodes`). */
export type Frame = { readonly tick: number; readonly values: Float64Array; readonly prev: Float64Array }

export class Brain {
  readonly def: BrainDef
  private readonly network: Network
  private readonly ids = new Map<string, number>()
  private readonly values: Float64Array
  private readonly previous: Float64Array
  private readonly held: Float64Array
  private readonly pulses = new Map<number, number>()
  private ticks = 0

  /** Throws a `DefinitionError` if the definition is invalid (for example, one loaded from JSON and edited by hand). */
  constructor(def: BrainDef) {
    this.def = def
    this.network = new Network(def)
    for (const node of def.nodes) this.ids.set(node.path, node.id)
    this.values = new Float64Array(this.network.size)
    this.previous = new Float64Array(this.network.size)
    this.held = new Float64Array(this.network.size)
    this.reset()
  }

  /** Number of ticks run since construction or the last `reset()`. */
  get tickCount(): number {
    return this.ticks
  }

  /** Holds a sensor at `value` until it is set again. Values beyond the sensor's range are clamped. */
  set(path: string, value: number): void {
    const id = this.sensorId(path, value)
    this.held[id] = clamp(value, this.def.nodes[id].polarity)
  }

  /** Sets a sensor for the next tick only; afterwards it returns to its held value. */
  pulse(path: string, value: number): void {
    const id = this.sensorId(path, value)
    this.pulses.set(id, clamp(value, this.def.nodes[id].polarity))
  }

  /** Runs `count` ticks. */
  tick(count = 1): void {
    if (!Number.isInteger(count) || count < 1) throw new Error(`tick count must be a positive integer, got ${count}`)
    for (let n = 0; n < count; n++) {
      this.previous.set(this.values)
      for (const id of this.network.sensors) this.values[id] = this.pulses.get(id) ?? this.held[id]
      this.network.step(this.values, this.previous)
      this.pulses.clear()
      this.ticks++
    }
  }

  /** The value of any node as of the latest tick (or its initial value before the first). */
  read(path: string): number {
    return this.values[this.id(path)]
  }

  /** Every actuator's latest value, keyed by path. */
  actuators(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const node of this.def.nodes) if (node.kind === "actuator") out[node.path] = this.values[node.id]
    return out
  }

  /** An immutable copy of every node's state, for debug views, heatmaps and scenario tests. */
  snapshot(): Snapshot {
    const entries = this.def.nodes.map((node): SnapshotEntry => {
      const value = this.values[node.id]
      const before = this.previous[node.id]
      const entry = { path: node.path, kind: node.kind, group: node.group, polarity: node.polarity, value, prev: before, delta: value - before }
      return node.name === undefined ? entry : { ...entry, name: node.name }
    })
    return { tick: this.ticks, entries }
  }

  /** Copies of every node's value and previous value, indexed by node id. Cheap to keep as history for replay. */
  frame(): Frame {
    return { tick: this.ticks, values: this.values.slice(), prev: this.previous.slice() }
  }

  /** Back to the state before the first tick: initial values, sensors released, pulses dropped. */
  reset(): void {
    this.values.set(this.network.initial)
    this.previous.set(this.network.initial)
    this.held.set(this.network.initial)
    this.pulses.clear()
    this.ticks = 0
  }

  private id(path: string): number {
    const id = this.ids.get(path)
    if (id === undefined) throw new Error(`No node at path "${path}"`)
    return id
  }

  private sensorId(path: string, value: number): number {
    const id = this.id(path)
    const kind = this.def.nodes[id].kind
    if (kind !== "sensor") throw new Error(`"${path}" is ${kind === "actuator" ? "an actuator" : "a unit"}, not a sensor`)
    if (!Number.isFinite(value)) throw new Error(`Sensor "${path}" cannot be set to ${value}`)
    return id
  }
}
