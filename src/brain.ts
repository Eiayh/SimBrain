// A running brain: the interface the consumer uses. Set sensors, tick, read actuators.
import { clamp } from "./math.ts"
import { Network } from "./runtime.ts"
import type { CompiledBrain } from "./compiled_brain.ts"
import type { BrainDef, NodeDef, Polarity } from "./types.ts"

export type SnapshotEntry = {
  readonly path: string
  readonly name?: string
  readonly kind: NodeDef["kind"]
  readonly group: string
  readonly polarity: Polarity
  readonly value: number
  readonly prev: number
  readonly delta: number
}
export type Snapshot = { readonly tick: number; readonly entries: readonly SnapshotEntry[] }
export type Frame = { readonly tick: number; readonly values: Float64Array; readonly prev: Float64Array }

type BrainNode = CompiledBrain["nodes"][number]
export class Brain<TDef extends BrainDef | CompiledBrain = BrainDef> {
  readonly def: TDef
  private readonly network: Network
  private readonly values: Float32Array
  private readonly previous: Float64Array
  private readonly held: Float32Array
  private readonly pulses = new Map<number, number>()
  private ticks = 0

  constructor(def: TDef) {
    this.def = def
    this.network = new Network(def)
    this.values = new Float32Array(this.network.size)
    this.previous = new Float64Array(def.nodes.length)
    this.held = new Float32Array(def.nodes.length)
    this.reset()
  }

  /** Construct directly from a decoded AOT brain, without definition analysis or runtime compilation. */
  static fromCompiled(compiled: CompiledBrain): Brain<CompiledBrain> { return new Brain(compiled) }

  get tickCount(): number { return this.ticks }

  set(path: string, value: number): void {
    const id = this.sensorId(path, value)
    this.held[id] = clamp(value, this.node(id).polarity)
  }
  pulse(path: string, value: number): void {
    const id = this.sensorId(path, value)
    this.pulses.set(id, clamp(value, this.node(id).polarity))
  }
  tick(count = 1): void {
    if (!Number.isInteger(count) || count < 1) throw new Error(`tick count must be a positive integer, got ${count}`)
    for (let n = 0; n < count; n++) {
      for (const node of this.def.nodes) this.previous[node.id] = this.values[this.network.cell(node.id)]
      this.network.stepPrelude(this.values)
      for (const id of this.network.sensorIds) this.values[this.network.cell(id)] = this.pulses.get(id) ?? this.held[id]
      this.network.execute(this.values)
      this.pulses.clear()
      this.ticks++
    }
  }
  read(path: string): number { return this.values[this.network.cell(this.id(path))] }
  actuators(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const id of this.network.actuatorIds) out[this.node(id).path] = this.values[this.network.cell(id)]
    return out
  }
  snapshot(): Snapshot {
    const entries = this.def.nodes.map((node): SnapshotEntry => {
      const value = this.values[this.network.cell(node.id)]
      const before = this.previous[node.id]
      const entry = { path: node.path, kind: node.kind, group: node.group, polarity: node.polarity, value, prev: before, delta: value - before }
      return node.name === undefined ? entry : { ...entry, name: node.name }
    })
    return { tick: this.ticks, entries }
  }
  frame(): Frame {
    const values = new Float64Array(this.def.nodes.length)
    for (const node of this.def.nodes) values[node.id] = this.values[this.network.cell(node.id)]
    return { tick: this.ticks, values, prev: this.previous.slice() }
  }
  reset(): void {
    this.values.set(this.network.initial)
    for (const node of this.def.nodes) {
      this.previous[node.id] = node.initial
      this.held[node.id] = node.initial
    }
    this.pulses.clear()
    this.ticks = 0
  }
  private node(id: number): BrainNode { return this.def.nodes[id] as BrainNode }
  private id(path: string): number {
    const id = this.network.program.paths.get(path)
    if (id === undefined) throw new Error(`No node at path "${path}"`)
    return id
  }
  private sensorId(path: string, value: number): number {
    const id = this.id(path)
    const kind = this.node(id).kind
    if (kind !== "sensor") throw new Error(`"${path}" is ${kind === "actuator" ? "an actuator" : "a unit"}, not a sensor`)
    if (!Number.isFinite(value)) throw new Error(`Sensor "${path}" cannot be set to ${value}`)
    return id
  }
}
