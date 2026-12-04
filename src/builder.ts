// The brain builder: a TypeScript DSL that produces a `BrainDef`.
//
// Group membership follows creation flow: anything created inside `group(name, () => { ... })` belongs to
// that group, and groups nest into a strict tree. A macro is just a function that takes the builder and some
// nodes, opens a group, creates units and returns the nodes it wants to expose.

import { analyse, joinPath } from "./analysis.ts"
import { DefinitionError } from "./errors.ts"
import type { Activation, BrainDef, Edge, GroupDef, Memory, Polarity } from "./types.ts"

/** A handle to a node while building. Use it as an input to other units. */
export class NodeRef {
  readonly id: number
  /** The node's address in the group tree, which is also how a running brain refers to it. */
  readonly path: string
  readonly owner: object

  constructor(id: number, path: string, owner: object) {
    this.id = id
    this.path = path
    this.owner = owner
  }
}

/** A read of a node's value from the end of the previous tick. This is what allows recurrence. */
export type Delayed = { readonly node: NodeRef; readonly delayed: true }

export const prev = (node: NodeRef): Delayed => ({ node, delayed: true })

export type Source = NodeRef | Delayed
/** A source with weight 1, or `[source, weight]`. */
export type Input = Source | readonly [Source, number]

export type SensorOptions = {
  /** Default `uni`. */
  polarity?: Polarity
  /** The value before it is first set. Default 0. */
  initial?: number
}

export type UnitSpec = {
  inputs?: readonly Input[]
  /** Default `sum`. */
  combine?: "sum" | "mean" | "product" | "extreme"
  /** Added after combining. Default 0. */
  bias?: number
  /** Default `linear`. */
  activation?: Activation | "linear" | "rectify" | "fold"
  /** A number is shorthand for `{ retain, mode: "integrate" }`. */
  memory?: number | { retain: number; mode?: Memory["mode"] }
  /** Output range. Default `uni`. */
  polarity?: Polarity
  /** The output before the first tick. Default 0. */
  initial?: number
  /** Gives an unnamed unit a name, making it a probe: visible by name in debugging and tuning. */
  name?: string
}

type DraftBase = { id: number; path: string; name?: string; group: string; polarity: Polarity; initial: number }
type DraftSensor = DraftBase & { kind: "sensor" }
type DraftUnit = DraftBase & {
  kind: "unit" | "actuator"
  combine: "sum" | "mean" | "product" | "extreme"
  bias: number
  activation: Activation
  memory?: Memory
  inputs: Edge[]
}
type Draft = DraftSensor | DraftUnit

type Scope = { unnamed: number; childGroups: Map<string, number> }

const isSource = (input: Input): input is Source => input instanceof NodeRef || "delayed" in input

export class BrainBuilder {
  private readonly nodes: Draft[] = []
  private readonly groups: GroupDef[] = []
  private readonly scopes = new Map<string, Scope>()
  private readonly problems: string[] = []
  private current = ""

  /** Path of the group being built, empty at the top level. */
  get groupPath(): string {
    return this.current
  }

  /**
   * Everything created while `fn` runs belongs to the new group. Returns whatever `fn` returns, so a macro can
   * hand back the nodes it exposes. A second group with the same name under the same parent becomes `name[2]`.
   */
  group<T>(name: string, fn: () => T): T {
    const scope = this.scope(this.current)
    const count = (scope.childGroups.get(name) ?? 0) + 1
    scope.childGroups.set(name, count)
    const segment = count === 1 ? name : `${name}[${count}]`
    const path = joinPath(this.current, segment)
    this.groups.push({ path, name: segment, parent: this.current })

    const outer = this.current
    this.current = path
    try {
      return fn()
    } finally {
      this.current = outer
    }
  }

  /** A value the consumer sets from outside. Sensors are always named. */
  sensor(name: string, options: SensorOptions = {}): NodeRef {
    const polarity = options.polarity ?? "uni"
    const node: DraftSensor = { kind: "sensor", id: this.nodes.length, path: joinPath(this.current, name), name, group: this.current, polarity, initial: options.initial ?? 0 }
    this.nodes.push(node)
    return new NodeRef(node.id, node.path, this)
  }

  /** A unit the consumer reads as output. Actuators are always named. */
  actuator(name: string, spec: UnitSpec): NodeRef {
    return this.addUnit("actuator", { ...spec, name })
  }

  /** A computing unit. Unnamed unless `spec.name` is given. */
  unit(spec: UnitSpec = {}): NodeRef {
    return this.addUnit("unit", spec)
  }

  /**
   * Adds an input to an existing unit. This is how a unit reads one created after it, which recurrence and
   * mutual inhibition need. Same-tick connections must stay acyclic; delay one with `prev(...)`.
   */
  connect(to: NodeRef, input: Input): void {
    const target = this.resolve(to)
    if (!target) return
    if (target.kind === "sensor") this.problems.push(`Cannot connect an input to sensor "${to.path}"`)
    else this.addEdge(target, input)
  }

  polarityOf(node: NodeRef): Polarity {
    return this.resolve(node)?.polarity ?? "uni"
  }

  /** Validates everything and returns plain data. Throws a `DefinitionError` listing every problem. */
  build(): BrainDef {
    const draft: BrainDef = { version: 1, nodes: structuredClone(this.nodes), groups: structuredClone(this.groups) }
    const analysis = analyse(draft)
    const errors = [...this.problems, ...analysis.errors]
    if (errors.length > 0) throw new DefinitionError(errors)
    return { ...draft, warnings: analysis.warnings }
  }

  private scope(path: string): Scope {
    let scope = this.scopes.get(path)
    if (!scope) this.scopes.set(path, (scope = { unnamed: 0, childGroups: new Map() }))
    return scope
  }

  private addUnit(kind: "unit" | "actuator", spec: UnitSpec): NodeRef {
    const id = this.nodes.length
    const path = joinPath(this.current, spec.name ?? `#${this.scope(this.current).unnamed++}`)
    const memory = typeof spec.memory === "number" ? { retain: spec.memory, mode: "integrate" as const } : spec.memory && { retain: spec.memory.retain, mode: spec.memory.mode ?? "integrate" }
    const activation = typeof spec.activation === "string" ? { kind: spec.activation } : (spec.activation ?? { kind: "linear" as const })

    const node: DraftUnit = {
      kind,
      id,
      path,
      group: this.current,
      polarity: spec.polarity ?? "uni",
      initial: spec.initial ?? 0,
      combine: spec.combine ?? "sum",
      bias: spec.bias ?? 0,
      activation,
      inputs: [],
    }
    if (spec.name !== undefined) node.name = spec.name
    if (memory) node.memory = memory
    this.nodes.push(node)
    for (const input of spec.inputs ?? []) this.addEdge(node, input)
    return new NodeRef(id, path, this)
  }

  private addEdge(target: DraftUnit, input: Input): void {
    const [source, weight] = isSource(input) ? [input, 1] : input
    const ref = "delayed" in source ? source.node : source
    if (!this.resolve(ref)) return
    target.inputs.push({ from: ref.id, weight, delayed: "delayed" in source })
  }

  private resolve(ref: NodeRef): Draft | undefined {
    if (ref.owner !== this) {
      this.problems.push(`Node "${ref.path}" belongs to a different builder`)
      return undefined
    }
    return this.nodes[ref.id]
  }
}
